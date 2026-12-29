import type { ProjectionSnapshot, ProtocolSnapshotSource } from '../data-source/protocol-snapshot-source';
import { ProjectionReadRefusedError } from '../data-source/http-snapshot-source';
import type { ModelComponentContract } from '../shared/types/generated/onex-models';
import { COMPONENT_WIDGET_KINDS } from '@shared/types/component-manifest';
import { isTenantNotConfiguredError } from '../data-source/projection-tenant';
import { isFixtureRow } from '../contracts/fixture-row';
import { withDecisionsWindow } from '../contracts/local-read-budget';
import {
  LOCAL_READ_TIMEOUT_MS_DEFAULT,
  SPEND_READ_TIMEOUT_MS_DEFAULT,
  WORK_FIGURES_READ_TIMEOUT_MS_DEFAULT,
} from '../config/generated/data-source-defaults';

export type LocalPageName = 'overview' | 'runs' | 'workflow' | 'usage' | 'credentials' | 'api-keys' | 'status' | 'pricing';
export type LocalPageEmptyState = 'NO_RUNS_YET' | 'BASELINE_UNRESOLVED';

/** Narrow dashboard fields consumed by this renderer; the YAML itself is a core config. */
export interface LocalDashboardView {
  dashboard_id: string;
  name: string;
  description?: string | null;
  layout: { columns: number; row_height: number; gap: number; responsive: boolean };
  widgets: Array<Record<string, unknown>>;
  refresh_interval_seconds?: number | null;
  theme?: string;
}

/** The existing manifest extension is local; generated core contracts stay unchanged. */
export type LocalComponentContract = ModelComponentContract
  | (Omit<ModelComponentContract, 'component_kind'> & { component_kind: 'alert_banner' });

export interface LocalPageDocument {
  dashboard: LocalDashboardView;
  components: LocalComponentContract[];
  empty_state_reasons: LocalPageEmptyState[];
}

/**
 * OMN-27474 r6 AC25: how long a page load waits for the work-figures setting before it keeps the local default (on)
 * and reads the Running and Done feeds anyway.
 */
export const WORK_FIGURES_READ_TIMEOUT_MS = WORK_FIGURES_READ_TIMEOUT_MS_DEFAULT;

export interface LocalPageLoadOptions {
  mode: 'http' | 'file';
  availableTopics: ReadonlySet<string>;
  /**
   * WF-3: the run whose steps run-trace.v1 is asked for. Null or absent asks for the newest run the same component's
   * decisions binding serves.
   */
  runId?: string | null;
  /** Publish completed topics independently; the returned promise still represents the complete read. */
  onSnapshot?: (snapshot: BoundProjectionSnapshot) => void;
  /** A superseded page/read must not publish late data or start dependent trace reads. */
  isCurrent?: () => boolean;
  /**
   * maxPages bounds the extra since-page requests of the decisions walk; 0 reads only the newest page (one request);
   * absent means DECISIONS_WALK_MAX_PAGES (the existing behaviour, so existing callers and tests are unchanged).
   * previous is the decisions snapshot the page already holds from its last full walk; with maxPages 0 the newest
   * page is merged into it.
   */
  decisionsWalk?: { maxPages: number; previous?: BoundProjectionSnapshot };
  /**
   * OMN-24458: the window the decisions list read names, in the route's own form (`7d`, `24h`; see
   * decisionsRouteWindowFor). The route then reads only that window's rows (one page, newest first, not cursor-paged)
   * instead of the newest page of the whole history. Absent sends none. Only the decisions list read carries it, never
   * one run's own row or another exposure.
   */
  decisionsRouteWindow?: string;
  /**
   * OMN-27474 spec r5 AC11: topics the page's header reads that no panel binds (the Runs card's all-time total from
   * metering-summary.v1). Read like every other topic -- tenant, deadline and typed failure -- and never drawn by a
   * panel, so a failed read leaves the header without the figure and adds no notice.
   */
  headerTopics?: readonly string[];
  /**
   * OMN-27474 r6 AC25: the work-figures setting (WorkFiguresReader). When it reads off, the Running and Done feeds
   * (done-items.v1, floor-integration-rows.v1) are not requested at all: on the hosted dashboard they are internal
   * tables with no tenant column and answer an error for a figure the page hides anyway. Read once per load; an
   * unreadable setting keeps the local default (on), as WorkFiguresGate does. Absent reads both feeds as before.
   */
  workFigures?: () => Promise<boolean>;
}

/**
 * Why one exposure's read gave no rows: the census does not serve it, it is tenant-scoped and no tenant is configured
 * (the read is never sent; OMN-19994), it answered an error, or it never answered.
 */
export interface ProjectionReadFailure {
  kind: 'not-served' | 'tenant-not-configured' | 'error' | 'timeout';
  message: string;
}

