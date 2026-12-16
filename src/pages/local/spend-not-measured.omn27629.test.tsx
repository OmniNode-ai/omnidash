// @vitest-environment jsdom
// OMN-27629 item 6: cloud dev metering-summary.v1 (Jonah, 2026-12-16): the all-time row and the day row each hold 1 run,
// 224 tokens in, 5 out, and spend, counterfactual and savings EMPTY because the run's spend is unknown. One rule on
// Overview and Usage: tokens and runs show; spend and savings read "Not measured", never $0.00.
//
// Failure modes: S1 an empty spend reads $0.00 on a page; S2 Overview and Usage word it differently; S3 (control) a
// served 0 is a measured $0.00; S4 the empty is "" or undefined, not only null; S5 a one-day window with an empty day.
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { loadLocalPageConfig } from '@/layout/local-page-loader';
import { MeteringTotalCard } from '@/pages/LocalDashboardPage';
import { totalsOf, groupDecisions } from '@/pages/local/decision-analysis';
import { toInsightRuns } from '@/pages/local/insights';
import { UsageKpis, type OverviewWindow } from '@/pages/local/page-headline';

const page = loadLocalPageConfig('overview');
const NOW = Date.parse('2026-12-16T00:00:00Z');
const base = { as_of: '2026-12-15T20:00:00Z', baseline_model: 'claude-sonnet-5-5', pricing_manifest_version: '1.0.0', baseline_state: 'resolved',
  runs_total: '1', runs_measured: '0', runs_unknown_tokens: '0', runs_unknown_spend: '1', tokens_in: '224', tokens_out: '5' };
// 'missing' leaves the three fields out of the row altogether; any other value is served as given (null, '', '0').
const MISSING = Symbol('missing');
const empty = (v: unknown) => (v === MISSING ? {} : { spend_usd: v, counterfactual_usd: v, savings_usd: v });
const allRow = (v: unknown) => ({ ...base, window_kind: 'all', window_start: '', ...empty(v) });
const dayRow = (v: unknown) => ({ ...base, window_kind: 'day', window_start: '2026-12-15', ...empty(v) });
afterEach(cleanup);

function card(id: string, rows: Record<string, unknown>[], window: OverviewWindow = 'all') {
  const component = page.components.find(c => c.component_id === id)!;
  const config = page.dashboard.widgets.find(w => w.data_source === id)!.config;
  return render(<MeteringTotalCard component={component} config={config as Parameters<typeof MeteringTotalCard>[0]['config']} rows={rows} window={window} now={NOW} />)
    .container.textContent ?? '';
}
const usage = (rows: Record<string, unknown>[]) => render(<UsageKpis rows={rows} />).container.textContent ?? '';

describe.each([['null', null], ['empty string', ''], ['field missing', MISSING]])('spend served %s', (_n, v) => {
  const rows = [allRow(v), dayRow(v)];
  it('Overview: spend and savings read Not measured, tokens show', () => {
    for (const id of ['overview-spend', 'overview-savings']) {
      const text = card(id, rows);
      expect(text, id).toContain('Not measured');
      expect(text, id).not.toMatch(/\$0\.00/);
    }
    expect(card('overview-tokens', rows)).toMatch(/224/);
  });
  it.each(['You paid', 'Baseline cost', 'Saved'])('Usage: %s reads Not measured, never $0.00', (label) => {
    const text = usage(rows);
    expect(text).toMatch(new RegExp(`${label}\\s*Not measured`));
    expect(text).not.toMatch(new RegExp(`${label}\\s*\\$0\\.00`));
  });
  it('Usage: tokens show', () => {
    expect(usage(rows)).toMatch(/224/);
  });
  it('Overview Saved reads Not measured, never $0.00', () => {
    const saved = card('overview-savings', rows);
    expect(saved).toContain('Not measured');
    expect(saved).not.toMatch(/\$0\.00/);
  });
  it('Overview Measured counts the one run as 0 of 1 measured (a missing spend is not measured)', () => {
    expect(card('overview-measured', rows)).toMatch(/0 of 1 runs? measured/);
  });
  it('Overview tokens card holds the served 224', () => {
    expect(card('overview-tokens', rows)).toContain('224');
  });
  it('a one-day window with the empty day row is Not measured, not $0.00', () => {
    const text = card('overview-spend', rows, 'day:2026-12-15');
    expect(text).toContain('Not measured');
    expect(text).not.toMatch(/\$0\.00/);
  });
});

describe('control', () => {
  it('a served 0 spend is a measured $0.00 on both pages', () => {
    const rows = [{ ...allRow('0'), runs_measured: '1', runs_unknown_spend: '0' }];
    expect(card('overview-spend', rows)).toMatch(/\$0\.00/);
    expect(usage(rows)).toMatch(/You paid\s*\$0\.00/);
  });
});

// The Usage group table and charts sum the decision rows' cost_usd. A run whose spend is unknown is served with
// savings_measurement 'unknown_spend' (the Runs table already reads it as "Not measured: cost not recorded"), and its
// cost_usd is not a measurement even when it is served as 0: it must not make "$0.00 (6 of 6 measured)".
//   D1 six unknown-spend runs served cost_usd 0 read spend null (Not measured), 0 measured
//   D2 (control) six runs with no unknown_spend mark and cost_usd 0 are a measured $0.00, 6 of 6
//   D3 a mix counts only the runs whose spend is known

const decisionRow = (i: number, extra: Record<string, unknown> = {}) => ({
  correlation_id: `c${i}`, written_at: '2026-12-15T10:00:00Z', created_at: '2026-12-15T10:00:00Z', model_name: 'm', task_type: 'summarization',
  cost_usd: 0, quality_gate_passed: 1, terminal_ok: 1, ...extra });
const unknownSpend = { savings_measurement: 'unknown_spend' };

describe('decision rows with an unknown spend', () => {
  it('D1: not measured, never $0.00 (0 of 6)', () => {
    const rows = Array.from({ length: 6 }, (_, i) => decisionRow(i, unknownSpend));
    const totals = totalsOf(rows);
    expect(totals.spend).toBeNull();
    expect(totals.spendMeasured).toBe(0);
    expect(groupDecisions(rows, 'model')[0]!.spend).toBeNull();
    expect(toInsightRuns(rows).every(run => run.cost === null)).toBe(true);
  });
  it('D2 (control): a served 0 with no unknown_spend mark is a measured $0.00, 6 of 6', () => {
    const rows = Array.from({ length: 6 }, (_, i) => decisionRow(i, { savings_measurement: 'measured' }));
    expect(totalsOf(rows)).toMatchObject({ spend: 0, spendMeasured: 6 });
    expect(totalsOf(Array.from({ length: 6 }, (_, i) => decisionRow(i)))).toMatchObject({ spend: 0, spendMeasured: 6 });
  });
  it('D3: a mix sums only the runs whose spend is known', () => {
    const rows = [decisionRow(0, { cost_usd: 0.5 }), decisionRow(1, unknownSpend), decisionRow(2, { ...unknownSpend, cost_usd: 9 })];
    expect(totalsOf(rows)).toMatchObject({ spend: 0.5, spendMeasured: 1, runs: 3 });
  });
});
