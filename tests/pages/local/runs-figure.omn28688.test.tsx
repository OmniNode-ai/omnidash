// SPDX-FileCopyrightText: 2026 OmniNode.ai Inc.
// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
// OMN-28688: on the Runs page the Runs figure left out runs with no readable time, while the table below it lists them; the
// Runs figure of the summary charts did the same. For All time the figures count every run that the table lists.
//
// Failure modes, each with a case below:
//   N1  a run with no created and no written time is in the table and not in the Runs figure, on either place;
//   N2  the same for a time that cannot be read, or fields that are not served at all;
//   N3  no run has a time: the Runs page shows no figures at all, or a chart breaks on a run without a day;
//   N4  a window of days, or a custom range, counts a run that is on no day;
//   N5  the trend of the Runs card, or a chart by day, gets a day for such a run, or its axis moves;
//   N6  pass rate, failed runs or median duration are counted over other runs than the Runs figure beside them;
//   N7  a failed run with no time breaks "Why runs failed", which says when a cause was first and last seen, or shows a
//       made-up date there;
//   N8  the line that names the runs read calls a counted run excluded;
//   N9  the Runs page takes a read that holds every served run for a part of them, because one has no time.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('echarts-for-react/lib/core', () => ({ default: () => <div data-testid="served-chart" /> }));
vi.mock('@/config/generated/data-source-defaults', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/config/generated/data-source-defaults')>()),
  DATA_SOURCE_DEFAULT_MODE: 'http', DATA_SOURCE_DEFAULT_URL: '', DATA_SOURCE_DEFAULT_SQLITE_DB_PATH: '',
  PROJECTION_TENANT_ID_DEFAULT: 'c94fa3c5-ea87-4dbb-a4fc-424343bac7a0',
}));

import { resetExposureMetadataCache } from '@/data-source/projection-tenant';
import { HostedReaderContext } from '@/hooks/useHostedDashboard';
import { LocalDashboardPage, RunsKpis, RunsTable } from '@/pages/LocalDashboardPage';
import { InsightsSection, InsightsWindowContext, type ActivityWindow } from '@/pages/local/insight-charts';
import { causes, toInsightRuns } from '@/pages/local/insights';
import { OverviewStatusStrip } from '@/pages/local/page-overview';

const NOW = Date.parse('2026-12-28T12:00:00Z');
type Run = Record<string, unknown>;
const run = (id: string, at: unknown, extra: Run = {}): Run => ({
  correlation_id: id, created_at: at, written_at: at, terminal_ok: true, quality_gate_passed: true, quality_gate_detail: 'completed',
  model_name: 'model-a', cost_tier_name: 'tier-a', task_type: 'summarization', data_source: 'real',
  execution_ms: 1000, latency_ms: 900, tokens_input: 100, tokens_output: 50, cost_usd: 0, ...extra,
});
/** Three passed runs with a time: today, yesterday and four days ago. Their median duration is 3 s. */
const DATED = [
  run('run-a', '2026-12-28T10:00:00Z', { execution_ms: 1000 }),
  run('run-b', '2026-12-27T10:00:00Z', { execution_ms: 3000 }),
  run('run-c', '2026-12-24T10:00:00Z', { execution_ms: 5000 }),
];
/** The fourth run failed and has no readable time. With it the median is 4 s and the pass rate 75%. */
const FAILED = { terminal_ok: false, quality_gate_passed: false, quality_gate_detail: 'MALFORMED: no answer', execution_ms: 9000 };
const noTime = (at: unknown = null) => run('run-no-time', at, FAILED);
const FOUR = [...DATED, noTime()];

const ALL: ActivityWindow = { kind: 'all' };
const chart = (rows: readonly unknown[], window: ActivityWindow, view: 'all' | 'summary' | 'analysis' | 'runs' | 'tokens' = 'all') => (
  <InsightsWindowContext.Provider value={{ window, setWindow: () => {} }}>
    <InsightsSection decisions={rows} now={NOW} view={view} complete />
  </InsightsWindowContext.Provider>
);
/** One figure of the Runs page's strip, and the lines under it. */
const card = (label: string) => document.querySelector<HTMLElement>(`[data-kpi-card="${label}"]`)!;
const strip = (label: string) => card(label).querySelector('.local-dashboard-metric')?.textContent;
/** One figure of the summary charts. */
const summaryFigure = (label: string) => within(screen.getByRole('region', { name: /^Runs in / })).getByText(label, { selector: 'span' }).parentElement!.querySelector('strong')?.textContent;
const tableRows = () => [...document.querySelectorAll('.local-runs-wrap tbody tr')].length;
const pageText = () => document.body.textContent ?? '';
const bars = (name: string) => within(screen.getByRole('group', { name })).getAllByRole('button').map(bar => bar.getAttribute('aria-label'));

