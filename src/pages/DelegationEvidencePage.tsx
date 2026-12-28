import { formatDashboardCount } from '@/theme/format';
import { modelCallTimeOf } from '@/contracts/run-duration';
import { useHostedDashboard } from '@/hooks/useHostedDashboard';
import { NOT_MEASURED, NOT_RECORDED } from '@/theme/format';
/**
 * OMN-12943 — Delegation Evidence (ported from prototype view-delegation.jsx).
 *
 * SOURCE: Claude Design prototype app/view-delegation.jsx (DelegationView).
 * Every panel reads a REAL delegation projection via src/services/event-dash-api.ts.
 * data.jsx fixtures were a SHAPE REFERENCE only and do not ship. A panel whose
 * projection returns no rows / is degraded renders an explicit honest state.
 */

import { useEffect, useState, type ReactNode, type CSSProperties } from 'react';
import { COST_NOT_MEASURED } from './local/page-shared';
import { customerReason, withDeveloperDetail } from '@/pages/local/customer-reason';
import { useFrameStore } from '@/store/store';
import { isTenantNotConfiguredReason } from '@/data-source/projection-tenant';
import { publishLocalPageRead } from '@/services/local-page-refresh';
import { formatDashboardUsd as formatUsd } from '@/theme/format';
import { isUnavailableField } from '@/components/dashboard/field-identity';
import { EvPageShell } from '@/components/dashboard/event-dash/EvPageShell';
import { KpiStrip } from '@/components/dashboard/KpiStrip';
import { ConfirmDialog, DashboardTabs, Dialog, TokenCount } from '@/theme/design-system/components';
import { RankedBars } from '@/theme/design-system/charts';
import {
  Badge,
  CodeBlock,
  DataTable,
  EvEmpty,
  FreshnessChip,

  KV,
  Panel,
  StateBadge,
  derivePageBadge,
  fmtLatency,
  shortId,
  type DataColumn,
  type ProjectionSnapshot,
} from '@/components/dashboard/event-dash/primitives';
import {
  useCorrelationTrace,
  useDelegationDecisions,
  useDelegationModelRouting,
  useDelegationQualityGate,
  useDelegationSavings,
  useDelegationSummary,
  useDelegationTokenUsage,
  useLoadMoreDelegationDecisions,
  useMeteringSummary,
} from '@/components/dashboard/event-dash/useEventDashData';
import type {
  QualityGateRow,
  CorrelationTraceRow,
  DelegationDecisionRow,
  DelegationSummaryRow,
} from '@/services/event-dash-api';
import {
  captionText, meteringMoneyBasis, meteringTokens, pickMeteringRow, runModelledCell,
} from '@/pages/LocalDashboardPage';

import { formatDuration } from '@/theme/format';
import { percent as sharePercent } from '@/theme/design-system/charts';
import { escalationReason, taskLabel } from '@/pages/local/plain-text';
import { readableTime } from '@/theme/format';
import { ModelTiersContext, TierLegend, useModelColor, useModelIdentityStyle } from '@/components/dashboard/model-tiers';
import { modelTiersFrom } from '@/lib/dashboard-colors';
import { Bot, FileJson, FileSpreadsheet, ListChecks, TriangleAlert } from '@/theme/design-system/icons';
import { fixed as fmtFixed } from '@/theme/format';
// OMN-23330 AC25: this file's fixed inline styles are classes in DelegationEvidencePage.static.css.
import './DelegationEvidencePage.static.css';
import { csvCell } from '@/theme/format/csv-cell';

/**
 * OMN-21166 AC72 pass 1: a rate on Evidence reads to one decimal, as Overview writes the same served rate (91.6%, not
 * 92%), and a rate above zero never reads 0%.
 */
const passRate = (value: number | null | undefined): string =>
  value == null || !Number.isFinite(value) ? NOT_MEASURED : sharePercent(value);

const recordedMoney = (value: unknown) => isUnavailableField(value) || !Number.isFinite(Number(value))
  ? NOT_MEASURED : formatUsd(value);

function decisionModelledSaving(decision: DelegationDecisionRow | undefined): string {
  if (!decision) return 'Not measured';
  const figure = runModelledCell(decision as unknown as Record<string, unknown>);
  if (figure.startsWith('Not measured')) return figure;
  return `${figure} · modelled · ${pricingLabel(decision.savings_pricing_manifest_version) ?? 'pricing Not measured'}`;
}

/** A served whole number grouped for reading, or why there is none; never 0 for a missing field. */
function servedCount(value: unknown): string {
  return isUnavailableField(value) || !Number.isFinite(Number(value)) ? 'Not measured' : formatDashboardCount(value);
}

/** A served dollar total to the cent, grouped as Overview shows it, or why there is none. */
function servedUsd(value: unknown): string {
  if (isUnavailableField(value) || !Number.isFinite(Number(value))) return 'Not measured';
  return formatUsd(value);
}

/**
 * OMN-21166: the savings panel's pricing tag. A served version that is a number reads "pricing v3"; anything else is
 * named as served ("pricing savings-estimated"), never with a "v" glued to a word. No version served, no tag.
 */
export function pricingLabel(version: unknown): string | null {
  if (isUnavailableField(version)) return null;
  const text = String(version).trim();
  if (text === '') return null;
  return /^\d/.test(text) ? `pricing v${text}` : `pricing ${text}`;
}

// OMN-22168: escalationReason moved to plain-text so Overview can use it without importing this page (and its styles).
export { escalationReason } from '@/pages/local/plain-text';

/**
 * OMN-21166 AC53: why a panel has no rows, in plain words with no HTTP status. A runtime that does not serve the data
 * (404 or 503) says so; another server failure says the runtime could not answer; any other reason is left to EvEmpty.
 */
export function plainUnservedReason(reason: string | null | undefined): string | null | undefined {
  const status = reason ? /^HTTP (\d{3})(?: .*)?$/.exec(reason.trim()) : null;
  if (!status) return reason;
  const code = Number(status[1]);
  if (code === 404 || code === 503) return 'This runtime does not provide this data yet';
  return code >= 500 ? 'The runtime could not answer' : reason;
}

/** OMN-24616 AC5: why a read gave no data -- the error's own text, so a failed read never sits on Loading. */
/**
 * OMN-24616 AC5: why a read failed -- a query that rejected, or a read that resolved with the runtime's refusal, an
 * HTTP error or a malformed body (failureReason) -- or null when the runtime served rows. A failed read never shows an
 * empty-success note (review 517 findings 1-4).
 */
export function failedReadReason(data: { failureReason: string | null } | undefined, error: unknown): string | null {
  if (data === undefined) return error ? readFailureReason(error) : null;
  if (data.failureReason === null || data.failureReason === undefined) return null;
  return plainReason(data.failureReason);
}

export function readFailureReason(error: unknown): string {
  return plainReason(error instanceof Error ? error.message : null);
}

/**
 * OMN-27474 spec r5 AC13: the reason a customer reads -- one plain sentence -- with the technical text after it only
 * while developer tools are on (read when the page renders). A tenant-not-configured refusal keeps its code, so
 * EvEmpty draws its own typed state.
 */
function plainReason(raw: string | null): string {
  if (isTenantNotConfiguredReason(raw)) return raw!;
  return withDeveloperDetail(customerReason(raw), raw, useFrameStore.getState().showDeveloperTools);
}

// ── golden chain (stage labels justified by the trace row) ───────────────────

interface ChainStep {
  step: number;
  label: string;
  detail: string;
  evidence: 'observed' | 'inferred';
  kind: '' | 'ok' | 'fail';
}

// OMN-21166 AC51: each step names what happened in plain words; the event and exposure names stay in code.
function buildChain(row: CorrelationTraceRow): ChainStep[] {
  const ok = row.quality_gate_passed;
  return [
    { step: 1, label: 'Request received', detail: `Run ${shortId(row.correlation_id)}`, evidence: 'inferred', kind: '' },
    { step: 2, label: 'Model routed', detail: `${row.model_name}${row.routing_rule ? ` (rule: ${row.routing_rule})` : ''}`, evidence: 'observed', kind: '' },
    { step: 3, label: 'Answer returned', detail: row.response_text ? 'Answer recorded' : 'No answer recorded', evidence: row.response_text ? 'observed' : 'inferred', kind: '' },
    { step: 4, label: 'Quality gate', detail: ok ? 'Passed' : escalationReason(row.quality_gate_detail ?? 'Failed').text, evidence: 'observed', kind: ok ? 'ok' : 'fail' },
    { step: 5, label: 'Run recorded', detail: fmtLatency(modelCallTimeOf(row) as number | null | undefined), evidence: 'observed', kind: ok ? 'ok' : 'fail' },
  ];
}

