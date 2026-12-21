/**
 * OMN-12943: Contract-backed data adapter for the four ported event-dash views
 * (delegation-evidence, event-bus, experiments, sea-control).
 *
 * Every function reads a REAL projection via `projectionUrl(topic)` → the single
 * `/projection/{topic}` backend (same-origin proxy in serve mode). There is no
 * fixture path here: these views ship live-only. A topic that returns no rows,
 * an `unknown_topic` body, or a `{status:'degraded'}` body resolves to a typed
 * `ProjectionResult` with `rows: []` plus the freshness/degraded/reason fields,
 * so each panel renders an explicit honest empty/degraded state — never mock data.
 *
 * This is the canonical boundary where raw JSON is normalized into typed rows;
 * the page components consume the typed result and never cast `res.json()`
 * themselves (keeps the no-cast-on-parsed-json + no-projection-fallback lint
 * rules satisfied at the call sites).
 *
 * Topic strings live in `shared/types/topics.ts` (TOPICS); never inline a literal.
 */

import { TOPICS } from "@shared/types/topics";
import { GENERATE_REQUEST_TIMEOUT_MS_DEFAULT } from "@/config/generated/data-source-defaults";
import { projectionUrl } from "@/data-source/projection-base-url";
import { resolveTenantFor } from '@/data-source/projection-tenant';
import { authedFetch } from "@/data-source/authed-fetch";

/**
 * SEA node-generation-completed projection topic. Unlike the entries in
 * `TOPICS` (which are all `onex.snapshot.projection.*` snapshot projections),
 * this is a bus EVENT topic that the projection API also serves at
 * `/projection/<topic>` (verified live on :13002). It deliberately does NOT
 * live in `shared/types/topics.ts` because that const is contractually
 * restricted to the `snapshot.projection.*` namespace (enforced by
 * topics.test.ts + the golden-chain coverage gate). Defined here so the SEA +
 * event-bus views can read it without violating that convention.
 */
const NODE_GENERATION_COMPLETED_TOPIC =
  "onex.evt.omnimarket.node-generation-completed.v1";

/**
 * OMN-12999: latest-N window the SEA / Event-Bus tiles actually render.
 *
 * The bus/correlation surfaces show a count plus the newest correlations
 * (subject/model/latency/state); the full `contract_yaml` / `handler_source`
 * payload bodies are never displayed (the contract YAML is only regex-scanned
 * for a node name). The projection contract declares `order_by: created_at DESC`
 * with a `limit: 500` ceiling, so requesting the newest 50 rows is a
 * contract-respecting bounded read. Without this bound the panel pulls the full
 * unbounded payload (~419 KB), whose server-side serialization stalled the tiles
 * at '—' for ~10-28 s (measured 2026-06-11 against the live :13002 backend).
 */
const NODE_GENERATION_WINDOW = 50;

// ── Envelope + result types ──────────────────────────────────────────────────

/** Freshness reported by the projection API envelope. */
export type ProjectionFreshness = "fresh" | "stale" | "degraded" | "unknown";

/** Normalized result of a single projection read. */
export interface ProjectionResult<T> {
  rows: T[];
  rowCount: number;
  freshness: ProjectionFreshness;
  latestEventAt: string | null;
  /** True when the backend reports degraded (missing table / unknown topic / degraded freshness). */
  isDegraded: boolean;
  /** Backend-supplied reason when degraded/unknown (verbatim), else null. */
  degradedReason: string | null;
  /**
   * OMN-24616 AC5: why this read failed -- refused, an HTTP error, a malformed body or row, a topic not served, or a
   * read the runtime reported degraded with no rows -- and null only when the runtime served rows. isDegraded is also
   * true for stale served rows, so a page decides "failed" from this field alone and never shows an empty-success
   * note beside it.
   */
  failureReason: string | null;
  /** OMN-21970: true when the exposure said this answer is one truncated page, so the rows are not all there is. */
  truncated?: boolean;
  /** OMN-21970: where the next page starts (next_cursor), passed back as `since`. */
  nextCursor?: string | null;
  /** OMN-24616 AC6: on a held decisions result, why the newest poll was not served; its rows are the held ones. */
  pollFailureReason?: string | null;
  /** OMN-21970: on the decisions read, true when every page was read, so the rows are every served run. */
  complete?: boolean;
}