afterEach(() => { cleanup(); window.history.replaceState(null, '', '/'); vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe('OMN-28688 AC1 runs_figure_equals_table: for All time both Runs figures say what the table lists', () => {
  it.each([
    ['N1: no created and no written time', noTime(null)],
    ['N2: times that cannot be read', noTime('not a time')],
    ['N2: empty times', noTime('')],
    ['N2: no time fields at all', Object.fromEntries(Object.entries(noTime()).filter(([field]) => field !== 'created_at' && field !== 'written_at'))],
  ])('%s', (_name, undated) => {
    const rows = [...DATED, undated];
    render(<><RunsKpis rows={rows} now={NOW} complete />{chart(rows, ALL)}<RunsTable decisions={rows} sessions={[]} now={NOW} /></>);
    expect(tableRows()).toBe(4);
    expect(strip('Runs')).toBe('4');
    expect(card('Runs').textContent).toContain('All 4 served runs');
    expect(summaryFigure('Runs')).toBe('4');
  });

  it('N1: the summary view of the charts says the same', () => {
    render(chart(FOUR, ALL, 'summary'));
    expect(summaryFigure('Runs')).toBe('4');
  });

  it('N3: when no run has a time, the figures still say what the table lists and no chart breaks', () => {
    const rows = [noTime(), { ...noTime('not a time'), correlation_id: 'run-other' }];
    render(<><RunsKpis rows={rows} now={NOW} complete />{chart(rows, ALL)}<RunsTable decisions={rows} sessions={[]} now={NOW} /></>);
    expect(tableRows()).toBe(2);
    expect(strip('Runs')).toBe('2');
    expect(summaryFigure('Runs')).toBe('2');
    expect(screen.queryByRole('group', { name: 'Runs per day' })).toBeNull();
    expect(pageText()).not.toMatch(/NaN|Invalid Date|1970/);
  });

  it('N8: the line above the charts names the run without a day and does not call it excluded', () => {
    render(chart(FOUR, ALL));
    expect(screen.getByTestId('insights-total')).toHaveTextContent('4 served runs · All served dates · 1 undated row counted, on no day');
    expect(screen.getByTestId('insights-total')).not.toHaveTextContent('excluded');
  });

  it('N9: the Runs page says 4 above a table of 4, and knows that it holds them all', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    vi.stubEnv('VITE_DATA_SOURCE', 'http');
    resetExposureMetadataCache();
    const topics = { decisions: 'onex.snapshot.projection.delegation.decisions.v1', metering: 'onex.snapshot.projection.metering-summary.v1', savings: 'onex.snapshot.projection.delegation.savings.v1' };
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const { pathname } = new URL(String(input), 'http://127.0.0.1');
      if (pathname === '/projections') return json({ topics: Object.values(topics).map(topic => ({ topic, status: 'ok', bus_backed: true, backing: 'bus', tenant_column: 'tenant_id', tenant_scoped: true })) });
      const topic = decodeURIComponent(pathname.replace(/^\/projection\//, ''));
      // The read says that it stopped early, and the metering summary counts 4 runs: the page holds them all.
      if (topic === topics.decisions) return json({ rows: FOUR, row_count: 4, truncated: true, next_cursor: '0' });
      if (topic === topics.metering) return json({ rows: [{ window_kind: 'all', window_start: '', as_of: '2026-12-28T11:59:00Z', baseline_model: 'baseline-model', baseline_state: 'resolved', runs_total: '4', spend_usd: '0' }], row_count: 1 });
      return topic === topics.savings ? json({ rows: [], row_count: 0 }) : json({ error: 'unknown_topic' }, 404);
    }));
    window.history.replaceState(null, '', '/runs?day=2026-12-23');
    render(<HostedReaderContext.Provider value={async () => false}><LocalDashboardPage pageName="runs" syncUrl /></HostedReaderContext.Provider>);
    await waitFor(() => expect(card('Runs')?.textContent).toContain('All 4 served runs'), { timeout: 15_000 });
    expect(strip('Runs')).toBe('4');
    expect(pageText()).not.toContain('may not be loaded yet');
  }, 30_000);
});