function Chain({ steps }: { steps: ChainStep[] }) {
  return (
    <div className="chain">
      {steps.map((c) => (
        <div className="chain-item" key={c.step}>
          <div className={`chain-node ${c.kind}`}>{c.step}</div>
          <div className="chain-body">
            <div className="cl">
              {c.label} <Badge kind="muted">{c.evidence}</Badge>
            </div>
            <div className="cd">{c.detail}</div>
          </div>
        </div>
      ))}
    </div>
  );
}

// ── selected run (latest decision → correlation trace) ───────────────────────

/**
 * The selected run's cost. A measured zero is the run table's muted "$0.00", the served text its title (OMN-22168;
 * OMN-24616 AC6). OMN-27474 AC22: a run whose decision row says its spend is unknown reads Not measured, as the Runs
 * table does, even when the trace serves cost_usd 0.
 */
export function selectedRunCost(cost: unknown, decision?: { savings_measurement?: unknown } | null): ReactNode {
  if (decision?.savings_measurement === 'unknown_spend') return COST_NOT_MEASURED;
  const text = recordedMoney(cost);
  return text === formatUsd(0) ? <span className="local-cost-free" title={text}>{text}</span> : text;
}

function SelectedRun({ correlationId, decision, decisionsFailure, unidentified = false }: {
  correlationId: string | null; decision?: DelegationDecisionRow; decisionsFailure?: string | null; unidentified?: boolean;
}) {
  const { data, isLoading, error } = useCorrelationTrace(correlationId);
  if (!correlationId) {
    return (
      <Panel title="SELECTED RUN">
        {decisionsFailure
          ? <EvEmpty title="Run data is unavailable." reason={decisionsFailure} />
          : unidentified
            ? <EvEmpty title="No delegation selected" note="The served decisions carry no run id, so none can be opened." />
            : <EvEmpty title="No delegation selected" note="Awaiting a delegation decision on the bus." />}
      </Panel>
    );
  }
  const failure = failedReadReason(data, error);
  if (!data || failure !== null) {
    return (
      <Panel title="SELECTED RUN" sub={shortId(correlationId)}>
        {isLoading && !data
          ? <EvEmpty title="Loading data…" />
          : <EvEmpty title="Run steps is unavailable." reason={failure ?? readFailureReason(error)} />}
      </Panel>
    );
  }
  const row = data.rows[0];
  if (!row) {
    return (
      <Panel title="SELECTED RUN" sub={shortId(correlationId)}>
        <EvEmpty title="No trace rows for this correlation" note="Nothing was recorded for this run yet." />
      </Panel>
    );
  }
  return (
    <Panel
      title="SELECTED RUN"
      right={<StateBadge passed={row.quality_gate_passed} />}
    >
      <KV cards
        items={[
          { k: 'Correlation', v: row.correlation_id, accent: true },
          { k: 'Task type', v: taskLabel(row.task_type) },
          { k: 'Model', v: row.model_name },
          { k: 'Model call time', v: fmtLatency(modelCallTimeOf(row) as number | null | undefined) },
          { k: 'Tokens in', v: <TokenCount value={row.tokens_input} direction="in" /> },
          { k: 'Tokens out', v: <TokenCount value={row.tokens_output} direction="out" /> },
          // A measured zero is the run table's muted "$0.00", the served text its title (OMN-22168; OMN-24616 AC6).
          { k: 'Cost', v: selectedRunCost(row.cost_usd, decision) },
          // OMN-21166 AC37: the run's one modelled saving, the figure Runs shows (delegation.decisions.v1), not the
          // event's legacy cost_savings_usd, which is 0 for a run the savings writer never priced.
          { k: 'Savings (modelled)', v: decisionModelledSaving(decision) },
          { k: 'Routing rule', v: row.routing_rule ?? '—' },
          { k: 'Quality detail', v: row.quality_gate_detail ? escalationReason(row.quality_gate_detail).text : (row.quality_gate_passed ? 'Passed' : '—') },
        ]}
      />
      <div className="divider" />
      <div className="section-label">Run path</div>
      <Chain steps={buildChain(row)} />
    </Panel>
  );
}

// ── model routing (aggregate — no correlation_id) ────────────────────────────

function ModelRouting() {
  const modelColor = useModelColor();
  const { data, isLoading, error } = useDelegationModelRouting();
  const failure = failedReadReason(data, error);
  if (!data || failure !== null) {
    return <Panel title="MODEL ROUTING">{isLoading && !data
      ? <EvEmpty title="Loading data…" />
      : <EvEmpty title="Routing data is unavailable." reason={failure ?? readFailureReason(error)} />}</Panel>;
  }
  const agg = data.rows[0];
  if (!agg || agg.rows.length === 0) {
    return (
      <Panel title="MODEL ROUTING">
        <EvEmpty title="No routing aggregate" note="No routing data yet." />
      </Panel>
    );
  }
  // Aggregate by model_name across task types.
  const byModel = new Map<string, number>();
  for (const r of agg.rows) byModel.set(r.model_name, (byModel.get(r.model_name) ?? 0) + r.count);
  // Live review 2026-10-26 ("all bar graph follow this style"): the hatched ranked bars of the local pages, every
  // served model (none cut to a top few), its count and share on hover.
  return (
    <Panel title="MODEL ROUTING" sub={`${formatDashboardCount(agg.total_delegations)} delegations by selected model (aggregate)`}>
      <RankedBars label="Delegations by model" unit="Delegations · measured" table={{ nameHeader: 'Model', countHeader: 'Delegations' }} order="desc" layout="vertical"
        items={[...byModel.entries()].map(([model, count]) => ({
          key: model, name: model, model, value: count, count, share: agg.total_delegations > 0 ? count / agg.total_delegations : null,
          basis: 'measured' as const, color: modelColor(model),
          display: `${formatDashboardCount(count)} · ${sharePercent(count / agg.total_delegations)}`,
        }))} />
      <TierLegend label="Delegations by model tier colours" models={[...byModel.keys()]} />
    </Panel>
  );
}

// ── quality gate ─────────────────────────────────────────────────────────────