export interface BoundProjectionSnapshot extends ProjectionSnapshot {
  topic: string;
  /** Set when this read failed; its rows are then the last good rows, or none. */
  failure?: ProjectionReadFailure;
  /** When the rows shown were read, if a later read failed. */
  lastGoodAt?: string | null;
  /** On a per-run snapshot only (PER_RUN_TOPICS): the run its rows were asked for, or null when no run could be named. */
  runId?: string | null;
  /**
   * OMN-28687: on a decisions read that stopped early, the written time its unbroken newest part goes back to. Older runs
   * read from the oldest end can be among the rows, with unread runs between, so the oldest row says nothing about it.
   * Null when no run of that part has a readable written time; absent when every run was read.
   */
  readBackTo?: string | null;
  /** The written time that part starts at, its newest; kept because a run read from the oldest end can be written later. */
  readUpTo?: string | null;
  /**
   * OMN-28687: the window this decisions read asked for (`7d`). The page can show another window while the next read is
   * under way, so this says which choice the rows answer. Only `window`, from the answer itself, says it was applied.
   */
  askedWindow?: string;
}

/** A read with no answer in this long is a typed timeout (requirements: loading turns into an error after 5 s). */
export const LOCAL_READ_TIMEOUT_MS = LOCAL_READ_TIMEOUT_MS_DEFAULT;
/**
 * OMN-26665 AC4: the spend source (metering-summary) sums every run's cost server-side and is the slowest read the
 * Overview makes, so it has its own deadline; every other source keeps the 5 s default. A source past its own deadline
 * is a typed timeout for that source alone, and until then its panels say they are loading.
 */
export const SPEND_READ_TIMEOUT_MS = SPEND_READ_TIMEOUT_MS_DEFAULT;
export function readDeadlineMs(topic: string): number {
  return topic === METERING_SUMMARY_TOPIC ? SPEND_READ_TIMEOUT_MS : LOCAL_READ_TIMEOUT_MS;
}

/**
 * Reads still in flight, by source and exposure. A page that loads twice at once (React's development mode mounts
 * every effect twice) shares one request per exposure instead of sending a second copy that queues behind the first
 * and outruns the 5 s limit (seen on localhost 2026-10-02: 0.9 s for the first copy, 5.8 s for the second).
 */
const inFlightReads = new WeakMap<object, Map<string, Promise<ProjectionSnapshot>>>();

/**
 * One request per exposure AND per set of parameters: two reads of run-trace.v1 for different runs are different
 * requests, and sharing one would hand the first run's rows to the second (OMN-19987).
 */
function sharedRead(
  source: ProtocolSnapshotSource,
  topic: string,
  params?: Readonly<Record<string, string>>,
): Promise<ProjectionSnapshot> {
  let reads = inFlightReads.get(source);
  if (!reads) {
    reads = new Map();
    inFlightReads.set(source, reads);
  }
  const key = params ? `${topic}?${new URLSearchParams(params).toString()}` : topic;
  const pending = reads.get(key);
  if (pending) return pending;
  const read = (params ? source.readSnapshot!(topic, params) : source.readSnapshot!(topic))
    .finally(() => reads!.delete(key));
  reads.set(key, read);
  return read;
}

export const DELEGATION_SAVINGS_TOPIC = 'onex.snapshot.projection.delegation.savings.v1';
export const DELEGATION_DECISIONS_TOPIC = 'onex.snapshot.projection.delegation.decisions.v1';
/**
 * OMN-21970 AC1, AC2: one row per tenant whose `days` list holds every UTC day's runs, verdicts and token totals, with
 * no row cap; Overview's Runs per day and Tokens per day draw from it.
 */
export const DELEGATION_DAILY_TOPIC = 'onex.snapshot.projection.delegation.daily.v1';
/**
 * OMN-21970 AC3: a bound on the decisions walk, so a server whose cursor never ends cannot hold the page forever. At
 * 500 runs a page it is 100,000 runs; a store deeper than that is read to this depth and stays marked incomplete.
 */
export const DECISIONS_WALK_MAX_PAGES = 200;

/** The key that tells one served run from another across walk pages: its walk cursor, else its id. */
function runKey(row: unknown): string | null {
  if (!isRecord(row)) return null;
  for (const field of ['projection_cursor', 'id', 'correlation_id']) {
    const value = row[field];
    if ((typeof value === 'number' && Number.isFinite(value)) || (typeof value === 'string' && value !== '')) return `${field}:${value}`;
  }
  return null;
}

/** When a run was written, in milliseconds; NaN when the row does not say. */
function writtenAt(row: unknown): number {
  const value = isRecord(row) ? row.written_at : undefined;
  return typeof value === 'string' ? Date.parse(value) : Number.NaN;
}

/** The oldest written time among rows, or null when none is readable. */
function oldestWritten(rows: readonly unknown[]): string | null {
  const oldest = rows.reduce<number>((value, row) => { const at = writtenAt(row); return at < value ? at : value; }, Number.POSITIVE_INFINITY);
  return Number.isFinite(oldest) ? new Date(oldest).toISOString() : null;
}

/** The newest written time among rows, or null when none is readable. */
function newestWritten(rows: readonly unknown[]): string | null {
  const newest = rows.reduce<number>((value, row) => { const at = writtenAt(row); return at > value ? at : value; }, Number.NEGATIVE_INFINITY);
  return Number.isFinite(newest) ? new Date(newest).toISOString() : null;
}

