// @vitest-environment jsdom
// OMN-27474 AC57, for the run charts of the Runs page: two runs with different ids read differently in the list "Inspect
// run" and under the bars, as they do in the table.
//
// A run id is shortened there, and runs minted together share its first characters. The list kept the first 8 and last 4
// characters, the bars only the first 8, so two such runs read alike. run-ids.omn27474.test.tsx holds the table, the run
// details and the export. These cases open the whole Runs page: only fetch, the config defaults and the drawing itself are
// stubbed; the stub keeps what the chart was told to draw. Whether labels overlap is read in a browser, by
// tests/e2e/run-chart-ids.omn27474.spec.ts.
//
// Failure modes:
//   F1  the list "Inspect run" shows one text for two runs, in any of the four run charts;
//   F2  the labels under the bars do, in any of the four;
//   F3  the table that a chart can be read as (its Table button) does, in any of the four;
//   F4  a place reads differently from the run's row in the table, so a reader cannot match the two;
//   F5  the fix changes the shared shortId, which other pages show.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Axis = { type?: string; data?: string[]; axisLabel?: { formatter?: (value: string, index: number) => string } };
const { drawn } = vi.hoisted(() => ({ drawn: [] as Array<{ xAxis?: unknown }> }));
vi.mock('echarts-for-react/lib/core', () => ({
  default: ({ option }: { option: { xAxis?: unknown } }) => { drawn.push(option); return <div data-testid="served-chart" />; },
}));
vi.mock('@/config/generated/data-source-defaults', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/config/generated/data-source-defaults')>()),
  DATA_SOURCE_DEFAULT_MODE: 'http', DATA_SOURCE_DEFAULT_URL: '', DATA_SOURCE_DEFAULT_SQLITE_DB_PATH: '',
  PROJECTION_TENANT_ID_DEFAULT: 'c94fa3c5-ea87-4dbb-a4fc-424343bac7a0', DECISIONS_PAGE_LIMIT_DEFAULT: 100,
}));

import { shortId } from '@/components/dashboard/event-dash/primitives';
import { resetExposureMetadataCache } from '@/data-source/projection-tenant';
import { HostedReaderContext } from '@/hooks/useHostedDashboard';
import { LocalDashboardPage } from '@/pages/LocalDashboardPage';

const TENANT = 'c94fa3c5-ea87-4dbb-a4fc-424343bac7a0';
const DECISIONS = 'onex.snapshot.projection.delegation.decisions.v1';
const SETTLE = { timeout: 15_000 };
/** The first two were minted in the same millisecond: their first 24 and last 4 characters are the same. */
const IDS = ['019b1c2e-7a10-7c3d-8e41-5f6a7b8c11aa', '019b1c2e-7a10-7c3d-8e41-9d2e4c6f11aa', '019b1c2f-0b52-7d10-9a77-1c2d3e4f5a6b'];
const rows = IDS.map((id, i) => ({
  projection_cursor: i + 1, correlation_id: id, tenant_id: TENANT, data_source: 'real', model_name: 'model-a',
  created_at: '2026-12-28T17:00:00Z', written_at: '2026-12-28T17:00:00Z', cost_tier_name: 'tenant_overlay', task_type: 'summarization',
  quality_gate_passed: true, terminal_ok: true, quality_gate_detail: 'completed', execution_ms: 4000, latency_ms: 900,
  tokens_input: 100, tokens_output: 50, cost_usd: 0.002, actual_score: 0.9,
}));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.parse('2026-12-28T17:30:00Z'));
  drawn.length = 0;
  vi.stubEnv('VITE_DATA_SOURCE', 'http');
  resetExposureMetadataCache();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const { pathname } = new URL(String(input), 'http://127.0.0.1');
    if (pathname === '/projections') return json({ topics: [{ topic: DECISIONS, status: 'ok', bus_backed: true, backing: 'bus', tenant_column: 'tenant_id', tenant_scoped: true }] });
    return pathname.endsWith(encodeURIComponent(DECISIONS)) || pathname.endsWith(DECISIONS)
      ? json({ rows, row_count: rows.length, truncated: false, next_cursor: null }) : json({ error: 'unknown_topic' }, 404);
  }));
});
afterEach(() => {
  cleanup(); window.history.replaceState(null, '', '/');
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks();
});