function QualityGate() {
  const { data, isLoading, error } = useDelegationQualityGate();
  const failure = failedReadReason(data, error);
  if (!data || failure !== null) {
    return <Panel title="QUALITY GATE">{isLoading && !data
      ? <EvEmpty title="Loading data…" />
      : <EvEmpty title="Quality data is unavailable." reason={failure ?? readFailureReason(error)} />}</Panel>;
  }
  const q = data.rows[0];
  if (!q) {
    return (
      <Panel title="QUALITY GATE">
        <EvEmpty title="No quality-gate rows" note="The runtime served no quality-gate row." />
      </Panel>
    );
  }
  const passed = servedNumber(q.total_passed);
  const failed = servedNumber(q.total_failed);
  const total = passed !== null && failed !== null ? passed + failed : null;
  const categories = Array.isArray(q.failure_categories)
    ? [...q.failure_categories].sort((a, b) => (servedNumber(b.count) ?? 0) - (servedNumber(a.count) ?? 0)) : null;
  const largestCategory = categories?.reduce((max, category) => Math.max(max, servedNumber(category.count) ?? 0), 0) ?? 0;
  return (
    <Panel title="QUALITY GATE" sub="All quality checks served · deterministic checks">
      <div className="ev-qg-stats">
        <span className="stat-inline"><span className="big c-amber delegation-evidence-page-s2424da">{servedNumber(q.overall_pass_rate) === null ? NOT_MEASURED : passRate(q.overall_pass_rate)}</span><span className="note">pass rate</span></span>
        <span className="stat-inline" data-field-tone="pass"><span className="big c-green delegation-evidence-page-s2424da">{passed === null ? NOT_MEASURED : formatDashboardCount(passed)}</span><span className="note">pass</span></span>
        <span className="stat-inline" data-field-tone="fail"><span className="big c-red delegation-evidence-page-s5c8ea5">{failed === null ? NOT_MEASURED : formatDashboardCount(failed)}</span><span className="note">fail</span></span>
        <span className="stat-inline"><span className="big">{servedNumber(q.escalation_rate) === null ? NOT_MEASURED : passRate(q.escalation_rate)}</span><span className="note">escalation rate</span></span>
      </div>
      <div className="bar-track ev-qg-bar">
        <div className="bar-fill m-green" data-field-tone="pass" data-semantic-concept="field:pass" data-semantic-label="Passed checks" style={{ background: 'var(--ds-field-pass)', width: total && passed !== null ? `${(passed / total) * 100}%` : '0%' }} />
        <div className="bar-fill m-red" data-field-tone="fail" data-semantic-concept="field:fail" data-semantic-label="Failed checks" style={{ background: 'var(--ds-field-fail)', width: total && failed !== null ? `${(failed / total) * 100}%` : '0%' }} />
      </div>
      {/* OMN-21166 Maple grid: the headline in view; the checks by type, cost to comply and escalation reasons below it.
          OMN-23330 AC11: the panel has its own full row, so at a wide window the checks and the categories sit side by side. */}
      <div className="local-more ev-more local-more--open ev-qg-detail" data-section="More quality detail">
      <AcceptanceChecks q={q} />
      <div className="divider" />
      <div className="ev-qg-categories">
      <div className="section-label">Failure categories</div>
      {categories === null ? <p className="note">{NOT_MEASURED}</p> : categories.length === 0 ? <p className="note">0 failure categories</p> : (
        // OMN-22168 (Lakshman 2026-11-05, "full platform uniform"): every served category stays ranked, the top five in view
        // and the rest one click away (the panel had run 14,197px down the page), each name in the page's sans text, two
        // lines at most, its whole text on hover.
        <>{[categories.slice(0, CATEGORY_PREVIEW), categories.slice(CATEGORY_PREVIEW)].map((part, partIndex) => {
          if (part.length === 0) return null;
          const list = <ol className="ev-quality-categories" aria-label={partIndex === 0 ? 'Failure categories ranked' : 'More failure categories'}>
            {part.map((category, index) => {
              const reason = escalationReason(category.category);
              const count = servedNumber(category.count);
              return <li data-quality-category key={`${String(category.category)}-${index}`}>
                <span className="ev-quality-name" title={reason.title}>{reason.text}</span>
                <span className="ev-quality-track"><span style={{ width: count !== null && largestCategory > 0 ? `${count / largestCategory * 100}%` : '0%' }} /></span>
                <span className="mono">{count === null ? NOT_MEASURED : formatDashboardCount(count)}</span>
              </li>;
            })}
          </ol>;
          return partIndex === 0 ? <div key="top">{list}</div> : <details key="rest" className="ev-more-rows"><summary>{`Show all ${formatDashboardCount(categories.length)} categories`}</summary>{list}</details>;
        })}</>
      )}
      </div>
      </div>
    </Panel>
  );
}

/** A served check name in words ("score vs required bar"); the served key stays in the data attribute. */
// A check type is a label, so a missing one reads Not recorded (OMN-24616 AC6 ruling, Lakshman 2026-11-17).
const checkName = (value: unknown) => (isUnavailableField(value) ? NOT_RECORDED : String(value).replace(/_+/g, ' '));
const servedNumber = (value: unknown): number | null =>
  isUnavailableField(value) || !Number.isFinite(Number(value)) ? null : Number(value);
const wholeTokens = (value: unknown) => {
  const n = servedNumber(value);
  return n === null ? NOT_MEASURED : <TokenCount value={Math.round(n)} missing={NOT_MEASURED} />;
};
const attempts = (value: unknown) => {
  const n = servedNumber(value);
  return n === null ? NOT_MEASURED : fmtFixed(n, 1);
};

/**
 * OMN-21166 AC66: what the quality gate checked and what it cost to pass, from the same served quality-gate row: each
 * check type with its own pass and fail counts, and the tokens and attempts a run took to comply, overall and by
 * model. Nothing is computed here; a field the runtime does not serve reads Not recorded and a list it does not serve
 * is left out.
 */
function AcceptanceChecks({ q }: { q: QualityGateRow }) {
  const modelIdentityStyle = useModelIdentityStyle();
  const checks = Array.isArray(q.by_check_type) ? q.by_check_type : [];
  const byModel = Array.isArray(q.tokens_to_compliance_by_model) ? q.tokens_to_compliance_by_model : [];
  return (
    <section className="ev-acceptance" aria-label="Acceptance checks">
      <div className="divider" />
      <div className="section-label">Acceptance checks</div>
      {q.by_check_type == null ? <p className="note">Checks by type: {NOT_MEASURED}</p> : checks.length === 0 ? <p className="note">0 check types</p> : (
        <ul className="ev-acceptance-checks" aria-label="Checks by type">
          {checks.map((check, index) => (
            <li key={`${String(check.check_type)}-${index}`} data-check-type={String(check.check_type ?? '')}>
              <span>{checkName(check.check_type)}</span>
              <span data-field-tone="pass">{servedNumber(check.passed) === null ? NOT_MEASURED : formatDashboardCount(check.passed)} passed</span>
              <span data-field-tone="fail">{servedNumber(check.failed) === null ? NOT_MEASURED : formatDashboardCount(check.failed)} failed</span>
              <span>{servedNumber(check.pass_rate) === null ? NOT_MEASURED : passRate(check.pass_rate)}</span>
            </li>
          ))}
        </ul>
      )}
      <KV items={[
        { k: 'Median tokens to comply', v: wholeTokens(q.median_tokens_to_compliance) },
        { k: 'Average tokens to comply', v: wholeTokens(q.avg_tokens_to_compliance) },
        { k: 'Average attempts', v: attempts(q.avg_compliance_attempts) },
      ]} />
      {q.tokens_to_compliance_by_model == null ? <p className="note">Tokens to comply by model: {NOT_MEASURED}</p> : byModel.length === 0 ? <p className="note">0 models</p> : (
        // The top models in view, the rest one click away, as the cause lists (OMN-22168: thirteen rows ran down the panel).
        <>{[byModel.slice(0, MODEL_PREVIEW), byModel.slice(MODEL_PREVIEW)].map((part, partIndex) => part.length === 0 ? null : (() => { const list = (
        <ul className="ev-acceptance-models" aria-label={partIndex === 0 ? 'Tokens to comply by model' : 'More tokens to comply by model'}>
          {part.map((model, index) => (
            <li key={`${String(model.model_name)}-${index}`}>
              <span className="mono local-model-identity" data-semantic-concept={isUnavailableField(model.model_name) ? undefined : `model:${String(model.model_name)}`} style={modelIdentityStyle(String(model.model_name ?? ''))}>{isUnavailableField(model.model_name) ? 'Unknown model' : String(model.model_name)}</span>
              <span>{wholeTokens(model.avg_tokens)} tokens</span>
              <span>{attempts(model.avg_attempts)} attempts</span>
              <span>{servedNumber(model.sample_count) === null ? NOT_MEASURED : `${formatDashboardCount(model.sample_count)} ${servedNumber(model.sample_count) === 1 ? 'run' : 'runs'}`}</span>
            </li>
          ))}
        </ul>);
        return partIndex === 0 ? <div key="top">{list}</div> : <details key="rest" className="ev-more-rows"><summary>{`Show all ${formatDashboardCount(byModel.length)} models`}</summary>{list}</details>; })())}</>
      )}
    </section>
  );
}

// The same served outcome precedence as Runs: an explicitly failed terminal is failed even when its gate did not run.
function isFailedDecision(row: DelegationDecisionRow): boolean {
  const fields = row as unknown as Record<string, unknown>;
  return fields.terminal_ok === false || fields.terminal_ok === 0
    || fields.quality_gate_passed === false || fields.quality_gate_passed === 0;
}

function triageName(value: unknown, kind: 'model' | 'task'): string {
  if (value === null || value === undefined || value === '' || (kind === 'model' && value === 'delegate-skill')) {
    return kind === 'model' ? 'unknown' : 'Not recorded';
  }
  return String(value);
}

/** How many ranked rows a list shows before the rest fold away (OMN-22168, Lakshman 2026-11-05). */
const CATEGORY_PREVIEW = 5;
const MODEL_PREVIEW = 5;
const TRIAGE_PREVIEW = 8;