/** The unbroken newest part of a held read that stopped early: what its load recorded, else its own rows (one newest page). */
function newestPartOf(snapshot: BoundProjectionSnapshot): Required<Pick<BoundProjectionSnapshot, 'readBackTo' | 'readUpTo'>> {
  return {
    readBackTo: snapshot.readBackTo === undefined ? oldestWritten(snapshot.rows) : snapshot.readBackTo,
    readUpTo: snapshot.readUpTo === undefined ? newestWritten(snapshot.rows) : snapshot.readUpTo,
  };
}

/** Newest first by when the run was written, then by walk cursor, so the walked rows read like the ranked page. */
function newestFirst(a: unknown, b: unknown): number {
  const at = (row: unknown) => {
    const parsed = writtenAt(row);
    return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
  };
  const cursor = (row: unknown) => (isRecord(row) && typeof row.projection_cursor === 'number' ? row.projection_cursor : 0);
  return at(b) - at(a) || cursor(b) - cursor(a);
}

/**
 * The newest decisions page folded into the snapshot a page already holds from its last full walk: every run of either
 * side once, the newest page's row winning a key clash, sorted newest first. A failed read, or a row without a run
 * key, returns the newest page unchanged. The merge keeps the previous snapshot's completeness, except when the
 * newest page is truncated and does not meet it: runs may then sit unread between the two, so the merge stays truncated
 * at the newest page's own cursor and goes back only as far as that page. The two meet when they share a run and the
 * page goes back to where the held newest part starts; an old run rewritten since is in both and proves nothing (OMN-28687).
 */
export function mergeNewestDecisions(
  previous: BoundProjectionSnapshot,
  newest: BoundProjectionSnapshot,
): BoundProjectionSnapshot {
  if (previous.failure || newest.failure) return newest;
  const byRun = new Map<string, unknown>();
  const add = (rows: readonly unknown[]) => rows.every((row) => {
    const key = runKey(row);
    if (key === null) return false;
    byRun.set(key, row);
    return true;
  });
  if (!add(previous.rows) || !add(newest.rows)) return newest;
  const previousKeys = new Set<string>();
  for (const row of previous.rows) {
    const key = runKey(row);
    if (key !== null) previousKeys.add(key);
  }
  const sharesRunKey = newest.rows.some((row) => {
    const key = runKey(row);
    return key !== null && previousKeys.has(key);
  });
  const rows = [...byRun.values()].sort(newestFirst);
  const { truncated: _truncated, nextCursor: _nextCursor, readBackTo: _readBackTo, readUpTo: _readUpTo, ...rest } = newest;
  const page = { readBackTo: oldestWritten(newest.rows), readUpTo: newestWritten(newest.rows) };
  const held = newestPartOf(previous);
  // With no readable written time on either side only the shared run can say, as before.
  const apart = page.readBackTo !== null && held.readUpTo !== null && page.readBackTo > held.readUpTo;
  if ((!sharesRunKey || apart) && newest.truncated === true) {
    return { ...rest, rows, rowCount: rows.length, truncated: true, nextCursor: newest.nextCursor, ...page };
  }
  return previous.truncated === true
    ? { ...rest, rows, rowCount: rows.length, truncated: true, nextCursor: previous.nextCursor,
      readBackTo: held.readBackTo, readUpTo: page.readUpTo ?? held.readUpTo }
    : { ...rest, rows, rowCount: rows.length };
}

/**
 * OMN-19998: one page of older runs, the viewer's Load more control. No page walks the decisions history any more; a
 * truncated snapshot it holds names where the walk stopped, and each press reads EXACTLY ONE more page from there:
 * source.readSnapshot(DELEGATION_DECISIONS_TOPIC, { since: held.nextCursor }). A held snapshot that is not truncated
 * (or carries no string cursor) has nothing older to read, so nothing is sent. The page's rows fold into held.rows by
 * run key, newest first; truncated and nextCursor come from the page, a page that is not truncated ends the walk (no
 * truncated, no nextCursor on the result), and the result keeps the rest of held's fields. A thrown read, a row with
 * no run key, or a page whose nextCursor equals the cursor sent (stuck) returns held unchanged with a failure.
 */