interface RawEnvelope {
  rows?: unknown;
  row_count?: unknown;
  data_freshness?: unknown;
  latest_event_at?: unknown;
  status?: unknown;
  reason?: unknown;
  error?: unknown;
  truncated?: unknown;
  next_cursor?: unknown;
}

function asString(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

function asFreshness(v: unknown): ProjectionFreshness {
  // "idle" is the API's word for a fresh cache whose source has gone quiet (protocol-snapshot-source.ts): a current
  // read, so it is fresh, not stale (OMN-21166, 2026-10-25).
  if (v === "idle") return "fresh";
  return v === "fresh" || v === "stale" || v === "degraded" ? v : "unknown";
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

/**
 * Normalize a raw projection-API body into a typed ProjectionResult. Handles
 * the three real backend shapes observed on :13002:
 *   1. `{ rows: [...], row_count, data_freshness, latest_event_at }` (served)
 *   2. `{ status: 'degraded', reason: "table '...' not found at startup" }`
 *   3. `{ error: 'unknown_topic', available_topics: [...] }`
 */
/** What a body that should carry rows carried instead, for the reason the page shows (OMN-24616 AC5). */
function describeRows(body: Record<string, unknown>): string {
  if (!("rows" in body)) return "no rows";
  const rows = body.rows;
  return `rows is ${rows === null ? "null" : `a ${typeof rows}`}`;
}

/** A read that served nothing usable: no rows, its reason in both the degraded and the failure field. */
function failedRead<T>(reason: string, freshness: ProjectionFreshness = "unknown"): ProjectionResult<T> {
  return { rows: [], rowCount: 0, freshness, latestEventAt: null, isDegraded: true, degradedReason: reason, failureReason: reason };
}

/** A value's kind in words, for a malformed-row reason. */
function describeValue(value: unknown): string {
  if (value === undefined) return "missing";
  if (value === null) return "null";
  if (Array.isArray(value)) return "a list";
  return `a ${typeof value}`;
}

function normalize<T>(body: unknown): ProjectionResult<T> {
  if (!isRecord(body)) {
    return failedRead<T>("malformed projection response");
  }
  const env = body as RawEnvelope;

  // Shape 3: unknown topic.
  const errStr = asString(env.error);
  if (errStr) {
    return failedRead<T>(`topic not served (${errStr})`);
  }

  // Shape 2: degraded status with a reason (no rows array).
  const statusStr = asString(env.status);
  if (statusStr === "degraded" && !Array.isArray(env.rows)) {
    // A degraded answer with no reason text is still a failed read (review 517 finding 4).
    const reason = asString(env.reason);
    return { ...failedRead<T>(reason ?? "the runtime reported this read as degraded", "degraded"), degradedReason: reason };
  }

  // A degraded answer that still carries a rows array: with no rows it failed, with its reason; with rows it is stale
  // served data and reads as such (review 517 round 2, finding 1).
  if (Array.isArray(env.rows) && env.rows.length === 0 && (statusStr === "degraded" || env.data_freshness === "degraded")) {
    const reason = asString(env.reason);
    return { ...failedRead<T>(reason ?? "the runtime reported this read as degraded", "degraded"), degradedReason: reason };
  }

  // OMN-24616 AC5: anything else without a rows array is a malformed answer, never an empty, successful read.
  if (!Array.isArray(env.rows)) {
    return failedRead<T>(`malformed projection response: ${describeRows(body)}`);
  }
  // OMN-24616 AC5: every row is an object before any page reads a field from it (review 517 finding 6).
  const badRow = env.rows.findIndex((row) => !isRecord(row));
  if (badRow >= 0) {
    return failedRead<T>(`malformed projection response: row ${badRow + 1} is ${describeValue(env.rows[badRow])}`);
  }

  // Shape 1: served envelope.
  const rows = env.rows as T[];
  const freshness = asFreshness(env.data_freshness);
  const rowCount =
    typeof env.row_count === "number" ? env.row_count : rows.length;
  return {
    rows,
    rowCount,
    freshness,
    latestEventAt: asString(env.latest_event_at),
    isDegraded: freshness !== "fresh",
    degradedReason: null,
    failureReason: null,
    ...(env.truncated === true ? { truncated: true } : {}),
    ...(typeof env.next_cursor === "string" ? { nextCursor: env.next_cursor } : {}),
  };
}

async function readProjection<T>(
  topic: string,
  query?: string,
  rowProblem?: (row: Record<string, unknown>) => string | null,
): Promise<ProjectionResult<T>> {
  // OMN-18159. The ONE place a projection read decides its tenant, so a widget
  // cannot forget to scope and no widget carries a copy of which exposures are
  // scoped -- `resolveTenantFor` asks the server. A refusal is returned as a
  // degraded result rather than an unscoped request: the browser does not issue
  // a read it already knows the server will refuse, and the reason an operator
  // sees names the missing configuration instead of a bare status code.
  const tenant = await resolveTenantFor(topic);
  if (tenant.kind === 'refused') {
    return failedRead<T>(tenant.reason);
  }
  const scopedQuery =
    tenant.kind === 'scoped'
      ? query
        ? `${query}&${tenant.query}`
        : tenant.query
      : query;

  const url = projectionUrl(topic, scopedQuery);
  const res = await authedFetch(url);
  if (!res.ok) {
    return failedRead<T>(`HTTP ${res.status}`);
  }
  const body = (await res.json().catch(() => null)) as unknown;
  const result = normalize<T>(body);
  if (result.failureReason !== null || rowProblem === undefined) return result;
  // OMN-24616 AC5: the topic's own row shape, checked before a page reads it (review 517 finding 6).
  for (const [index, row] of (result.rows as unknown as Record<string, unknown>[]).entries()) {
    const problem = rowProblem(row);
    if (problem !== null) return failedRead<T>(`malformed projection response: row ${index + 1} ${problem}`);
  }
  return result;
}

/**
 * A row field that must be a list of objects, for a topic's row check; with nullable set, a missing or null field is
 * allowed (the page shows it as not measured). Each item is checked, so a nested row a panel reads is an object
 * (review 517 round 2, finding 2).
 */
function listOfRecords(field: string, nullable = false, named?: string): (row: Record<string, unknown>) => string | null {
  return (row) => {
    const value = row[field];
    if (nullable && (value === undefined || value === null)) return null;
    if (!Array.isArray(value)) return `${field} is ${describeValue(value)}`;
    const bad = value.findIndex((item) => !isRecord(item));
    if (bad >= 0) return `${field} item ${bad + 1} is ${describeValue(value[bad])}`;
    if (named === undefined) return null;
    // A nested row the page names by this field must carry it as text (review 517 round 3, finding 1).
    const unnamed = value.findIndex((item) => typeof (item as Record<string, unknown>)[named] !== "string");
    return unnamed >= 0 ? `${field} item ${unnamed + 1} ${named} is ${describeValue((value[unnamed] as Record<string, unknown>)[named])}` : null;
  };
}

/** Every row check of a topic, first problem wins. */
function allOf(...checks: Array<(row: Record<string, unknown>) => string | null>): (row: Record<string, unknown>) => string | null {
  return (row) => checks.map((check) => check(row)).find((problem) => problem !== null) ?? null;
}

// ── Delegation row types (decisions / summary / routing / quality / savings / tokens) ──

export interface DelegationDecisionRow {
  id: string;
  correlation_id: string;
  session_id: string | null;
  task_type: string;
  delegated_to: string | null;
  model_name: string;
  quality_gate_passed: boolean;
  quality_gate_detail: string | null;
  latency_ms: number | null;
  tokens_input: number | null;
  tokens_output: number | null;
  tokens_to_compliance: number | null;
  created_at: string;
  /** OMN-21015: the run's modelled saving as decimal text, with its basis; null when the run was not measured. */
  modelled_savings_usd?: string | null;
  savings_measurement?: string | null;
  savings_baseline_model?: string | null;
  savings_pricing_manifest_version?: string | null;
}

export interface DelegationSummaryRow {
  totalDelegations: number;
  qualityGatePassRate: number;
  qualityGatePassed: number;
  qualityGateTotal: number;
  totalSavingsUsd: number;
  avgLatencyMs: number;
  /** OMN-21304 AC4: fixture delegations the summary's totals include, as served; absent on older rows. */
  fixtureDelegations?: unknown;
  fixtureSavingsUsd?: unknown;
}

export interface ModelRoutingInnerRow {
  count: number;
  task_type: string;
  model_name: string;
  pct_of_model: number;
  pct_of_total: number;
}

export interface ModelRoutingRow {
  total_delegations: number;
  rows: ModelRoutingInnerRow[];
}

export interface QualityGateFailureCategory {
  count: number;
  category: string;
  pct_of_failures: number;
}

export interface QualityGateRow {
  overall_pass_rate: number;
  total_passed: number;
  total_failed: number;
  total_checks: number;
  escalation_count: number;
  escalation_rate: number;
  failure_categories: QualityGateFailureCategory[];
  /** OMN-21166 AC66: the acceptance checks, as served; absent fields stay absent, never 0. */
  by_check_type?: Array<{ check_type?: string | null; passed?: number | null; failed?: number | null; total?: number | null; pass_rate?: number | null }> | null;
  tokens_to_compliance_by_model?: Array<{ model_name?: string | null; avg_tokens?: number | null; avg_attempts?: number | null; sample_count?: number | null }> | null;
  median_tokens_to_compliance?: number | null;
  avg_tokens_to_compliance?: number | null;
  avg_compliance_attempts?: number | null;
}

/**
 * OMN-21166 AC37: the all-time row of cost.savings-overview.v1, the one row Overview's headline cards read. Delegation
 * Evidence reads the same fields so the two pages cannot show different savings, tokens or runs. A field the runtime
 * does not serve yet is absent, never 0.
 */
export interface CostSavingsOverviewRow {
  window: string;
  captured_at: string;
  total_cost_usd?: number | null;
  total_baseline_cost_usd?: number | null;
  total_savings_usd?: number | null;
  tokens_total?: number | null;
  run_count?: number | null;
  measured_run_count?: number | null;
  estimated_run_count?: number | null;
  unknown_run_count?: number | null;
}

export interface SavingsRow {
  cumulative_savings_usd: number;
  cumulative_local_cost_usd: number;
  cumulative_cloud_cost_usd: number;
  baseline_model: string;
  pricing_manifest_version: string;
  session_count: number;
}

export interface TokenUsageByModel {
  model_id: string;
  model_name: string;
  total_tokens: number;
  prompt_tokens: number;
  completion_tokens: number;
  /** Null when no call for the model was priced (OMN-20717). */
  estimated_cost_usd: number | null;
  token_provenance: string;
}

export interface TokenUsageRow {
  total_prompt_tokens: number;
  total_completion_tokens: number;
  total_tokens: number;
  /** Sum of the priced calls; null when none was priced (OMN-20717). */
  total_estimated_cost_usd: number | null;
  /** Calls no cost model priced; served beside the total (OMN-20717). */
  unpriced_call_count?: number;
  by_model: TokenUsageByModel[];
}

/** Correlation-trace row — carries prompt_text / response_text per correlation_id. */
export interface CorrelationTraceRow {
  id: string;
  correlation_id: string;
  task_type: string;
  model_name: string;
  quality_gate_passed: boolean;
  quality_gate_detail: string | null;
  latency_ms: number | null;
  tokens_input: number | null;
  tokens_output: number | null;
  cost_usd: number | null;
  cost_savings_usd: number | null;
  routing_rule: string | null;
  prompt_text: string | null;
  response_text: string | null;
  created_at: string;
}

// ── SEA / node-generation row type ───────────────────────────────────────────

/**
 * One row from the node-generation-completed.v1 projection, backed by the
 * `generation_events` table (node_projection_delegation reducer).
 *
 * Fields mirror the projection_api.exposures columns in the
 * node_projection_delegation contract.yaml verbatim — never add a field here
 * that the projection contract does not expose. Column additions require a
 * backend migration + contract update first.
 *
 * OMN-13166: `semantic_checked` / `semantic_passed` — behavioral verdict (shape
 * valid ≠ behaviorally correct; gate-zero false-greens are now visible).
 * OMN-13289: `corpus_checked` / `corpus_passed` / `corpus_errors` — validator
 * acceptance verdict (a shape-valid generated scanner that fails corpus = false).
 */
export interface NodeGenerationRow {
  id: string;
  correlation_id: string;
  task_description: string;
  provider: string;
  model_id: string;
  endpoint_class: string;
  attempt_count: number;
  total_latency_e2e_ms: number;
  contract_passed: boolean;
  /** OMN-13166: true when the behavioral semantic check ran. */
  semantic_checked: boolean;
  /** OMN-13166: true when the generated node passed behavioral validation. */
  semantic_passed: boolean;
  /** OMN-13289: true when a validator acceptance corpus gate ran. */
  corpus_checked: boolean;
  /** OMN-13289: true when the generated scanner passed every corpus fixture. */
  corpus_passed: boolean;
  /** OMN-13289: list of corpus fixture errors when corpus_passed is false. */
  corpus_errors: unknown[];
  cost_inference_usd: string;
  contract_yaml: string;
  handler_source: string;
  output_payload_sha256: string;
  contract_sha256: string;
  handler_sha256: string;
  routing_source: string;
  resolved_endpoint: string;
  projection_owner: string;
  timestamp: string;
  created_at: string;
}

// ── Registration row (event-bus liveness) ────────────────────────────────────

export interface RegistrationRow {
  service_name: string;
  service_type: string | null;
  updated_at?: string;
}

// ── AB-compare row (experiments — PER-CALL projection shape) ─────────────────

/**
 * One PER-CALL row from `onex.snapshot.projection.ab-compare.v1`, backed by the
 * `llm_call_metrics` table (created in OMN-12970). Columns are the snake_case
 * projection-API columns verbatim. Each row is a single LLM call; the panel
 * aggregates these into per-model rollups (see ab-compare-aggregate.ts).
 *
 * Token usage is honest-nullable: the exp0 emitter currently writes
 * `prompt_tokens=0` / `usage_source='MISSING'` when the provider returned no
 * usage (tracked upstream by OMN-12994). The aggregation layer treats those as
 * ABSENT usage — never 0 masquerading as a measured value.
 */
export interface AbCompareRow {
  correlation_id: string;
  model_id: string;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  estimated_cost_usd: number | null;
  latency_ms: number | null;
  usage_source: string | null;
  created_at: string;
  task_description?: string;
}

// ── Context-ROI experiment score row (OMN-12955) ─────────────────────────────

/**
 * One projection row from
 * `onex.snapshot.projection.context.experiment-scores.v1`, backed by the
 * `context_roi_scores` table (omnimarket node_projection_context_roi). One row
 * per (run × task × arm × trial) cell captured by the context-ROI runner.
 * Columns are the snake_case projection-API columns verbatim — normalization
 * to the heatmap/hero view shapes happens in the panel layer.
 */
export interface ContextExperimentScoreRow {
  id: string;
  run_id: string;
  correlation_id: string;
  task_id: string;
  run_order: number;
  context_factor_subset: string;
  context_pack_hash: string;
  attempt_count: number;
  first_pass_success: boolean;
  final_success: boolean;
  failure_stage: string;
  prompt_tokens: number;
  completion_tokens: number;
  tokens_used: number;
  estimated_cost: number;
  model_id: string;
  provider: string;
  endpoint_ref: string;
  proof_class: string;
  created_at: string;
  updated_at: string;
}

// ── Public fetchers ──────────────────────────────────────────────────────────

const runKey = (row: unknown): string | null => {
  if (row === null || typeof row !== "object") return null;
  const record = row as Record<string, unknown>;
  for (const field of ["projection_cursor", "id", "correlation_id"]) {
    const value = record[field];
    if ((typeof value === "number" && Number.isFinite(value)) || (typeof value === "string" && value !== "")) return `${field}:${value}`;
  }
  return null;
};
const writtenAt = (row: unknown): number => {
  const value = row !== null && typeof row === "object" ? (row as Record<string, unknown>).written_at : undefined;
  const parsed = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
};
const walkCursor = (row: unknown): number => {
  const value = row !== null && typeof row === "object" ? (row as Record<string, unknown>).projection_cursor : undefined;
  return typeof value === "number" ? value : 0;
};

/**
 * OMN-24472: the newest decisions page folded into the result a poll already holds from the last full walk (the shape
 * of mergeNewestDecisions in src/layout/local-page-loader.ts): every run of either side once, the newest page's row
 * winning a key clash, sorted newest first. A failed newest read keeps the held runs marked stale — a failed poll
 * never drops history. A row without a run key cannot be merged, so the newest page is returned incomplete. The merge
 * keeps the held result's completeness, except when the newest page shares no run with the held one and is itself
 * truncated: runs may then sit unread between the two, so the merge stays incomplete at the newest page's own cursor.
 */
export function mergeNewestDecisionResults(
  held: ProjectionResult<DelegationDecisionRow>,
  newest: ProjectionResult<DelegationDecisionRow>,
): ProjectionResult<DelegationDecisionRow> {
  if (newest.rows.length === 0 && (newest.degradedReason !== null || newest.isDegraded)) {
    return { ...held, freshness: "stale", pollFailureReason: newest.failureReason ?? newest.degradedReason ?? "the newest read was not served" };
  }
  const byRun = new Map<string, DelegationDecisionRow>();
  const add = (rows: readonly DelegationDecisionRow[]) => rows.every(row => {
    const key = runKey(row);
    if (key === null) return false;
    byRun.set(key, row);
    return true;
  });
  if (!add(held.rows) || !add(newest.rows)) return { ...newest, complete: false };
  const heldKeys = new Set<string>();
  for (const row of held.rows) {
    const key = runKey(row);
    if (key !== null) heldKeys.add(key);
  }
  const sharesRunKey = newest.rows.some((row) => {
    const key = runKey(row);
    return key !== null && heldKeys.has(key);
  });
  const rows = [...byRun.values()].sort((a, b) => writtenAt(b) - writtenAt(a) || walkCursor(b) - walkCursor(a));
  const { truncated: _truncated, nextCursor: _nextCursor, ...rest } = newest;
  if (!sharesRunKey && newest.truncated === true) {
    return { ...rest, rows, rowCount: rows.length, complete: false, truncated: true, nextCursor: newest.nextCursor };
  }
  return {
    ...rest,
    rows,
    rowCount: rows.length,
    ...(held.complete !== undefined ? { complete: held.complete } : {}),
    ...(held.truncated !== undefined || held.nextCursor !== undefined
      ? { truncated: held.truncated, nextCursor: held.nextCursor }
      : {}),
  };
}

/**
 * OMN-19998: no view may walk the run history on a first load. With nothing held this reads ONLY the newest page (one
 * readProjection call): complete is true exactly when that page is the whole store (not truncated, not degraded).
 * OMN-21970's first-load walk is gone; older runs are read by fetchMoreDelegationDecisions, one page per call (the
 * viewer's Load more). OMN-24472: a fetch that holds a result — a page timer poll — also reads only the newest page,
 * merged into what is held, so a poll never walks the run history either.
 */
export async function fetchDelegationDecisions(
  held?: ProjectionResult<DelegationDecisionRow>,
): Promise<ProjectionResult<DelegationDecisionRow>> {
  const first = await readProjection<DelegationDecisionRow>(TOPICS.delegationDecisions);
  if (held !== undefined && held.rows.length > 0 && held.failureReason === null) {
    return mergeNewestDecisionResults(held, first);
  }
  return { ...first, complete: first.truncated !== true && first.failureReason === null };
}

/**
 * OMN-19998: one page of older runs, the viewer's Load more control on the event-dash views (the ProjectionResult
 * twin of the page loader's loadMoreDecisions). Reads EXACTLY ONE page from where the held result's walk stopped
 * (readProjection with `since=${encodeURIComponent(cursor)}`), folds its rows into held.rows by run key, newest
 * first, and takes truncated/nextCursor from the page: a page that is not truncated ends the walk (no truncated, no
 * nextCursor on the result), and the result keeps the rest of held's fields. A held result that is not truncated (or
 * carries no string cursor) has nothing older to read, so nothing is sent. On failure or a stuck cursor (a page
 * whose nextCursor equals the cursor sent) it returns held unchanged — degradedReason untouched, throws nothing.
 * Complete is true only when the page ended the walk and held and page both had no degradedReason.
 */
export async function fetchMoreDelegationDecisions(
  held: ProjectionResult<DelegationDecisionRow>,
): Promise<ProjectionResult<DelegationDecisionRow>> {
  if (held.truncated !== true || typeof held.nextCursor !== "string") return held;
  const cursor = held.nextCursor;
  let page: ProjectionResult<DelegationDecisionRow>;
  try {
    page = await readProjection<DelegationDecisionRow>(TOPICS.delegationDecisions, `since=${encodeURIComponent(cursor)}`);
  } catch {
    return held;
  }
  if (page.rows.length === 0 && (page.failureReason !== null || page.isDegraded)) return held;
  const byRun = new Map<string, DelegationDecisionRow>();
  const add = (rows: readonly DelegationDecisionRow[]) => rows.every(row => {
    const key = runKey(row);
    if (key === null) return false;
    byRun.set(key, row);
    return true;
  });
  if (!add(held.rows) || !add(page.rows)) return held;
  if (page.truncated === true && page.nextCursor === cursor) return held;
  const rows = [...byRun.values()].sort((a, b) => writtenAt(b) - writtenAt(a) || walkCursor(b) - walkCursor(a));
  const { truncated: _truncated, nextCursor: _nextCursor, complete: _complete, ...rest } = held;
  return page.truncated === true
    ? {
      ...rest,
      rows,
      rowCount: rows.length,
      complete: false,
      truncated: true,
      ...(typeof page.nextCursor === "string" ? { nextCursor: page.nextCursor } : {}),
    }
    : { ...rest, rows, rowCount: rows.length, complete: held.failureReason === null && page.failureReason === null };
}

export const fetchDelegationSummary = (): Promise<
  ProjectionResult<DelegationSummaryRow>
> => readProjection<DelegationSummaryRow>(TOPICS.delegationSummary);

export const fetchDelegationModelRouting = (): Promise<
  ProjectionResult<ModelRoutingRow>
> => readProjection<ModelRoutingRow>(TOPICS.delegationModelRouting, undefined, listOfRecords("rows", false, "model_name"));

export const fetchDelegationQualityGate = (): Promise<
  ProjectionResult<QualityGateRow>
> => readProjection<QualityGateRow>(TOPICS.delegationQualityGate, undefined, allOf(
  listOfRecords("failure_categories", true), listOfRecords("by_check_type", true), listOfRecords("tokens_to_compliance_by_model", true),
));

export const fetchCostSavingsOverview = (): Promise<
  ProjectionResult<CostSavingsOverviewRow>
> => readProjection<CostSavingsOverviewRow>(TOPICS.costSavingsOverview);

/**
 * OMN-21166 AC50: the metering fold Overview reads when the old aggregate is not in the local store, so Delegation
 * Evidence can show the same headline figures from the same row.
 */
export const fetchMeteringSummary = (): Promise<
  ProjectionResult<Record<string, unknown>>
> => readProjection<Record<string, unknown>>(TOPICS.meteringSummary);

export const fetchDelegationSavings = (): Promise<
  ProjectionResult<SavingsRow>
> => readProjection<SavingsRow>(TOPICS.delegationSavings);

export const fetchDelegationTokenUsage = (): Promise<
  ProjectionResult<TokenUsageRow>
> => readProjection<TokenUsageRow>(TOPICS.delegationTokenUsage, undefined, listOfRecords("by_model", false, "model_name"));

export const fetchCorrelationTrace = (
  correlationId: string,
): Promise<ProjectionResult<CorrelationTraceRow>> =>
  readProjection<CorrelationTraceRow>(
    TOPICS.delegationCorrelationTrace,
    `correlation_id=${encodeURIComponent(correlationId)}`,
  );

export const fetchNodeGenerations = (): Promise<
  ProjectionResult<NodeGenerationRow>
> =>
  readProjection<NodeGenerationRow>(
    NODE_GENERATION_COMPLETED_TOPIC,
    `limit=${NODE_GENERATION_WINDOW}&order=desc`,
  );

// ── Generate (thin publisher) — OMN-13004 ────────────────────────────────────
//
// The SEA Control Plane generate form POSTs a task description to `/api/sea/generate`
// (same-origin; the vite proxy forwards it to the single projection backend).
// That backend is a THIN PUBLISHER: it wraps the request in the canonical
// ModelEventEnvelope and publishes ONE command to
// `onex.cmd.omnimarket.node-generation-requested.v1`. The existing
// node_generation_consumer does the work and emits the terminal
// node-generation-completed.v1 event the projection panels already render.
//
// This function does NOT generate anything client-side; it only kicks the bus
// and returns the correlation id the UI polls the projection for. There is no
// fallback path — a non-OK response surfaces a typed Error the form renders
// honestly.

/** Response of `POST /api/sea/generate` — the minted correlation id and topic. */
export interface GenerateResponse {
  correlation_id: string;
  topic: string;
  /** Backend-reported status — present when the backend signals a failure inline
   *  (e.g. `status: 'failed'`) rather than via HTTP error code. */
  status?: string;
  /** Error detail reported by the backend in an inline failure response. */
  error?: string;
  /** Human-readable message reported by the backend. */
  message?: string;
}

/** The contract-declared SEA generation endpoint path. */
export const GENERATE_ENDPOINT = "/api/sea/generate";

/**
 * The runtime edge accepts a terminal-wait timeout up to 600 seconds and adds
 * five seconds of transport grace. Generation must not inherit the 20-second
 * projection-read timeout or the browser reports failure while the accepted
 * workflow is still completing and projecting its result.
 */
export const GENERATE_REQUEST_TIMEOUT_MS = GENERATE_REQUEST_TIMEOUT_MS_DEFAULT;

/**
 * Publish a node-generation request via the thin publisher. Resolves to the
 * correlation id on success; rejects with a typed Error on any non-OK response
 * so the caller renders an explicit failure state (never a silent success).
 *
 * @param taskDescription The natural-language task to generate a node for.
 * @param baseUrl Optional backend base URL. When omitted the endpoint path is
 *   used as-is (relative, same-origin). Pass the result of
 *   `resolveCommandBaseUrl()` when the caller needs to honour the data-source
 *   chrome override — the caller must check for `null` (file mode) before
 *   calling this function.
 */
export async function submitGeneration(
  taskDescription: string,
  baseUrl?: string,
): Promise<GenerateResponse> {
  const endpoint = baseUrl !== undefined
    ? `${baseUrl}${GENERATE_ENDPOINT}`
    : GENERATE_ENDPOINT;
  const res = await authedFetch(
    endpoint,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ task_description: taskDescription }),
    },
    GENERATE_REQUEST_TIMEOUT_MS,
  );
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(
      `Generate request failed (HTTP ${res.status})${detail ? `: ${detail}` : ""}`,
    );
  }
  const body = (await res.json().catch(() => null)) as unknown;
  if (
    !isRecord(body) ||
    typeof body.correlation_id !== "string"
  ) {
    throw new Error(
      "Generate request returned a malformed response (missing correlation_id).",
    );
  }
  return {
    correlation_id: body.correlation_id,
    topic: typeof body.topic === "string" ? body.topic : "",
    status: typeof body.status === "string" ? body.status : undefined,
    error: typeof body.error === "string" ? body.error : undefined,
    message: typeof body.message === "string" ? body.message : undefined,
  };
}