export function TriageRows({ rows, denominator, kind }: {
  /** `id` is the served value the row stands for (unique); `name` is how it reads, which two rows can share once
   * shortened, so the key is the id. `title` is the full value, shown on hover. */
  rows: ReadonlyArray<{ id?: string; name: string; title?: string; count: number | null; href: string }>;
  denominator: number | null;
  kind: 'category' | 'check' | 'model' | 'task';
}) {
  if (rows.length === 0) return <p className="note">No failures in this population.</p>;
  // The top rows in view and the rest one click away (the category list ran 74 rows, 4,113px), each still ranked and linked.
  const draw = (part: typeof rows, label: string) => <ol className="ev-triage-rows" aria-label={label}>
    {part.map(row => {
      const share = row.count === null || denominator === null || denominator === 0 ? null : row.count / denominator;
      return <li data-triage-row key={`${kind}-${row.id ?? row.name}`}>
        <a href={row.href} title={row.title} aria-label={`View failed runs for ${row.name}`}>{row.name}</a>
        <span className="mono">{row.count === null ? NOT_MEASURED : formatDashboardCount(row.count)} · {share === null ? 'Share not measured' : sharePercent(share)}</span>
        {/* OMN-22168 (Lakshman 2026-11-04, "make it modern"): the share drawn as a bar; none where the share is not served. */}
        {share !== null && <span className="ev-triage-share" aria-hidden="true" data-identity-decoration="share-bar"
          style={{ '--share': `${Number(fmtFixed((share * 100), 3))}%` } as CSSProperties} />}
      </li>;
    })}
  </ol>;
  return <>
    {draw(rows.slice(0, TRIAGE_PREVIEW), `Failures by ${kind}`)}
    {rows.length > TRIAGE_PREVIEW && <details className="ev-more-rows"><summary>{`Show all ${formatDashboardCount(rows.length)} ${kind === 'category' ? 'categories' : kind === 'check' ? 'check types' : `${kind}s`}`}</summary>
      {draw(rows.slice(TRIAGE_PREVIEW), `More failures by ${kind}`)}</details>}
  </>;
}

/** AC205/AC205a: quality categories describe all-time checks; model and task groups describe only the served sample. */
export function FailureTriage({ decisions, available, complete = false }: { decisions: readonly DelegationDecisionRow[]; available: boolean; complete?: boolean }) {
  const qualityQ = useDelegationQualityGate();
  const quality = qualityQ.data?.rows[0];
  const failed = decisions.filter(isFailedDecision);
  const sampleLine = available
    // OMN-21970: a read that walked every page holds every served run, so the caption does not call them the latest.
    ? `${formatDashboardCount(failed.length)} failed of ${formatDashboardCount(decisions.length)} ${complete ? 'served runs' : 'latest served runs'}`
    : 'Latest served runs: Not measured';
  const grouped = (kind: 'model' | 'task') => {
    const groups = new Map<string, number>();
    for (const row of failed) {
      const name = triageName(kind === 'model' ? row.model_name : row.task_type, kind);
      groups.set(name, (groups.get(name) ?? 0) + 1);
    }
    return [...groups.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name, count]) => ({
      name: kind === 'task' && name !== 'Not recorded' ? taskLabel(name) : name,
      count,
      href: `/runs?status=failed&${kind}=${encodeURIComponent(name)}`,
    }));
  };
  // Found 2026-11-02: different served categories can shorten to the same sentence, so each row is keyed by its served
  // category and carries the full (masked) text on hover.
  const categories = Array.isArray(quality?.failure_categories) ? quality.failure_categories.map(item => {
    const reason = escalationReason(item.category);
    return {
      id: String(item.category),
      name: reason.text.charAt(0).toUpperCase() + reason.text.slice(1),
      title: reason.title,
      count: servedNumber(item.count), href: '/runs?status=failed',
    };
  }).sort((a, b) => (b.count ?? -1) - (a.count ?? -1) || a.name.localeCompare(b.name)) : null;
  const checks = Array.isArray(quality?.by_check_type) ? quality.by_check_type.map(item => ({
    name: checkName(item.check_type), count: servedNumber(item.failed), total: servedNumber(item.total),
  })).sort((a, b) => (b.count ?? -1) - (a.count ?? -1) || a.name.localeCompare(b.name)) : null;
  const failedChecks = servedNumber(quality?.total_failed);
  return <Panel title="FAILURE TRIAGE" sub="Where quality failed">
    <DashboardTabs label="Failure triage" param="triage" tabs={[
      { id: 'category', label: 'By category', tone: 'var(--ds-field-failures)', icon: <TriangleAlert size={18} />,
        hint: failedReadReason(qualityQ.data, qualityQ.error) !== null ? 'Quality data is unavailable.'
          : failedChecks === null ? 'Failed checks not measured' : `${formatDashboardCount(failedChecks)} failed ${failedChecks === 1 ? 'check' : 'checks'}`,
        panel: () => <div className="ev-triage-panel">
        {qualityQ.isLoading ? <EvEmpty title="Loading data…" /> : !quality
          ? (failedReadReason(qualityQ.data, qualityQ.error) !== null
            ? <EvEmpty title="Quality data is unavailable." reason={failedReadReason(qualityQ.data, qualityQ.error)} />
            : <EvEmpty title="No quality-gate rows" note="The runtime served no quality-gate row." />)
          : <>
            <p className="note">All-time quality checks · {failedChecks === null ? 'Failed checks not measured' : `${formatDashboardCount(failedChecks)} failed ${failedChecks === 1 ? 'check' : 'checks'}`}</p>
            <p className="note">Served runs do not record their failure category; a category opens every failed run.</p>
            <div className="section-label">Failure categories</div>
            {categories === null ? <p className="note">Categories not measured</p> : <TriageRows rows={categories} denominator={failedChecks} kind="category" />}
            <div className="section-label">Checks by type</div>
            {checks === null ? <p className="note">Check types not measured</p> : checks.length === 0 ? <p className="note">No failed checks by type.</p> :
              <ol className="ev-triage-rows" aria-label="Failures by check type">{checks.map(item => <li data-triage-row key={item.name}>
                <span>{item.name}</span><span className="mono">{item.count === null ? NOT_MEASURED : formatDashboardCount(item.count)} · {item.count === null || item.total === null || item.total === 0
                  ? 'Share not measured' : sharePercent(item.count / item.total)} of this check type</span>
              </li>)}</ol>}
          </>}
      </div> },
      { id: 'model', label: 'By model', tone: 'var(--ds-field-model)', icon: <Bot size={18} />,
        hint: available ? `${formatDashboardCount(failed.length)} failed ${failed.length === 1 ? 'run' : 'runs'}` : 'Not measured',
        panel: () => <div className="ev-triage-panel">
        <p className="note">{sampleLine}</p>
        {available ? <TriageRows rows={grouped('model')} denominator={failed.length} kind="model" />
          : <EvEmpty title="Failed runs not measured" note="The latest decisions could not be read." />}
      </div> },
      { id: 'task', label: 'By task', tone: 'var(--ds-field-task)', icon: <ListChecks size={18} />,
        hint: available ? `${formatDashboardCount(failed.length)} failed ${failed.length === 1 ? 'run' : 'runs'}` : 'Not measured',
        panel: () => <div className="ev-triage-panel">
        <p className="note">{sampleLine}</p>
        {available ? <TriageRows rows={grouped('task')} denominator={failed.length} kind="task" />
          : <EvEmpty title="Failed runs not measured" note="The latest decisions could not be read." />}
      </div> },
    ]} />
  </Panel>;
}

// ── savings (aggregate) ──────────────────────────────────────────────────────

/**
 * OMN-21166 AC37/AC50: the money figures of the savings panel, from the same served row as Overview's Savings card
 * (cost.savings-overview.v1, or metering-summary.v1 when the old aggregate is not in the local store). Null when that
 * row cannot be read; the panel then names why instead of showing a figure.
 */
interface HeadlineMoney {
  cloud: unknown; local: unknown; saved: unknown;
  baselineModel: unknown; pricing: unknown; measuredRuns: unknown;
  unknownTokens?: unknown; unknownSpend?: unknown; mixedPricing?: boolean;
  /** The runs the total leaves out, as Overview's basis line names them; null when the source serves no such count. */
  basis: string | null;
}