export async function loadMoreDecisions(
  source: ProtocolSnapshotSource,
  held: BoundProjectionSnapshot,
): Promise<{ snapshot: BoundProjectionSnapshot; failure?: ProjectionReadFailure }> {
  if (held.truncated !== true || typeof held.nextCursor !== 'string') return { snapshot: held };
  const cursor = held.nextCursor;
  const read = source.readSnapshot?.(DELEGATION_DECISIONS_TOPIC, withDecisionsWindow({ since: cursor }));
  if (!read) {
    return { snapshot: held, failure: { kind: 'error', message: `${DELEGATION_DECISIONS_TOPIC}: this source does not serve snapshots` } };
  }
  let page: ProjectionSnapshot;
  try {
    page = await read;
  } catch (cause) {
    const text = cause instanceof Error ? cause.message : String(cause);
    return { snapshot: held, failure: { kind: 'error', message: `${DELEGATION_DECISIONS_TOPIC}: ${text}` } };
  }
  const byRun = new Map<string, unknown>();
  const add = (rows: readonly unknown[]) => rows.every((row) => {
    const key = runKey(row);
    if (key === null) return false;
    byRun.set(key, row);
    return true;
  });
  if (!add(held.rows) || !add(page.rows)) {
    return { snapshot: held, failure: { kind: 'error', message: `${DELEGATION_DECISIONS_TOPIC}: a row without a run key cannot be merged` } };
  }
  if (page.truncated === true && page.nextCursor === cursor) {
    return { snapshot: held, failure: { kind: 'error', message: `${DELEGATION_DECISIONS_TOPIC}: the next page repeats its cursor` } };
  }
  const rows = [...byRun.values()].sort(newestFirst);
  const { truncated: _truncated, nextCursor: _nextCursor, readBackTo: _readBackTo, readUpTo: _readUpTo, ...rest } = held;
  return page.truncated === true
    ? {
      snapshot: {
        ...rest,
        rows,
        rowCount: rows.length,
        truncated: true,
        ...newestPartOf(held),
        ...(typeof page.nextCursor === 'string' ? { nextCursor: page.nextCursor } : {}),
      },
    }
    : { snapshot: { ...rest, rows, rowCount: rows.length } };
}
/**
 * One run's steps in the order the delegate orchestrator assigned (OMN-19987). It is only ever read for one run,
 * with ?correlation_id=: unfiltered it serves every run's steps together, which no page shows.
 */
export const RUN_TRACE_TOPIC = 'onex.snapshot.projection.run-trace.v1';
/**
 * One run's delegation_events row, its answer (response_text) among it (OMN-19920). The exposure is keyed on
 * correlation_id and serves every run's answers unfiltered, so like run-trace.v1 it is only ever read for one run.
 */
export const CORRELATION_TRACE_TOPIC = 'onex.snapshot.projection.delegation.correlation-trace.v1';
/**
 * The exposures read for exactly one run, with ?correlation_id=, and never unfiltered. Their snapshots carry the run
 * they were asked for (runId), and their last good rows are never kept for another run.
 */
/**
 * OMN-23413 AC48: the snapshot of ONE run's own decision, read from decisions.v1 with ?correlation_id= beside that
 * run's steps. The decisions list (newest page plus its walk) can fail as a whole while the run's own row is served;
 * the Workflow page reads the run's summary from this snapshot, so a failed list never reads as "no decision". It is
 * a snapshot key, not an exposure: never bound, never read unfiltered, and not in PER_RUN_TOPICS (its availability is
 * decisions.v1's). Every snapshot under it carries the run it was read for (runId), and the page uses only the one
 * whose runId is the run shown; withLastGood never keeps its rows for another run.
 */
export const RUN_DECISION_SNAPSHOT = `${DELEGATION_DECISIONS_TOPIC}#run`;
export const PER_RUN_TOPICS: ReadonlySet<string> = new Set([RUN_TRACE_TOPIC, CORRELATION_TRACE_TOPIC]);
export const isPerRunTopic = (topic: string): boolean => PER_RUN_TOPICS.has(topic);
/**
 * One row per window and baseline model; Overview's headline cards read its all-time row (OMN-19980 Step B), and a
 * row's null saving is that row's own state, not the page's (OMN-20009).
 */
export const METERING_SUMMARY_TOPIC = 'onex.snapshot.projection.metering-summary.v1';
export const LOCAL_ENVIRONMENT_TOPIC = 'onex.snapshot.projection.local-environment.v1';
/** done-items.v1 feeds the Overview Done count card (OMN-25104); its rows are tickets, not delegation runs. */
export const DONE_TOPIC = 'onex.snapshot.projection.done-items.v1';
/** floor-integration-rows.v1 feeds the Overview Running count card (OMN-25103); one row per merged change. */
export const FLOOR_INTEGRATION_ROWS_TOPIC = 'onex.snapshot.projection.floor-integration-rows.v1';
/**
 * OMN-25104: the key column each walked count topic serves its rows by (omnimarket node_projection_done_items and
 * node_projection_floor_integration key_columns). Their rows carry no projection_cursor, id or correlation_id.
 */
const WALKED_COUNT_KEY_COLUMN: ReadonlyMap<string, string> = new Map([[DONE_TOPIC, 'ticket'], [FLOOR_INTEGRATION_ROWS_TOPIC, 'key']]);
/** OMN-25104: the served-count topics whose first page is followed through its since-pages like the decisions walk. */
const WALKED_COUNT_TOPICS: ReadonlySet<string> = new Set(WALKED_COUNT_KEY_COLUMN.keys());

/** A walked count row's key: its topic's key column, else the run key; null when it has neither. */
function countRowKey(topic: string, row: unknown): string | null {
  const column = WALKED_COUNT_KEY_COLUMN.get(topic);
  if (column !== undefined && isRecord(row)) {
    const value = row[column];
    if ((typeof value === 'number' && Number.isFinite(value)) || (typeof value === 'string' && value !== '')) return `${column}:${value}`;
  }
  return runKey(row);
}

const pageFiles = import.meta.glob('../pages/local/*.page.yaml', {
  eager: true,
  query: '?raw',
  import: 'default',
}) as Record<string, string>;
const contractFiles = import.meta.glob('../pages/local/*.contracts.yaml', {
  eager: true,
  query: '?raw',
  import: 'default',
}) as Record<string, string>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isDashboardView(value: unknown): value is LocalDashboardView {
  return isRecord(value)
    && typeof value.dashboard_id === 'string'
    && typeof value.name === 'string'
    && isRecord(value.layout)
    && Array.isArray(value.widgets);
}