// ── Log-entries (trace-explorer) ─────────────────────────────────────────────

/** One row from `GET /api/projections/log-entries?correlation_id=<id>`. */
export interface LogEntryRow {
  entry_id: string;
  timestamp: string;
  node_name: string;
  function_name: string;
  level: string;
  message: string;
  duration_ms: number | null;
  metadata: Record<string, string>;
}

/** The /api/projections/log-entries endpoint path. */
export const LOG_ENTRIES_ENDPOINT = "/api/projections/log-entries";

/**
 * Fetch log entries for a single correlation_id from the log-entries projection
 * endpoint. OMN-24616 AC5: an HTTP error or a malformed body is refused with its reason, never read as "no log
 * entries"; the caller shows the reason.
 */
export async function fetchLogEntries(
  correlationId: string,
): Promise<LogEntryRow[]> {
  const url = `${LOG_ENTRIES_ENDPOINT}?correlation_id=${encodeURIComponent(correlationId)}`;
  const res = await authedFetch(url);
  if (!res.ok) throw new Error(`log-entries read failed: HTTP ${res.status}`);
  const body = (await res.json().catch(() => null)) as unknown;
  if (Array.isArray(body)) return body as LogEntryRow[];
  if (isRecord(body) && Array.isArray(body.rows)) return body.rows as LogEntryRow[];
  // OMN-24616 AC5: a 200 that is not rows is refused with its reason, never read as "no log entries".
  throw new Error(
    `malformed log-entries response: ${isRecord(body) ? describeRows(body) : `a ${body === null ? "null" : typeof body}`}`,
  );
}

export const fetchRegistration = (): Promise<
  ProjectionResult<RegistrationRow>
> => readProjection<RegistrationRow>(TOPICS.registration);

export const fetchAbCompare = (): Promise<ProjectionResult<AbCompareRow>> =>
  readProjection<AbCompareRow>(TOPICS.abCompare);

export const fetchContextExperimentScores = (): Promise<
  ProjectionResult<ContextExperimentScoreRow>
> => readProjection<ContextExperimentScoreRow>(TOPICS.contextExperimentScores);