function SavingsPanel({ money, unavailable, headlineFailure = null }: {
  money: HeadlineMoney | null; unavailable: string; headlineFailure?: string | null;
}) {
  // OMN-27474 AC55: a hosted run is not served by this machine, so its cost is not called local there.
  const hosted = useHostedDashboard();
  const { data, isLoading, error } = useDelegationSavings();
  const savingsFailure = data === undefined ? null : failedReadReason(data, null);
  // OMN-24616 AC5: the panel's figures come from the metering headline. When that read failed the panel still draws
  // its figures as Not measured (AC38: never $0) and says why; the savings topic lends only a fallback baseline name.
  if (!data) {
    return <Panel title="SAVINGS vs CLOUD BASELINE">{isLoading
      ? <EvEmpty title="Loading data…" />
      : <EvEmpty title="Cost data is unavailable." reason={readFailureReason(error)} />}</Panel>;
  }
  // delegation.savings.v1 supplies the baseline model and pricing version only when the headline row serves neither.
  const s = data.rows[0];
  const finite = (value: unknown) => !isUnavailableField(value) && Number.isFinite(Number(value));
  const cloud = money?.cloud;
  // Live review 2026-10-26: the three money figures are hatched ranked bars, each in its concept's colour; which are
  // modelled and which measured is said in the unit line and in each bar's name.
  const moneyBar = (key: string, name: string, value: unknown, basis: 'measured' | 'estimated', color: string) => ({
    key, name, basis, color, value: finite(value) ? Number(value) : null, display: finite(value) ? formatUsd(value) : 'Not measured',
  });
  const baselineModel = !isUnavailableField(money?.baselineModel) ? money?.baselineModel : s?.baseline_model;
  const pricing = money?.mixedPricing ? 'mixed basis'
    : pricingLabel(!isUnavailableField(money?.pricing) ? money?.pricing : s?.pricing_manifest_version);
  return (
    <Panel
      title="SAVINGS vs CLOUD BASELINE"
      sub={baselineModel ? `Modelled vs ${String(baselineModel)}`
        : headlineFailure !== null ? undefined
        : savingsFailure !== null ? `Baseline model: ${savingsFailure}` : 'Baseline model not recorded'}
      right={pricing ? <span className="src-tag">{pricing}</span> : undefined}
    >
      {headlineFailure !== null && <p className="note" role="status">Cost data is unavailable. {headlineFailure}</p>}
      <span className="stat-inline ev-savings-hero" data-field-tone="savings">
        <span className="big c-amber" style={{ color: money && finite(money.saved) ? 'var(--ds-field-savings)' : 'var(--ds-field-unavailable)' }}>{money ? servedUsd(money.saved) : unavailable}</span>
        <span className="note">cumulative savings (modelled) over {money ? servedCount(money.measuredRuns) : 'Not measured'} measured runs</span>
      </span>
      {/* The money source names the runs it leaves out where it serves them; the savings population cannot fill it. */}
      {headlineFailure === null && <p className="note">{money?.basis ?? 'Unpriced runs not measured'}</p>}
      <RankedBars label="Cost against the cloud baseline" unit={`USD · baseline and saving modelled, ${hosted ? 'run' : 'local'} cost measured`} table={{ nameHeader: 'Measure', valueHeader: 'Amount (USD)', valueFrom: 'display' }} order="desc" layout="vertical"
        items={[
          moneyBar('baseline', 'Cloud baseline cost', cloud, 'estimated', 'var(--ds-field-baseline)'),
          moneyBar('cost', hosted ? 'Delegated cost' : 'Local / delegated cost', money?.local, 'measured', 'var(--ds-field-cost)'),
          moneyBar('savings', 'Saved', money?.saved, 'estimated', 'var(--ds-field-savings)'),
        ]} />
    </Panel>
  );
}

// ── token usage (by model) ───────────────────────────────────────────────────

function TokenUsage() {
  const modelColor = useModelColor();
  const { data, isLoading, error } = useDelegationTokenUsage();
  const failure = failedReadReason(data, error);
  if (data && failure !== null && /^(topic not served|HTTP 40[34]|HTTP 503)/.test(data.failureReason ?? '')) {
    // OMN-21166 part 13: a runtime that does not serve token usage gets one line, not an empty card; it names why.
    return <p className="ev-unserved-line" role="status">Token usage by model: {failure}</p>;
  }
  if (!data || failure !== null) {
    return <Panel title="TOKEN USAGE">{isLoading && !data
      ? <EvEmpty title="Loading data…" />
      : <EvEmpty title="Usage data is unavailable." reason={failure ?? readFailureReason(error)} />}</Panel>;
  }
  const t = data.rows[0];
  if (!t) {
    // OMN-21166 part 13: when nothing is served the panel is one line, not an empty card (Usage owns token figures).
    return (
      <p className="ev-unserved-line" role="status">
        Token usage by model: Not measured
      </p>
    );
  }
  const models = t.by_model.filter((m) => m.total_tokens > 0 || m.token_provenance === 'measured');
  return (
    <Panel title="TOKEN USAGE" sub={`${formatDashboardCount(t.total_tokens)} total · ${formatUsd(t.total_estimated_cost_usd)}`}>
      <div className="ev-token-summary">
        <div data-field-tone="tokens-in"><div className="note">Prompt</div><div className="mono ev-token-num"><TokenCount value={t.total_prompt_tokens} direction="in" /></div></div>
        <div data-field-tone="tokens-out"><div className="note">Completion</div><div className="mono ev-token-num"><TokenCount value={t.total_completion_tokens} direction="out" /></div></div>
        <div data-field-tone="cost"><div className="note">Est. cost</div><div className="mono ev-token-num c-amber">{formatUsd(t.total_estimated_cost_usd)}</div></div>
      </div>
      {/* Part 16 AC97 (review fix): the hatched ranked bars of every other chart, whole model names, and whether each
          count is measured or estimated said in the bar's name. */}
      <RankedBars label="Tokens per model" unit="Tokens · each bar says whether its count is measured or estimated" order="desc" layout="vertical"
        table={{ nameHeader: 'Model', valueHeader: 'Tokens' }}
        items={models.map(m => ({
          key: m.model_id, name: m.model_name, model: m.model_id, value: m.total_tokens, color: modelColor(m.model_id),
          basis: m.token_provenance === 'measured' ? 'measured' as const : 'estimated' as const,
          display: `${formatDashboardCount(m.total_tokens)} tokens`,
        }))} />
      <TierLegend label="Token usage tier colours" models={models.map(m => m.model_id)} />
    </Panel>
  );
}

// ── recent delegations table (decisions → expand → correlation trace) ────────

function DecisionDetail({ row }: { row: DelegationDecisionRow }) {
  const { data, isLoading, error } = useCorrelationTrace(row.correlation_id);
  const trace = data?.rows[0];
  return (
    <>
      <KV cards
        items={[
          { k: 'Correlation', v: row.correlation_id, accent: true },
          { k: 'Task type', v: taskLabel(row.task_type) },
          { k: 'Model', v: row.model_name },
          { k: 'Quality detail', v: row.quality_gate_detail ? escalationReason(row.quality_gate_detail).text : '—' },
          { k: 'Tokens in / out', v: <><span data-field-tone="tokens-in" data-field-unavailable={row.tokens_input == null}><TokenCount value={row.tokens_input} direction="in" /></span>{' / '}<span data-field-tone="tokens-out" data-field-unavailable={row.tokens_output == null}><TokenCount value={row.tokens_output} direction="out" /></span></> },
          { k: 'Model call time', v: fmtLatency(modelCallTimeOf(row) as number | null | undefined) },
          { k: 'Created', v: readableTime(row.created_at) ?? row.created_at },
        ]}
      />
      {!row.correlation_id ? (
        <div className="note">This run has no recorded id, so its trace cannot be read.</div>
      ) : isLoading ? (
        <div className="note">Loading data…</div>
      ) : !data || data.failureReason !== null ? (
        /* OMN-24616 AC5: a failed read, rejected or refused, is not "not recorded" (review 517 finding 1). */
        <div className="note">Run steps is unavailable. {failedReadReason(data, error) ?? readFailureReason(error)}</div>
      ) : trace && (trace.prompt_text || trace.response_text) ? (
        <div className="grid cols-2">
          {trace.prompt_text ? <CodeBlock title="Prompt" lang="text" code={trace.prompt_text} /> : <div className="note">Prompt not recorded</div>}
          {trace.response_text ? <CodeBlock title="Answer" lang="text" code={trace.response_text} /> : <div className="note">Answer not recorded</div>}
        </div>
      ) : (
        <div className="note">Prompt and answer not recorded for this run</div>
      )}
      {trace ? (
        <div>
          <div className="section-label">Run path</div>
          <Chain steps={buildChain(trace)} />
        </div>
      ) : null}
    </>
  );
}