function isComponentContract(value: unknown): value is LocalComponentContract {
  if (!isRecord(value) || typeof value.component_id !== 'string' || typeof value.title !== 'string') return false;
  if (!COMPONENT_WIDGET_KINDS.some(kind => kind === value.component_kind)) return false;
  if (!isRecord(value.contract_version) || !Array.isArray(value.data_bindings)) return false;
  return value.data_bindings.every((binding) => isRecord(binding)
    && typeof binding.binding_id === 'string'
    && typeof binding.projection_topic === 'string'
    && typeof binding.ordering_authority_field === 'string');
}

/** Load a dashboard and its component/binding contracts from JSON-compatible YAML. */
export function loadLocalPageConfig(page: LocalPageName): LocalPageDocument {
  const configPath = `../pages/local/${page}.page.yaml`;
  const contractsPath = `../pages/local/${page}.contracts.yaml`;
  const configSource = pageFiles[configPath];
  const contractsSource = contractFiles[contractsPath];
  if (typeof configSource !== 'string' || typeof contractsSource !== 'string') {
    throw new Error(`Local dashboard page or component contracts are missing: ${page}`);
  }
  const dashboard: unknown = JSON.parse(configSource);
  const contracts: unknown = JSON.parse(contractsSource);
  if (!isDashboardView(dashboard) || !isRecord(contracts) || !Array.isArray(contracts.components)) {
    throw new Error(`Local dashboard page is invalid: ${page}`);
  }
  const emptyStates = contracts.page_empty_state_reasons;
  if (!Array.isArray(emptyStates) || !emptyStates.every((reason) => reason === 'NO_RUNS_YET' || reason === 'BASELINE_UNRESOLVED')) {
    throw new Error(`Local dashboard page empty-state contract is invalid: ${page}`);
  }
  if (!contracts.components.every(isComponentContract)) {
    throw new Error(`Local dashboard component contract is invalid: ${page}`);
  }
  return {
    dashboard,
    components: contracts.components,
    empty_state_reasons: emptyStates,
  };
}

/**
 * Read the declared exposures through the HTTP projection source only. One exposure that is not served, answers an
 * error or never answers fails only its own snapshot (the widgets bound to it say why); the page still loads.
 */