describe('OMN-28688 AC2 runs_figure_window: a run with no time is on no day', () => {
  it.each<[string, ActivityWindow, string, string]>([
    ['Today', { kind: 'days', days: 1 }, '1', '1.0 s'],
    ['7 days', { kind: 'days', days: 7 }, '3', '3.0 s'],
    ['a custom range', { kind: 'custom', start: '2026-12-24', end: '2026-12-27' }, '2', '4.0 s'],
  ])('N4: %s has the same figures with and without that run', (_name, window, runs, median) => {
    const figures = (rows: readonly unknown[]) => {
      render(chart(rows, window));
      const read = [summaryFigure('Runs'), summaryFigure('Median duration'), ...bars('Runs per day')];
      cleanup();
      return read;
    };
    expect(figures(FOUR)).toEqual(figures(DATED));
    expect(figures(FOUR).slice(0, 2)).toEqual([runs, median]);
  });

  it('N4: the run leaves the figure when 7 days is chosen and is back for All time', () => {
    render(<InsightsSection decisions={FOUR} now={NOW} complete />);
    expect(summaryFigure('Runs')).toBe('4');
    fireEvent.click(screen.getByRole('button', { name: '7 days' }));
    expect(summaryFigure('Runs')).toBe('3');
    expect(screen.getByTestId('insights-total')).toHaveTextContent('3 of the 4 served runs');
    expect(screen.getByTestId('insights-total')).toHaveTextContent('1 undated row excluded');
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(summaryFigure('Runs')).toBe('4');
  });

  it('N5: the trend of the Runs card and the charts by day stay as they are without that run', () => {
    const drawn = (rows: readonly unknown[]) => {
      render(<><RunsKpis rows={rows} now={NOW} complete />{chart(rows, ALL)}</>);
      const read = [/Latest 14 UTC days: [^·]*· latest \d+ on \w+ \d+/.exec(card('Runs').textContent ?? '')?.[0], ...bars('Runs per day'), ...bars('Tokens per day')];
      cleanup();
      return read;
    };
    expect(drawn(DATED)[0]).toBe('Latest 14 UTC days: peak 1 on Dec 24 · latest 1 on Dec 28');
    expect(drawn(FOUR)).toEqual(drawn(DATED));
  });

  it.each(['runs', 'tokens'] as const)('N5: the %s by day of the Overview say that such runs are not drawn, and draw no day when no run has one', (view) => {
    render(chart([noTime()], ALL, view));
    expect(screen.queryByRole('group', { name: /per day$/ })).toBeNull();
    expect(screen.getByText('No runs in served data')).toBeInTheDocument();
    if (view === 'runs') expect(screen.getByTestId('insights-total')).toHaveTextContent('1 run has no date and is not drawn');
  });
});

describe('OMN-28688 AC3 runs_figure_same_runs: the figures beside Runs are of the same runs', () => {
  it('N6: pass rate, failed runs and the durations on the Runs page count the failed run with no time', () => {
    render(<RunsKpis rows={FOUR} now={NOW} complete />);
    expect(strip('Failed')).toBe('1');
    expect(strip('Pass rate')).toBe('75.0%');
    expect(card('Pass rate').textContent).toContain('4 of 4 runs have a verdict');
    expect(strip('Median duration')).toBe('4.0 s');
    expect(strip('p95 duration')).toBe('9.0 s');
  });

  it('N6: the median beside the Runs figure of the summary charts is over the same four runs', () => {
    render(chart(FOUR, ALL));
    expect(summaryFigure('Median duration')).toBe('4.0 s');
  });

  it('N6: the Overview line that counts 4 runs for All time has their median', () => {
    const line = (rows: readonly unknown[]) => {
      render(<OverviewStatusStrip env={null} decisions={rows} routing={null} now={NOW} window="all" complete decisionsRead="served" />);
      const text = pageText();
      cleanup();
      return text;
    };
    // This line takes the lower of two middle runs, so a fifth run makes the difference visible: 1, 3, 5, 9, 9 s.
    const rows = [...FOUR, { ...noTime(), correlation_id: 'run-other' }];
    expect(line(rows)).toContain('5 runs');
    expect(line(rows)).toContain('Median run 5.0 s');
  });

  it('N7: "Why runs failed" counts the run and says that its time is not recorded', () => {
    render(chart(FOUR, ALL));
    const list = screen.getByRole('list', { name: 'Failure causes' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(list.querySelector('.ins-list-value')?.textContent).toBe('1');
    expect(list.textContent).toContain('First seen not recorded · Last seen not recorded');
  });

  it('N7: a cause with one dated run and one without a time keeps the dated one as first and last seen, in either order', () => {
    const at = '2026-12-26T10:00:00Z';
    const rows = [run('run-d', at, FAILED), noTime()];
    const seen = [{ cause: 'MALFORMED', count: 2, firstSeen: Date.parse(at), lastSeen: Date.parse(at) }];
    expect(causes(toInsightRuns(rows))).toEqual(seen);
    expect(causes(toInsightRuns([...rows].reverse()))).toEqual(seen);
  });
});