function RecentDelegations({ decisions, available }: { decisions: DelegationDecisionRow[]; available: boolean }) {
  const modelIdentityStyle = useModelIdentityStyle();
  // OMN-23330 (2026-11-11, "one design system"): a row opens the run in the kit's centred dialog, as on Runs.
  const [opened, setOpened] = useState<DelegationDecisionRow | null>(null);
  const cols: DataColumn<DelegationDecisionRow>[] = [
    { key: 'correlation_id', label: 'Correlation', concept: 'identity', width: '150px', tip: 'The run\'s correlation id. Open the row for the run\'s detail.', render: (r) => <span className="mono c-blue">{shortId(r.correlation_id)}</span> },
    { key: 'task_type', label: 'Task', grow: true, concept: 'task', tip: 'The kind of work the run did.', render: (r) => taskLabel(r.task_type) },
    { key: 'model_name', label: 'Model', width: 'minmax(max-content,2.4fr)', concept: 'model', tip: 'The model that answered.', render: (r) => <span className="mono local-model-identity" data-semantic-concept={`model:${r.model_name}`} style={modelIdentityStyle(r.model_name)}>{/* The whole name (Lakshman 2026-11-05, "fix this": it was cut to 20 characters), on one line (OMN-23330 AC11): the
      column is as wide as its longest name, so nothing breaks at the joins. */}{r.model_name}</span> },
    { key: 'state', label: 'State', width: '120px', concept: 'run-outcome', tip: 'Whether the run passed or failed its quality gate.', render: (r) => <StateBadge passed={r.quality_gate_passed} /> },
    { key: 'tokens', label: 'Tokens', num: true, width: '112px', concept: 'tokens', tip: 'Tokens the run took to reach a compliant answer.', render: (r) => formatDashboardCount(r.tokens_to_compliance) },
    { key: 'latency_ms', label: 'Model call time', num: true, width: '120px', concept: 'duration', tip: 'How long the model call took (latency_ms, or delegation_latency_ms for a cloud run). A run\'s whole duration is on Runs.', render: (r) => fmtLatency(modelCallTimeOf(r) as number | null | undefined) },
    // OMN-21166 AC60: the time reads as on the other pages; the served value is the title.
    { key: 'created_at', label: 'Created', num: true, width: '200px', concept: 'age', tip: 'When the run was recorded, in UTC. Hover a time for the exact value.', render: (r) => <span className="dim" title={r.created_at}>{readableTime(r.created_at) ?? r.created_at}</span> },
  ];
  return (
    <Panel
      title="RECENT DELEGATIONS"
      pad={false}
      right={<span className="note">showing {formatDashboardCount(decisions.length)}</span>}
    >
      {/* The exports sit in the table's own panel, as Runs' do in its toolbar (OMN-23330, 2026-11-11). */}
      <DecisionSampleExport decisions={decisions} available={available} />
      <DataTable
        columns={cols}
        rows={decisions}
        pageSize={25}
        rowKey={(r) => r.correlation_id || `run with no recorded id, created ${r.created_at ?? 'at an unrecorded time'}`}
        onOpen={setOpened}
      />
      <Dialog open={opened !== null} title="Selected run" onClose={() => setOpened(null)}
        subtitle={opened && <code>{opened.correlation_id}</code>}>
        {/* The dialog is portalled outside main.ev-root; this wrapper gives the run's Prompt/Answer, notes and run path the same
            Evidence rules as the inline Selected run panel. */}
        <div className="ev-root ev-dialog-content">{opened && <DecisionDetail row={opened} />}</div>
      </Dialog>
      <TierLegend label="Recent delegations tier colours" models={decisions.map(r => r.model_name)} />
    </Panel>
  );
}

/**
 * OMN-21304 AC4: delegation.summary.v1 counts fixture delegations into its totals and says how many. When it serves
 * more than zero, every figure read from that row says so beside it; a figure is never shown as if all of it were live.
 */
function fixtureNoticeOf(summary: DelegationSummaryRow): string | null {
  const delegations = fixtureAmount(summary.fixtureDelegations);
  const savings = fixtureAmount(summary.fixtureSavingsUsd);
  if (delegations !== null && delegations > 0) {
    return `Includes ${formatDashboardCount(delegations)} fixture delegation${delegations === 1 ? '' : 's'}`;
  }
  if (savings !== null && savings > 0) return `Includes ${formatUsd(summary.fixtureSavingsUsd)} of fixture savings`;
  return null;
}

/** A served amount as a number: a finite number or decimal text; true, {} or '' is not an amount. */
function fixtureAmount(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && /^\s*\d+(?:\.\d+)?\s*$/.test(value)) return Number(value);
  return null;
}

function withFixtureNotice(text: string, notice: string | null): string {
  return notice ? `${text} · ${notice}` : text;
}

// ── headline (one source with Overview) ──────────────────────────────────────

interface EvidenceHeadline {
  runs: ReactNode; runsSub: string | null; savings: ReactNode; tokens: ReactNode;
  money: HeadlineMoney | null; unavailable: string;
}

function unavailableHeadline(unavailable: string): EvidenceHeadline {
  return { runs: unavailable, runsSub: null, savings: unavailable, tokens: unavailable, money: null, unavailable };
}

/**
 * The metering-summary.v1 headline, as Overview's metering cards read it: the same all-time row (pickMeteringRow),
 * the same Agent calls figure and run classes, the same token total and the same money basis line.
 */
function meteringHeadline(rows: readonly unknown[] | undefined, loading: boolean): EvidenceHeadline {
  if (!rows) return unavailableHeadline(loading ? '—' : 'Not measured');
  const picked = pickMeteringRow(rows, 'all');
  if ('message' in picked) return unavailableHeadline(picked.message);
  const row = picked.row;
  const unresolved = row.baseline_state === 'unresolved';
  // The all-time row can carry one current manifest version even when its cumulative totals span earlier daily
  // versions. Daily rows of this same baseline are the served evidence for a mixed basis; never infer one from runs.
  const versions = new Set(rows.filter((candidate): candidate is Record<string, unknown> =>
    candidate !== null && typeof candidate === 'object' && !Array.isArray(candidate))
    .filter(candidate => candidate.window_kind === 'day' && candidate.baseline_model === row.baseline_model)
    .map(candidate => candidate.pricing_manifest_version)
    .filter(version => !isUnavailableField(version)).map(String));
  if (!isUnavailableField(row.pricing_manifest_version)) versions.add(String(row.pricing_manifest_version));
  const mixedPricing = versions.size > 1 || /^mixed(?:\s|$)/i.test(String(row.pricing_manifest_version ?? ''));
  const basis = meteringMoneyBasis(row);
  return {
    runs: servedCount(row.runs_measured),
    runsSub: captionText({ runs_total: row.runs_total, runs_unknown_tokens: row.runs_unknown_tokens, runs_unknown_spend: row.runs_unknown_spend }),
    savings: unresolved ? 'Baseline unresolved' : servedUsd(row.savings_usd),
    tokens: servedCount(meteringTokens(row).total),
    money: { cloud: unresolved ? null : row.counterfactual_usd, local: row.spend_usd, saved: unresolved ? null : row.savings_usd,
      baselineModel: row.baseline_model, pricing: row.pricing_manifest_version, measuredRuns: row.runs_measured,
      unknownTokens: row.runs_unknown_tokens, unknownSpend: row.runs_unknown_spend,
      mixedPricing,
      basis: captionText(mixedPricing
        ? { baseline_model: row.baseline_model, excluded_runs: basis.excluded_runs } : basis) },
    unavailable: 'Not measured',
  };
}

/** The claim and the money panel both receive the selected canonical metering row through EvidenceHeadline. */
function moneyBasis(money: HeadlineMoney | null): string {
  if (!money) return 'baseline Not measured · pricing Not measured';
  const baseline = isUnavailableField(money.baselineModel) ? 'baseline Not measured' : `vs ${String(money.baselineModel)}`;
  const pricing = money.mixedPricing ? 'mixed basis' : pricingLabel(money.pricing) ?? 'pricing Not measured';
  return `${baseline} · ${pricing}`;
}

/**
 * A served dollar figure exactly as served (amendment 30b, AC207a), now the bridge figure's hover title: thousands separated,
 * every served decimal kept, none added or rounded away. A number is written in its shortest exact form, so a parsed 4.743332 never prints float noise.
 */