export async function loadLocalPageSnapshots(
  page: LocalPageDocument,
  source: ProtocolSnapshotSource,
  options: LocalPageLoadOptions,
): Promise<BoundProjectionSnapshot[]> {
  if (options.mode !== 'http') {
    throw new Error('Local dashboard pages require HTTP mode for runtime exposures');
  }
  if (!source.readSnapshot) throw new Error('HTTP snapshot source does not support snapshots');
  const topics = new Set([
    ...page.components.flatMap((component) =>
      (component.data_bindings ?? []).map((binding) => binding.projection_topic),
    ),
    ...(options.headerTopics ?? []),
  ]);
  const readTopicResult = async (
    topic: string,
    params?: Readonly<Record<string, string>>,
    onLate?: (snapshot: BoundProjectionSnapshot) => void | Promise<void>,
  ): Promise<BoundProjectionSnapshot> => {
    if (!options.availableTopics.has(topic)) {
      return failedSnapshot(topic, { kind: 'not-served', message: `Not served: ${topic}` });
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), readDeadlineMs(topic)); });
    try {
      const request = sharedRead(source, topic, topic === DELEGATION_DECISIONS_TOPIC ? withDecisionsWindow(params) : params);
      const answer = await Promise.race([request, timeout]);
      if (answer === 'timeout') {
        // Five seconds is a UI deadline, not a cancellation of the bounded HTTP
        // request. Recover in place if that same request subsequently succeeds.
        if (onLate && options.onSnapshot) {
          void request.then(result => {
            if (options.isCurrent?.() === false) return;
            return onLate({ topic, ...result });
          }).catch(() => { /* The typed timeout remains; the next refresh can retry. */ });
        }
        return failedSnapshot(topic, { kind: 'timeout', message: `${topic}: no answer in ${readDeadlineMs(topic) / 1000} s` });
      }
      return { topic, ...answer };
    } catch (cause) {
      if (isTenantNotConfiguredError(cause)) {
        return failedSnapshot(topic, { kind: 'tenant-not-configured', message: cause.message });
      }
      // OMN-19994: the read node's declared refusal for a store that has no table for this exposure is a typed
      // not-served state (a fresh local store has no savings table), not an HTTP error.
      if (cause instanceof ProjectionReadRefusedError && cause.code === 'projection_table_missing') {
        return failedSnapshot(topic, { kind: 'not-served', message: `Not served: ${topic} (this store has no table for it)` });
      }
      return failedSnapshot(topic, { kind: 'error', message: readErrorMessage(topic, cause) });
    } finally {
      clearTimeout(timer);
    }
  };
  const publish = (snapshot: BoundProjectionSnapshot) => {
    if (options.isCurrent?.() !== false) options.onSnapshot?.(snapshot);
  };
  const perRun = [...topics].filter(isPerRunTopic);
  /**
   * OMN-21970 AC3: decisions.v1's first page is its newest 500 runs. When more exist it names the start of an ascending
   * walk; every page of that walk is read and merged by run, so each served run appears once. A page that fails, a
   * cursor that does not move, or a row with no key stops the walk, and the read stays marked incomplete (truncated)
   * with the runs read so far, never presented as the whole store, and says how far back its first page went
   * (readBackTo): the walk reads on from the oldest end, so what it adds does not extend the newest part. options.decisionsWalk.maxPages bounds the
   * since-page requests; with maxPages 0 and a previous snapshot, the newest page is merged into it.
   */
  const walkDecisions = async (first: BoundProjectionSnapshot): Promise<BoundProjectionSnapshot> => {
    if (first.failure || first.truncated !== true || typeof first.nextCursor !== 'string') return first;
    const maxPages = options.decisionsWalk?.maxPages ?? DECISIONS_WALK_MAX_PAGES;
    if (maxPages === 0 && options.decisionsWalk?.previous) {
      return mergeNewestDecisions(options.decisionsWalk.previous, first);
    }
    const byRun = new Map<string, unknown>();
    const add = (rows: readonly unknown[]) => rows.every(row => {
      const key = runKey(row);
      if (key === null) return false;
      byRun.set(key, row);
      return true;
    });
    if (!add(first.rows)) return first;
    let cursor: string = first.nextCursor;
    let complete = false;
    for (let pages = 0; pages < maxPages; pages += 1) {
      if (options.isCurrent?.() === false) break;
      const next = await readTopicResult(DELEGATION_DECISIONS_TOPIC, { since: cursor });
      if (next.failure || !add(next.rows)) break;
      if (next.truncated !== true) { complete = true; break; }
      if (typeof next.nextCursor !== 'string' || next.nextCursor === cursor) break;
      cursor = next.nextCursor;
    }
    const rows = [...byRun.values()].sort(newestFirst);
    const { truncated: _truncated, nextCursor: _next, ...rest } = first;
    return complete ? { ...rest, rows, rowCount: rows.length } : { ...rest, rows, rowCount: rows.length, truncated: true, nextCursor: cursor, readBackTo: oldestWritten(first.rows), readUpTo: newestWritten(first.rows) };
  };
  /**
   * OMN-25104: done-items.v1 and floor-integration-rows.v1 answer one page and, when more exist, the origin of an
   * ascending since-walk. Every page is read and merged by row key so the Done and Running figures count every served
   * row. A failed page, a cursor that does not move or an unkeyed row stops the walk and the read stays truncated.
   */
  const walkCountRows = async (topic: string, first: BoundProjectionSnapshot): Promise<BoundProjectionSnapshot> => {
    if (first.failure || first.truncated !== true || typeof first.nextCursor !== 'string') return first;
    const byKey = new Map<string, unknown>();
    const add = (rows: readonly unknown[]) => rows.every(row => {
      const key = countRowKey(topic, row);
      if (key === null) return false;
      byKey.set(key, row);
      return true;
    });
    if (!add(first.rows)) return first;
    let cursor: string = first.nextCursor;
    let complete = false;
    for (let pages = 0; pages < DECISIONS_WALK_MAX_PAGES; pages += 1) {
      if (options.isCurrent?.() === false) break;
      const next = await readTopicResult(topic, { since: cursor });
      if (next.failure || !add(next.rows)) break;
      if (next.truncated !== true) { complete = true; break; }
      if (typeof next.nextCursor !== 'string' || next.nextCursor === cursor) break;
      cursor = next.nextCursor;
    }
    const rows = [...byKey.values()];
    const { truncated: _truncated, nextCursor: _next, ...rest } = first;
    return complete ? { ...rest, rows, rowCount: rows.length } : { ...rest, rows, rowCount: rows.length, truncated: true, nextCursor: cursor };
  };
  let workFiguresOn: Promise<boolean> | undefined;
  const workFiguresAllowed = (): Promise<boolean> => {
    const reader = options.workFigures;
    if (reader === undefined) return Promise.resolve(true);
    // A setting read that throws, fails or does not answer in time keeps the local default (on), and never holds
    // up the load (review of #574).
    workFiguresOn ??= new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(true), WORK_FIGURES_READ_TIMEOUT_MS);
      const settle = (value: boolean) => { clearTimeout(timer); resolve(value); };
      Promise.resolve()
        .then(() => reader())
        .then(value => settle(value !== false), () => settle(true));
    });
    return workFiguresOn;
  };
  const readTopic = async (topic: string, params?: Readonly<Record<string, string>>) => {
    if (params === undefined && WALKED_COUNT_TOPICS.has(topic) && !(await workFiguresAllowed())) {
      const unread = unreadSnapshot(topic);
      publish(unread);
      return unread;
    }
    // OMN-24458: the decisions list names its window; a windowed page has no cursor, so it is never walked.
    const readParams = topic === DELEGATION_DECISIONS_TOPIC && params === undefined && options.decisionsRouteWindow !== undefined
      ? { window: options.decisionsRouteWindow }
      : params;
    const windowed = (snapshot: BoundProjectionSnapshot): BoundProjectionSnapshot =>
      (readParams !== undefined && readParams !== params ? { ...snapshot, askedWindow: readParams.window } : snapshot);
    const read = windowed(await readTopicResult(topic, readParams, async answered => {
      const late = windowed(answered);
      publish(isPerRunTopic(topic) ? { ...late, runId: params?.correlation_id ?? null } : late);
      // A delayed decisions response may be the first time the newest run is
      // known. Fetch only its per-run reads, with the same caller/current-state guard.
      if (topic === DELEGATION_DECISIONS_TOPIC && perRun.length > 0
        && !options.runId && options.isCurrent?.() !== false) {
        await readRun(newestRunId(page, [late]));
      }
    }));
    const snapshot = params !== undefined ? read
      : topic === DELEGATION_DECISIONS_TOPIC ? await walkDecisions(read)
      : WALKED_COUNT_TOPICS.has(topic) ? await walkCountRows(topic, read)
      : read;
    // Per-run reads need their correlation attached before they can be published.
    if (!isPerRunTopic(topic)) publish(snapshot);
    return snapshot;
  };
  const others = [...topics].filter((topic) => !isPerRunTopic(topic));
  if (perRun.length === 0) return Promise.all(others.map((topic) => readTopic(topic)));
  // A per-run exposure is read for exactly one run and never without an id. With no run to name, it is not read at all.
  const readPerRun = async (topic: string, runId: string | null): Promise<BoundProjectionSnapshot> => {
    const snapshot = runId === null && options.availableTopics.has(topic)
      ? { ...unreadSnapshot(topic), runId }
      : { ...(await readTopic(topic, runId === null ? undefined : { correlation_id: runId })), runId };
    publish(snapshot);
    return snapshot;
  };
  // OMN-23413 AC48: beside its steps, the run's own decision row, read for that run alone. Read directly (not through
  // readTopic) so it never replaces or walks the decisions list; a late answer is published under the run's key.
  const readRunDecision = async (runId: string | null): Promise<BoundProjectionSnapshot> => {
    const snapshot = runId === null
      ? { ...unreadSnapshot(RUN_DECISION_SNAPSHOT), runId }
      : {
        ...(await readTopicResult(DELEGATION_DECISIONS_TOPIC, { correlation_id: runId }, (late) => {
          publish({ ...late, topic: RUN_DECISION_SNAPSHOT, runId });
        })),
        topic: RUN_DECISION_SNAPSHOT,
        runId,
      };
    publish(snapshot);
    return snapshot;
  };
  const readsRunDecision = topics.has(DELEGATION_DECISIONS_TOPIC);
  const readRun = (runId: string | null) => Promise.all([
    ...perRun.map((topic) => readPerRun(topic, runId)),
    ...(readsRunDecision ? [readRunDecision(runId)] : []),
  ]);
  const asked = options.runId ?? null;
  if (asked !== null) {
    const [run, rest] = await Promise.all([readRun(asked), Promise.all(others.map((topic) => readTopic(topic)))]);
    return [...rest, ...run];
  }
  const read = await Promise.all(others.map((topic) => readTopic(topic)));
  return [...read, ...await readRun(newestRunId(page, read))];
}