const runCells = () => [...document.querySelectorAll<HTMLElement>('.local-runs-wrap tbody td[data-label="Run"]')];
/** The text of each run in the page's table, by its whole id. */
const inTable = () => new Map(runCells().map(cell => {
  const link = within(cell).getByRole('link');
  return [link.getAttribute('aria-label')!, link.textContent!];
}));
/** Each label the last drawing of a run chart puts under its bars, as one line. */
function underTheBars(): string[] {
  const axes = drawn.map(option => option.xAxis as Axis | undefined).filter(axis => axis?.type === 'category' && axis.data?.length === IDS.length);
  const axis = axes.at(-1);
  if (!axis?.data) return [];
  return axis.data.map((value, index) => (axis.axisLabel?.formatter?.(value, index) ?? value).replace(/\n/g, ''));
}

const CHARTS = [['duration', 'Duration per run'], ['tokens', 'Tokens per run'], ['cost', 'Cost per run'], ['score', 'Quality score per run']] as const;
async function openChart(hosted: boolean, tab: string, title: string) {
  window.history.replaceState(null, '', `/runs?runchart=${tab}`);
  render(<HostedReaderContext.Provider value={async () => hosted}><LocalDashboardPage pageName="runs" syncUrl /></HostedReaderContext.Provider>);
  await waitFor(() => expect(runCells()).toHaveLength(IDS.length), SETTLE);
  // Only the hosted page says which columns the cloud does not record, so each case ran on the page it names.
  await waitFor(() => expect(screen.queryByTestId('cloud-unrecorded')?.textContent ?? null)
    .toBe(hosted ? 'Backend and host are not recorded for cloud runs yet.' : null), SETTLE);
  const chart = await screen.findByRole('figure', { name: title }, SETTLE);
  await waitFor(() => expect(within(chart).getByTestId('served-chart')).toBeInTheDocument(), SETTLE);
  return chart;
}

describe.each([['local', false], ['hosted', true]] as const)('AC57: the run charts of the %s Runs page tell runs minted together apart', (_, hosted) => {
  it.each(CHARTS)('F1, F4: in the list Inspect run, on %s', async (tab, title) => {
    const chart = await openChart(hosted, tab, title);
    const options = within(within(chart).getByLabelText('Inspect run')).getAllByRole('option').filter(option => (option as HTMLOptionElement).value !== '');
    expect(options.map(option => (option as HTMLOptionElement).value).sort()).toEqual([...IDS].sort());
    expect(new Set(options.map(option => option.textContent)).size).toBe(IDS.length);
    const table = inTable();
    for (const option of options) expect(option.textContent).toBe(`${table.get((option as HTMLOptionElement).value)} · model-a`);
  });

  it.each(CHARTS)('F2, F4: under the bars, on %s', async (tab, title) => {
    await openChart(hosted, tab, title);
    const table = [...inTable().values()];
    expect(new Set(table).size).toBe(IDS.length);
    await waitFor(() => expect(underTheBars()).toHaveLength(IDS.length), SETTLE);
    expect(new Set(underTheBars()).size).toBe(IDS.length);
    expect([...underTheBars()].sort()).toEqual([...table].sort());
  });

  it.each(CHARTS)('F3, F4: in the table a chart can be read as, on %s', async (tab, title) => {
    const chart = await openChart(hosted, tab, title);
    fireEvent.click(within(chart).getByRole('button', { name: `Show as table: ${title}` }));
    const named = within(within(chart).getByRole('table')).getAllByRole('rowheader').map(cell => cell.textContent);
    expect(named).toHaveLength(IDS.length);
    expect(new Set(named).size).toBe(IDS.length);
    expect(named.sort()).toEqual([...inTable().values()].sort());
  });
});

describe('the shared short id of the other pages', () => {
  it('F5: still keeps the first 8 and last 4 characters', () => {
    expect(shortId(IDS[0])).toBe('019b1c2e…11aa');
    expect(shortId('chart-run-a')).toBe('chart-run-a');
  });
});