function exactUsd(value: unknown): string {
  if (isUnavailableField(value)) return 'Not measured';
  const text = expandExponent(typeof value === 'number' ? (Number.isFinite(value) ? String(value) : '') : typeof value === 'string' ? value.trim() : '');
  const match = /^(-)?(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) return 'Not measured';
  const [, sign, whole, fraction] = match;
  return `${sign ?? ''}$${whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${fraction ? `.${fraction}` : ''}`;
}

/** The largest exponent written out; a served dollar figure beyond it is not a real amount (Codex MSG 9f72d7f9). */
const MAX_EXPONENT = 40;

/**
 * A decimal in exponent form (3e-7, as a small number prints) written out by moving the point, with no arithmetic. An
 * exponent past MAX_EXPONENT is left as it is, so the caller reads it as Not measured instead of building a huge string.
 */
function expandExponent(text: string): string {
  const match = /^(-)?(\d+)(?:\.(\d+))?e([+-]?\d+)$/i.exec(text);
  if (!match || Math.abs(Number(match[4])) > MAX_EXPONENT) return text;
  const [, sign = '', whole, fraction = '', power] = match;
  const digits = `${whole}${fraction}`;
  const point = whole!.length + Number(power);
  const body = point <= 0 ? `0.${'0'.repeat(-point)}${digits}` : point >= digits.length ? `${digits}${'0'.repeat(point - digits.length)}`
    : `${digits.slice(0, point)}.${digits.slice(point)}`;
  return `${sign}${body.replace(/^0+(?=\d)/, '')}`;
}

/**
 * One bridge figure as dashboard money, cut and never rounded up (Jonah 2026-11-06; Lakshman 2026-11-07 chose this over
 * amendment 30b's every-digit display), with the exact served amount as its title, so the equation still adds up on hover.
 */
function BridgeFigure({ value }: { value: unknown }) {
  const exact = exactUsd(withoutFloatNoise(value));
  if (exact === 'Not measured') return <strong>Not measured</strong>;
  return <strong title={`${exact} exactly, as served`}>{formatUsd(value)}</strong>;
}

/**
 * A served decimal with more significant digits than a double carries (live lab 2026-11-07: actual spend served as
 * 3.663405879999999993870909612, a float sum written out) is that double in its shortest form, 3.66340588. The digits
 * past a double's precision are the sum's binary noise, not money anyone spent, and the shortest forms still add up:
 * 1718.190534 - 3.66340588 = 1714.52712812. Any other value passes through unchanged.
 */
export function withoutFloatNoise(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const match = /^-?(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!match) return value;
  const significant = `${match[1]}${match[2] ?? ''}`.replace(/^0+/, '').length;
  const parsed = Number(value);
  return significant > 15 && Number.isFinite(parsed) ? String(parsed) : value;
}

/** AC207: the equation reads one all-time metering row, never the latest decision sample. */
function SavingsBridge({ rows, loading, failure = null }: { rows: readonly unknown[] | undefined; loading: boolean; failure?: string | null }) {
  const canonical = meteringHeadline(rows, loading);
  const money = canonical.money;
  return <Panel title="SAVINGS BRIDGE" sub="All-time metering">
    <section className="ev-savings-bridge" aria-label="Savings bridge">
      <p className="note">{failure !== null ? `Cost data is unavailable. ${failure}` : moneyBasis(money)}</p>
      <div className="ev-savings-equation">
        {/* Each figure in its field's colour, as Overview's headline figures (OMN-22168). */}
        <div data-field-tone="baseline"><span className="section-label">Baseline cost (modelled)</span>{money ? <BridgeFigure value={money.cloud} /> : canonical.unavailable}</div>
        <span className="ev-savings-operator" aria-label="minus">−</span>
        <div data-field-tone="cost"><span className="section-label">Actual spend</span>{money ? <BridgeFigure value={money.local} /> : canonical.unavailable}</div>
        <span className="ev-savings-operator" aria-label="equals">=</span>
        <div data-field-tone="savings"><span className="section-label">Saving (modelled)</span>{money ? <BridgeFigure value={money.saved} /> : canonical.unavailable}</div>
      </div>
      <p className="note">Figures are cut for display, never rounded up. Hover a figure for the exact amount served; the exact amounts add up.</p>
    </section>
  </Panel>;
}

const sampleOrder = (a: DelegationDecisionRow, b: DelegationDecisionRow) =>
  (Date.parse(b.created_at) || 0) - (Date.parse(a.created_at) || 0);