function unreadSnapshot(topic: string): BoundProjectionSnapshot {
  return { topic, rows: [], rowCount: 0, dataFreshness: 'unknown', latestEventAt: null, readAt: new Date().toISOString() };
}

function failedSnapshot(topic: string, failure: ProjectionReadFailure): BoundProjectionSnapshot {
  return { ...unreadSnapshot(topic), failure };
}

/**
 * WF-3: the correlation id of the newest real run, by the declared ordering authority of the decisions binding that
 * sits beside the run-trace binding. Null when that read failed, served no real run, or its newest one records no id.
 * OMN-27629 A3: a fixture or experiment row is passed over, because the page hides it.
 */
export function newestRunId(page: LocalPageDocument, snapshots: readonly BoundProjectionSnapshot[]): string | null {
  const binding = page.components
    .filter((component) => (component.data_bindings ?? []).some((candidate) => isPerRunTopic(candidate.projection_topic)))
    .flatMap((component) => component.data_bindings ?? [])
    .find((candidate) => candidate.projection_topic === DELEGATION_DECISIONS_TOPIC);
  if (!binding) return null;
  const snapshot = snapshots.find((candidate) => candidate.topic === binding.projection_topic);
  if (!snapshot || snapshot.failure) return null;
  let newest: Record<string, unknown> | null = null;
  let newestAt = Number.NEGATIVE_INFINITY;
  for (const row of snapshot.rows) {
    if (!isRecord(row) || isFixtureRow(row)) continue;
    const value = row[binding.ordering_authority_field];
    const parsed = typeof value === 'string' ? Date.parse(value) : Number.NaN;
    const at = Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
    if (newest === null || at > newestAt) {
      newest = row;
      newestAt = at;
    }
  }
  const id = newest?.correlation_id;
  return typeof id === 'string' && id.trim() !== '' ? id : null;
}