function downloadDecisionSample(rows: readonly DelegationDecisionRow[], format: 'csv' | 'json') {
  const keys = [...new Set(rows.flatMap(row => Object.keys(row as unknown as Record<string, unknown>)))];
  const body = format === 'json' ? JSON.stringify(rows, null, 2)
    : [keys.map(csvCell).join(','), ...rows.map(row => keys.map(key => csvCell((row as unknown as Record<string, unknown>)[key])).join(','))].join('\r\n');
  const url = URL.createObjectURL(new Blob([body], { type: format === 'json' ? 'application/json' : 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `delegation-decisions-latest-${rows.length}-sample.${format}`;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

function DecisionSampleExport({ decisions, available }: { decisions: readonly DelegationDecisionRow[]; available: boolean }) {
  const latest = [...decisions].sort(sampleOrder);
  // Lakshman 2026-11-04 ("so that if someone mistakenly clicks they will not download mistakenly"), as on Runs: an
  // export asks first, in the kit's confirmation dialog, and only its confirm button downloads (OMN-23330, 2026-11-11).
  const [pending, setPending] = useState<'csv' | 'json' | null>(null);
  return (
    <section className="ev-decision-export" aria-label="Decision sample export">
      <span>{available ? <>Latest {formatDashboardCount(latest.length)} served decisions · sample, not the runs behind headline totals</>
        : 'Decision sample: Not measured'}</span>
      <div className="ev-decision-export-actions">
        {/* The Runs table's exports: their glyphs and colours (OMN-22168, "make all pages uniform"). */}
        <button type="button" data-export="csv" disabled={!available || latest.length === 0} onClick={() => setPending('csv')}><FileSpreadsheet size={15} aria-hidden="true" />Export CSV</button>
        <button type="button" data-export="json" disabled={!available || latest.length === 0} onClick={() => setPending('json')}><FileJson size={15} aria-hidden="true" />Export JSON</button>
      </div>
      <ConfirmDialog open={pending !== null} tone={pending === 'json' ? 'purple' : 'green'}
        icon={pending === 'json' ? <FileJson size={16} /> : <FileSpreadsheet size={16} />}
        title={`Download ${formatDashboardCount(latest.length)} ${latest.length === 1 ? 'decision' : 'decisions'} as ${pending === 'json' ? 'JSON' : 'CSV'}?`}
        confirmLabel={`Download ${pending === 'json' ? 'JSON' : 'CSV'}`}
        onCancel={() => setPending(null)}
        onConfirm={() => { const format = pending; setPending(null); if (format) downloadDecisionSample(latest, format); }}>
        <p>The file holds the latest served decisions, a sample, not the runs behind the headline totals.</p>
      </ConfirmDialog>
    </section>
  );
}

// ── page ─────────────────────────────────────────────────────────────────────

/**
 * OMN-21166 AC79: the page's scope in one line: the window (all time, as the headline row is) and the same served
 * delegation count the Delegations figure shows. A count that is not a number stays in words.
 */
export function evidenceScopeLine(runs: ReactNode): ReactNode {
  if (typeof runs !== 'string') return <>All time · measured delegations: {runs}</>;
  if (!/^\d[\d,.]*[KMB]?$/.test(runs)) return `All time · measured delegations: ${runs}`;
  return `All time · ${runs} measured ${runs === '1' ? 'delegation' : 'delegations'}`;
}

export function DelegationEvidencePage() {
  const summaryQ = useDelegationSummary();
  const tokensQ = useDelegationTokenUsage();
  const savingsQ = useDelegationSavings();
  const decisionsQ = useDelegationDecisions();
  // OMN-19998: no read of this page walks the run history, so the truncated decisions sample offers the viewer the
  // Load more control: one press, one older page (useLoadMoreDelegationDecisions), below the runs table.
  const { canLoadMore, loading, loadMore } = useLoadMoreDelegationDecisions();

  const summary = summaryQ.data?.rows[0];
  const fixtureNotice = summary ? fixtureNoticeOf(summary) : null;
  const decisions = decisionsQ.data?.rows ?? [];
  const latestDecision = decisions.find(row => typeof row.correlation_id === 'string' && row.correlation_id !== '');
  const latestCid = latestDecision?.correlation_id ?? null;

  // OMN-21166 AC37/AC50, OMN-23330 AC1/AC2 (Lakshman 2026-11-10, "All on metering"): savings, tokens and runs come
  // from the one all-time metering-summary.v1 row Overview's and Usage's headline cards read, so the three pages show
  // one figure per concept.
  const meteringQ = useMeteringSummary(true);
  // OMN-24616 AC6: the top bar's Updated time, from when this page's newest read finished.
  // A refused or malformed read resolves as data too, so only a read that served rows moves the time (review 518
  // finding 5): the header never says rows were read when nothing was served.
  const finished = [summaryQ, tokensQ, savingsQ, decisionsQ, meteringQ]
    .filter(query => query.data !== undefined && query.data.failureReason === null && !query.data.pollFailureReason)
    .map(query => query.dataUpdatedAt)
    .filter((at): at is number => typeof at === 'number' && at > 0);
  const servedRead = finished.length > 0 ? new Date(Math.max(...finished)).toISOString() : null;
  useEffect(() => {
    publishLocalPageRead('delegation-evidence', servedRead);
    return () => publishLocalPageRead(null, null);
  }, [servedRead]);
  const headline = meteringHeadline(meteringQ.data?.failureReason ? undefined : meteringQ.data?.rows, meteringQ.isLoading);
  // OMN-24616 AC5: a headline figure that is missing because its read failed says why (review 517 finding 5).
  const meteringFailure = meteringQ.isLoading ? null : failedReadReason(meteringQ.data, meteringQ.error);
  const summaryFailure = summaryQ.isLoading ? null : failedReadReason(summaryQ.data, summaryQ.error);
  const decisionsFailure = decisionsQ.isLoading ? null : failedReadReason(decisionsQ.data, decisionsQ.error);
  const failedLine = (data: string, reason: string | null) => (reason === null ? null : `${data} data is unavailable. ${reason}`);

  // Include the savings source in freshness alongside the other headline projections.
  // so the header reflects the composite data state, not a single query's freshness.
  const snapshots: ProjectionSnapshot[] = [summaryQ.data, tokensQ.data, decisionsQ.data, savingsQ.data, meteringQ.data]
    .filter((d): d is NonNullable<typeof d> => d !== undefined)
    .map((d) => ({ rowCount: d.rowCount, freshness: d.freshness }));
  const badgeState = derivePageBadge(snapshots);
  const latestEventAt =
    decisionsQ.data?.latestEventAt ??
    summaryQ.data?.latestEventAt ??
    tokensQ.data?.latestEventAt ??
    null;

  const headRight = snapshots.length > 0 ? (
    <FreshnessChip state={badgeState} latestEventAt={latestEventAt} />
  ) : null;

  // The decision sample's export, drawn inside the Recent delegations panel in every state.
  const samplesAvailable = !decisionsQ.isLoading && !!decisionsQ.data && decisionsFailure === null;
  const sampleExport = <DecisionSampleExport decisions={decisions} available={samplesAvailable} />;
  return (
    // OMN-21970 AC5: a model is its tier's colour here too, from the served runs and token rows that name both.
    <ModelTiersContext.Provider value={modelTiersFrom([...decisions, ...(tokensQ.data?.rows ?? [])])}>
    <EvPageShell
      crumb="OmniDash · Delegation Evidence"
      title="Delegation Evidence"
      sub="Routing, quality gate, savings & per-correlation trace — live projections"
      scope={evidenceScopeLine(headline.runs)}
      headRight={headRight}
    >
      {/* Lakshman 2026-11-05 ("remove"): no claim sentence or derivation row above the cards; the Savings card and
          the Savings panel carry the same served figures. */}
      {/* OMN-21166 AC63: the four headline figures read as one segmented strip, as on the local pages. */}
      {/* OMN-21166 part 15 AC91: the four headline figures are Overview's cards; their captions are in the tooltips. */}
      <KpiStrip label="Delegation summary" items={[
        // Part 29 AC191: one fact per line, so the drawn caption is the short first one ('Of N runs') and the exclusions
        // stay in the page instead of being cut off.
        { label: 'Delegations', value: headline.runs, accent: 'var(--ds-field-calls)', concept: 'calls',
          lines: meteringFailure !== null ? [failedLine('Metering', meteringFailure)] : headline.runsSub ? String(headline.runsSub).split(' \u00b7 ') : [] },
        { label: 'Quality pass', value: summary ? passRate(summary.qualityGatePassRate) : 'Not measured', unavailable: !summary,
          accent: 'var(--ds-field-pass)', concept: 'pass',
          lines: [summaryFailure !== null ? failedLine('Summary', summaryFailure) : withFixtureNotice('Checked by fixed rules', fixtureNotice)] },
        { label: 'Savings (modelled)', value: headline.savings, accent: 'var(--ds-field-savings)', concept: 'savings',
          lines: [meteringFailure !== null ? failedLine('Metering', meteringFailure) : moneyBasis(headline.money)] },
        { label: 'Tokens', value: headline.tokens, accent: 'var(--ds-field-tokens)', concept: 'tokens',
          lines: [meteringFailure !== null ? failedLine('Metering', meteringFailure)
            : summary ? withFixtureNotice(`avg ${formatDuration(summary.avgLatencyMs)} latency`, fixtureNotice) : null] },
      ]} />

      {/* OMN-21166 Maple grid, as on the local pages: each panel and bar chart on its own full row, as on Overview (live
          review 2026-10-26), so no model name is cut; token usage is one line when it is not served. OMN-23330 AC11: the
          selected run and its quality gate each take a full row too; side by side, the shorter one left an empty column
          (measured at 1440 px on 2026-11-10: Selected run ended 291 px above Quality gate). */}
      <div className="maple-grid ev-maple-grid">
        <div className="maple-cell maple-cell--full"><SelectedRun correlationId={latestCid} decision={latestDecision} decisionsFailure={decisionsFailure}
          unidentified={latestCid === null && decisions.length > 0} /></div>
        <div className="maple-cell maple-cell--full ev-qg-cell"><QualityGate /></div>
        <div className="maple-cell maple-cell--full"><FailureTriage decisions={decisions}
          available={!decisionsQ.isLoading && !!decisionsQ.data && decisionsFailure === null}
          complete={decisionsQ.data?.complete === true} /></div>
        <div className="maple-cell maple-cell--full"><ModelRouting /></div>
        <div className="maple-cell maple-cell--full"><SavingsPanel money={headline.money} unavailable={headline.unavailable} headlineFailure={meteringFailure} /></div>
        <div className="maple-cell maple-cell--full"><SavingsBridge rows={meteringQ.data?.failureReason ? undefined : meteringQ.data?.rows} loading={meteringQ.isLoading} failure={meteringFailure} /></div>
        <div className="maple-cell maple-cell--full"><TokenUsage /></div>
      </div>

      {decisionsQ.isLoading ? (
        <Panel title="RECENT DELEGATIONS">{sampleExport}<EvEmpty title="Loading data…" /></Panel>
      ) : !decisionsQ.data || decisionsFailure !== null ? (
        <Panel title="RECENT DELEGATIONS">
          {sampleExport}
          <EvEmpty title="Run data is unavailable." reason={decisionsFailure ?? readFailureReason(decisionsQ.error)} />
        </Panel>
      ) : decisions.length === 0 ? (
        <Panel title="RECENT DELEGATIONS">
          {sampleExport}
          {/* OMN-24616 AC5: "recorded yet" only when the read itself succeeded (review 517 finding 4). */}
          <EvEmpty title="No delegation decisions" note="No delegation decisions recorded yet." />
        </Panel>
      ) : (
        <>
          <RecentDelegations decisions={decisions} available={samplesAvailable} />
          {/* OMN-19998: the Runs table's pager class; one press reads one more page of runs from the oldest end, and
              the line never claims the rows shown are contiguous or the whole store. */}
          {canLoadMore && (
            <div className="local-dashboard-pager">
              <button type="button" aria-label="Load more runs" disabled={loading} onClick={() => void loadMore()}>{loading ? 'Loading…' : 'Load more runs'}</button>
              <span>Showing the runs read so far; each press reads one more page of runs from the oldest end.</span>
            </div>
          )}
        </>
      )}
    </EvPageShell>
    </ModelTiersContext.Provider>
  );
}