/** "<exposure>: HTTP 503 ..." from the source's "Projection <exposure> failed: HTTP 503 ..." (never a bare message). */
function readErrorMessage(topic: string, cause: unknown): string {
  const text = cause instanceof Error ? cause.message : String(cause);
  const status = /HTTP \d{3}.*$/.exec(text)?.[0];
  return `${topic}: ${status ?? text}`;
}

/**
 * The next snapshots, keeping a topic's last good rows on screen when its new read failed; the failure and the
 * time those rows were read stay on the snapshot so the widget can say so.
 */
export function withLastGood(
  previous: readonly BoundProjectionSnapshot[],
  next: readonly BoundProjectionSnapshot[],
): BoundProjectionSnapshot[] {
  return next.map((snapshot) => {
    if (!snapshot.failure) return snapshot;
    const prior = previous.find((candidate) => candidate.topic === snapshot.topic);
    if (!prior || (prior.failure && prior.lastGoodAt === undefined)) return snapshot;
    // Last good rows are another run's rows once the run asked for has changed: never keep those (OMN-19987).
    if (prior.runId !== snapshot.runId) return snapshot;
    return { ...prior, failure: snapshot.failure, lastGoodAt: prior.failure ? prior.lastGoodAt : prior.readAt };
  });
}

/** Return display rows for a component, unpacking known projection envelopes. */
export function rowsForLocalComponent(
  component: LocalPageDocument['components'][number],
  snapshots: readonly BoundProjectionSnapshot[],
): unknown[] {
  return rowsForLocalBinding(component, snapshots, 0);
}

/**
 * Rows of one of a component's bindings, unpacking known projection envelopes. Binding 0 supplies the component's
 * rows; a later binding is a lookup the component joins by a served id (a run's cost, a session's decision).
 */
export function rowsForLocalBinding(
  component: LocalPageDocument['components'][number],
  snapshots: readonly BoundProjectionSnapshot[],
  index: number,
): unknown[] {
  const topic = component.data_bindings?.[index]?.projection_topic;
  if (topic === undefined) return [];
  const rows = snapshots.find((snapshot) => snapshot.topic === topic)?.rows ?? [];
  if (topic !== DELEGATION_SAVINGS_TOPIC) return [...rows];
  return rows.flatMap((value) => {
    if (!isRecord(value) || !Array.isArray(value.sessions)) return [];
    return value.sessions.filter(isRecord);
  });
}

/** Keep the two domain-specific empty states explicit instead of substituting zero. */
export function resolveLocalPageEmptyState(
  page: LocalPageDocument,
  snapshots: readonly BoundProjectionSnapshot[],
): LocalPageEmptyState | null {
  // A metering-summary card says why its own figure is missing (a day with no measured run has a null saving), so
  // its rows never switch the whole page to Baseline unresolved or hide a NO_RUNS_YET page (OMN-20009 C3).
  // Environment health is independent of runs too: a running service is not a recorded delegation. So are done tickets.
  const rows = page.components
    .filter((component) => ![METERING_SUMMARY_TOPIC, LOCAL_ENVIRONMENT_TOPIC, DONE_TOPIC].includes(component.data_bindings?.[0]?.projection_topic ?? ''))
    .flatMap((component) => rowsForLocalComponent(component, snapshots));
  // Only a component's first binding supplies its rows; a second binding is a caption (the savings card's baseline
  // line), so it must not switch a page into the Runs session-row rules.
  const rendersSessionRows = page.components.some((component) =>
    component.data_bindings?.[0]?.projection_topic === DELEGATION_SAVINGS_TOPIC,
  );
  // Only the served typed state decides it: a row's own savings figure is read nowhere outside metering-summary.v1
  // (OMN-19980 AC2b), so a null or zero saving no longer switches the page.
  if (!rendersSessionRows && rows.some((value) => isRecord(value) && value.baseline_state === 'BASELINE_UNRESOLVED')
    && page.empty_state_reasons.includes('BASELINE_UNRESOLVED')) {
    return 'BASELINE_UNRESOLVED';
  }
  // A failed read is not an empty store: the widgets bound to it say why, and the page is not NO_RUNS_YET. An exposure
  // the store does not serve (OMN-23330 AC1: delegation.daily.v1 on a store that predates it) is no failed read: its
  // panel says "Not available yet" and it says nothing about runs. The page is NO_RUNS_YET only when at least one
  // exposure that supplies its rows was read, so a store whose run exposure is not served never claims "no runs".
  if (snapshots.some((snapshot) => snapshot.topic !== LOCAL_ENVIRONMENT_TOPIC && snapshot.failure
    && snapshot.failure.kind !== 'not-served')) return null;
  const rowTopics = new Set(page.components
    .map((component) => component.data_bindings?.[0]?.projection_topic ?? '')
    .filter((topic) => topic !== '' && ![METERING_SUMMARY_TOPIC, LOCAL_ENVIRONMENT_TOPIC, DONE_TOPIC].includes(topic)));
  const readARowSource = snapshots.some((snapshot) => rowTopics.has(snapshot.topic) && !snapshot.failure);
  if (rows.length === 0 && readARowSource && page.empty_state_reasons.includes('NO_RUNS_YET')) {
    return 'NO_RUNS_YET';
  }
  return null;
}
