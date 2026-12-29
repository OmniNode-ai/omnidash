// @vitest-environment jsdom
// OMN-28687: a decisions read that stopped early must not claim days it did not reach. Failure modes, each a test below:
//   R1  the quality change line takes an old run rewritten today as proof that the read reaches the previous window
//   R2  the same for an old run with no readable written time, which says nothing about how far back the read went
//   R3  Usage's daily analysis calls a day the read did not reach "no runs" (the trend, the group sparklines, the page)
//   R4  Overview takes the runs it read as Today's count after a walk that broke off past its first page
//   R5  the loader loses, or moves, how far back the unbroken newest part goes: a broken walk, a merged newer page, one
//       more page of older runs, a page that never moves its cursor, a store that fits in one page
//   R6  Runs' analysis takes runs loaded from the oldest end as proof that the read reaches the window's first day
//   R7  (control) a complete read says exactly what it said before
//   R8  Overview's 7-day read asks the server for 7 days only, and the page takes "not truncated" as the whole history
//   R9  a page loses the loader's limit on its way to a figure (Overview's quality card, Usage's sparkline and trend)
//   R10 the day the read stopped in, whose earlier hours may be unread, is called "no runs" for a model
//   R12 the quality card names days or runs that were not read: a cut-off 7-day read called whole, no runs called "newest 0
//       runs", or the rows of the window chosen before called the days of the one still loading
//   R13 the page takes the window it asked for as the window it got: onex's local server and this repo's hosted bridge
//       both ignore `window` and answer with the newest runs of the whole history, so only the answer can say
//   R14 a refresh that fails turns the line of the last good rows, still shown, into a cut-off read
//   R16 a refresh that fails shows the hidden sample runs again, and the line compares them with real runs
//   R17 the rows held from the period before are taken for the new period when its read fails
//   R11 an old run loaded from the oldest end, rewritten since, hides a gap between the held runs and a newer page
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectionSnapshot, ProtocolSnapshotSource } from '@/data-source/protocol-snapshot-source';

const DECISIONS = 'onex.snapshot.projection.delegation.decisions.v1';
const METERING = 'onex.snapshot.projection.metering-summary.v1';
const USAGE = 'onex.snapshot.projection.usage-by-model-day.v1';
const ROUTING = 'onex.snapshot.projection.delegation.model-routing.v1';
const QUALITY = 'onex.snapshot.projection.delegation.quality-gate.v1';
const NOW = Date.parse('2026-12-28T12:00:00Z');
const SEVEN = { kind: 'days', days: 7 } as const;

type Page = { rows: unknown[]; next?: string; cut?: boolean; afterMs?: number; ignoresWindow?: boolean; names?: string } | 'fails' | 'never';
/** The first decisions page and the page behind each cursor, as the projection API serves them. */
const harness = vi.hoisted(() => ({ pages: {} as Record<string, unknown>, metering: [] as unknown[], walk: false, windows: [] as unknown[] }));

const answer = (rows: unknown[], next?: string): ProjectionSnapshot => ({
  rows, rowCount: rows.length, dataFreshness: 'fresh', latestEventAt: null, readAt: '2026-12-28T12:00:00Z',
  ...(next === undefined ? {} : { truncated: true, nextCursor: next }),
});
const readPage = async (topic: string, params?: Readonly<Record<string, string>>): Promise<ProjectionSnapshot> => {
  if (topic === METERING) return answer(harness.metering);
  if (topic === QUALITY) return answer([{ overall_pass_rate: 0.9, total_passed: 9, total_checks: 10, total_failed: 1 }]);
  if (topic !== DECISIONS) return answer([]);
  harness.windows.push(params?.window);
  const page = harness.pages[params?.since ?? 'first'] as Page | undefined;
  if (page === undefined || page === 'fails') throw new Error(`Projection ${topic} failed: HTTP 503`);
  if (page === 'never') return new Promise(() => {});
  if (page.afterMs) await new Promise(resolve => { setTimeout(resolve, page.afterMs); });
  // The projection API names the window it applied; a server that ignores the parameter says nothing about it.
  const applied = params?.window !== undefined && page.ignoresWindow !== true ? { window: page.names ?? params.window } : {};
  return { ...answer(page.rows, page.next), ...(page.cut ? { truncated: true } : {}), ...applied };
};

vi.mock('@/data-source', () => ({
  createSnapshotSource: () => ({ async *readAll() { yield []; }, readSnapshot: readPage }),
}));
vi.mock('@/data-source/data-source-override', () => ({ resolveEffectiveDataSource: () => ({ mode: 'http' }) }));
vi.mock('@/data-source/projection-tenant', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/data-source/projection-tenant')>()),
  resolveConfiguredTenant: () => 'tenant-a',
}));
vi.mock('@/data-source/exposure-census', () => ({
  fetchExposureCensus: async () => ({ rows: [DECISIONS, METERING, QUALITY, USAGE, ROUTING].map(topic => ({ topic, reachability: 'reachable' })) }),
}));
// No page asks the loader to walk today (OMN-19998); R4 lets Overview's load walk, so the loader's own broken walk is drawn.
vi.mock('@/contracts/local-read-budget', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/contracts/local-read-budget')>();
  return { ...real, decisionsWalkFor: (...args: Parameters<typeof real.decisionsWalkFor>) => (harness.walk ? undefined : real.decisionsWalkFor(...args)) };
});

import {
  loadLocalPageConfig, loadLocalPageSnapshots, loadMoreDecisions, mergeNewestDecisions, type BoundProjectionSnapshot,
} from '@/layout/local-page-loader';
import { LocalDashboardPage, qualityChangeLine } from '@/pages/LocalDashboardPage';
import { groupDecisions, qualityTrend } from '@/pages/local/decision-analysis';
import { InsightsSection, InsightsWindowContext } from '@/pages/local/insight-charts';
import { compareWindow, NOT_MEASURED_FULL_WINDOW, windowCoverage } from '@/pages/local/insight-aggregates';
import { toInsightRuns } from '@/pages/local/insights';
import { requestLocalPageRefresh } from '@/services/local-page-refresh';
import { UsageAnalysis } from '@/pages/local/usage-analysis';

const run = (id: string, written: string | null, created: string | null = written) => ({
  correlation_id: id, written_at: written, created_at: created, terminal_ok: true, quality_gate_passed: true,
  quality_gate_detail: 'completed', model_name: 'model-a', latency_ms: 813, execution_ms: 813, tokens_input: 162,
  tokens_output: 52, task_type: 'summarization', cost_tier_name: 'local', actual_score: '1.000', data_source: 'real',
});
const todays = (count: number, from = 11) => Array.from({ length: count }, (_, i) =>
  run(`today-${from}-${i}`, `2026-12-28T${String(from).padStart(2, '0')}:${String(59 - i).padStart(2, '0')}:00.000Z`));
/** The newest page of a busy store: 4 runs written today, one of them created on 1 November. */
const rewritten = () => [...todays(3), run('old', '2026-12-28T11:00:00.000Z', '2026-11-01T10:00:00.000Z')];
const older = (id: string, day: string) => run(id, `${day}T10:00:00.000Z`);

const source: ProtocolSnapshotSource = { async *readAll() { yield []; }, readSnapshot: readPage };
const load = async (options: { previous?: BoundProjectionSnapshot; maxPages?: number } = {}) => {
  const snapshots = await loadLocalPageSnapshots(loadLocalPageConfig('overview'), source, {
    mode: 'http', availableTopics: new Set([DECISIONS]),
    ...(options.maxPages === undefined ? {} : { decisionsWalk: { maxPages: options.maxPages, ...(options.previous ? { previous: options.previous } : {}) } }),
  });
  return snapshots.find(snapshot => snapshot.topic === DECISIONS)!;
};

beforeEach(() => { harness.pages = {}; harness.metering = []; harness.walk = false; harness.windows = []; });

describe('OMN-28687 AC1: the quality change line', () => {
  it('R1: an old run rewritten today does not prove the previous window was read', () => {
    expect(qualityChangeLine(rewritten(), SEVEN, NOW, false)).toBe('Not measured: only the newest 4 runs were read');
  });
  it.each([null, 'not a time'])('R2: nor does an old run whose written time is %j', (written) => {
    const rows = [...todays(3), run('old', written, '2026-11-01T10:00:00.000Z')];
    expect(qualityChangeLine(rows, SEVEN, NOW, false)).toBe('Not measured: only the newest 4 runs were read');
  });
  it('R7: a read that does reach back over the previous window keeps its line, complete or not', () => {
    const rows = [...todays(2), older('a', '2026-12-18'), older('b', '2026-12-10')];
    expect(qualityChangeLine(rows, SEVEN, NOW, true)).toBe('Last 7 days: no change vs previous 7 days');
    expect(qualityChangeLine(rows, SEVEN, NOW, false)).toBe('Last 7 days: no change vs previous 7 days');
  });
});

describe('OMN-28687 AC2: Usage\'s daily analysis', () => {
  const stateOn = (rows: readonly unknown[], day: string, complete: boolean) =>
    qualityTrend(rows, 'all', 14, { complete })[0]!.days.find(entry => entry.day === day)!.state;

  it('R3: a day the read did not reach is not covered, never "no runs"', () => {
    expect(stateOn(rewritten(), '2026-12-20', false)).toBe('not-covered');
    expect(stateOn(rewritten(), '2026-12-28', false)).toBe('value');
    expect(stateOn([...todays(3), run('old', null, '2026-12-16T10:00:00.000Z')], '2026-12-20', false)).toBe('not-covered');
  });
  it('R3: the group sparkline leaves the same day unread, never 0', () => {
    const on = (complete: boolean) => groupDecisions(rewritten(), 'model', 14, { complete })[0]!.daily.find(entry => entry.day === '2026-12-20')!.runs;
    expect(on(false)).toBeNull();
    expect(on(true)).toBe(0);
  });
  it('R7: a complete read still says no runs on that day, and one that reached further keeps the days it read', () => {
    expect(stateOn(rewritten(), '2026-12-20', true)).toBe('no-runs');
    expect(stateOn([...todays(3), older('a', '2026-12-18')], '2026-12-20', false)).toBe('no-runs');
    expect(stateOn([...todays(3), older('a', '2026-12-18')], '2026-12-17', false)).toBe('not-covered');
  });
  it('R3: the drawn Usage analysis marks the day not covered', () => {
    const { container } = render(<UsageAnalysis decisionRows={rewritten()} complete={false} />);
    fireEvent.click(screen.getByRole('tab', { name: /Quality over time/ }));
    expect(container.querySelector('[data-day="2026-12-20"]')?.getAttribute('data-state')).toBe('not-covered');
  });
});

describe('OMN-28687 AC3: a read that broke off after its first page', () => {
  const broken = () => { harness.pages = { first: { rows: todays(3), next: 'c1' }, c1: { rows: [older('ancient', '2026-10-01')], next: 'c2' }, c2: 'fails' }; };

  it('R5: the loader keeps every run it read and says how far back the unbroken newest part goes', async () => {
    broken();
    const read = await load();
    expect(read).toMatchObject({ truncated: true, rowCount: 4, readBackTo: '2026-12-28T11:57:00.000Z' });
  });
  it('R5: a cursor that does not move is the same broken walk', async () => {
    harness.pages = { first: { rows: todays(3), next: 'c1' }, c1: { rows: [older('ancient', '2026-10-01')], next: 'c1' } };
    expect(await load()).toMatchObject({ truncated: true, readBackTo: '2026-12-28T11:57:00.000Z' });
  });
  it('R5: a walk that ends, and a store that fits in one page, have no limit', async () => {
    harness.pages = { first: { rows: todays(3), next: 'c1' }, c1: { rows: [older('ancient', '2026-10-01')] } };
    expect(await load()).not.toHaveProperty('readBackTo');
    harness.pages = { first: { rows: todays(3) } };
    expect(await load()).not.toHaveProperty('readBackTo');
  });
  it('R5: a newer page that touches the held runs keeps the limit; one that may leave a gap moves it', async () => {
    broken();
    const held = await load();
    const page = (rows: unknown[]): BoundProjectionSnapshot => ({ ...answer(rows, 'c9'), topic: DECISIONS });
    expect(mergeNewestDecisions(held, page([run('new', '2026-12-28T12:00:00.000Z'), ...todays(3)])).readBackTo).toBe('2026-12-28T11:57:00.000Z');
    // The ancient run was rewritten: it is in both reads, but the runs between 11:59 and 13:30 may be unread.
    const apart = mergeNewestDecisions(held, page([run('n1', '2026-12-28T14:00:00.000Z'), run('ancient', '2026-12-28T13:30:00.000Z', '2026-10-01T10:00:00.000Z')]));
    expect(apart).toMatchObject({ truncated: true, readBackTo: '2026-12-28T13:30:00.000Z' });
  });
  it('R5: one more page of older runs keeps the limit until the walk ends', async () => {
    harness.pages = { first: { rows: todays(3), next: 'c1' }, c1: { rows: [older('ancient', '2026-10-01')], next: 'c2' }, c2: { rows: [older('middle', '2026-12-01')] } };
    const more = await loadMoreDecisions(source, await load({ maxPages: 0 }));
    expect(more.snapshot).toMatchObject({ truncated: true, rowCount: 4, readBackTo: '2026-12-28T11:57:00.000Z' });
    const done = await loadMoreDecisions(source, more.snapshot);
    expect(done.snapshot.truncated).toBeUndefined();
    expect(done.snapshot).not.toHaveProperty('readBackTo');
  });

  describe('on the page', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });
      vi.setSystemTime(new Date(NOW));
      window.history.replaceState(null, '', '/overview?window=today');
    });
    afterEach(() => { vi.useRealTimers(); });

    const countOn = async () => {
      harness.walk = true;
      harness.metering = [{ window_kind: 'day', window_start: '2026-12-28', as_of: '2026-12-28T12:00:00Z', baseline_model: 'm', runs_total: '640' }];
      render(<LocalDashboardPage pageName="overview" />);
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
      return screen.getByRole('status', { name: 'Runtime status' }).textContent ?? '';
    };
    it('R4: Overview does not take the runs read as the count for Today', async () => {
      broken();
      const text = await countOn();
      expect(text).toContain('640 runs');
      expect(text).not.toMatch(/(^|\D)[34] runs/);
    });
    it('R7: Overview counts Today from the runs when the walk ended', async () => {
      harness.pages = { first: { rows: todays(3), next: 'c1' }, c1: { rows: [older('ancient', '2026-10-01')] } };
      expect(await countOn()).toMatch(/(^|\D)3 runs/);
    });
  });
});

describe('OMN-28687: the limit on the drawn pages', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(new Date(NOW));
  });
  afterEach(() => { vi.useRealTimers(); });
  const draw = async (pageName: 'overview' | 'usage', url: string) => {
    window.history.replaceState(null, '', url);
    const view = render(<LocalDashboardPage pageName={pageName} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    return view.container;
  };
  const failed = (created: string) => ({ ...run('old', '2026-12-28T11:00:00.000Z', created), quality_gate_passed: false });

  it.each(['2026-12-15T10:00:00.000Z', '2026-11-01T10:00:00.000Z'])('R8: the 7-day page, not truncated, holds a run of %s rewritten today', async (created) => {
    harness.pages = { first: { rows: [...todays(3), failed(created)] } };
    const text = (await draw('overview', '/overview?window=7d')).textContent ?? '';
    expect(harness.windows).toContain('7d');
    expect(text).toContain('Not measured: only the last 7 days were read');
    expect(text).not.toMatch(/pts vs previous 7 days|No earlier data/);
  });
  const changeLine = (page: Element) => page.querySelector('[data-component="overview-quality"] .local-card-change')?.textContent ?? null;
  it.each([7, 15, 30, 90])('R12: a whole %i-day read says which days were read', async (days) => {
    harness.pages = { first: { rows: todays(3) } };
    const page = await draw('overview', `/overview?window=${days}d`);
    expect(harness.windows).toContain(`${days}d`);
    expect(changeLine(page)).toBe(`Not measured: only the last ${days} days were read`);
  });
  it('R12: a 7-day read that the server cut off says how many runs were read, not 7 days', async () => {
    harness.pages = { first: { rows: todays(3), cut: true } };
    expect(changeLine(await draw('overview', '/overview?window=7d'))).toBe('Not measured: only the newest 3 runs were read');
  });
  it.each([
    ['holds only today\'s runs', () => todays(3), 'No earlier data'],
    ['goes back to the first day of the window before', () => [...todays(3), older('a', '2026-12-18'), older('b', '2026-12-15')], 'Last 7 days: no change vs previous 7 days'],
  ])('R13: a server that ignores the window and %s has read every run', async (_name, rows, line) => {
    harness.pages = { first: { rows: rows(), ignoresWindow: true } };
    const page = await draw('overview', '/overview?window=7d');
    expect(harness.windows).toContain('7d');
    expect(changeLine(page)).toBe(line);
  });
  it('R13: a server that ignores the window and cuts its answer off has read the newest runs', async () => {
    harness.pages = { first: { rows: todays(3), cut: true, ignoresWindow: true } };
    expect(changeLine(await draw('overview', '/overview?window=7d'))).toBe('Not measured: only the newest 3 runs were read');
  });
  it('R13: an answer for another window than the one asked for is not called the asked days', async () => {
    harness.pages = { first: { rows: todays(3), names: '1d' } };
    expect(changeLine(await draw('overview', '/overview?window=7d'))).toBe('Not measured: only the newest 3 runs were read');
  });
  it.each([[true, 'No earlier data'], [false, 'Not measured: only the last 7 days were read']])(
    'R14: a refresh that fails keeps the line of the rows still shown (window ignored: %s)', async (ignoresWindow, line) => {
      harness.pages = { first: { rows: todays(3), ignoresWindow } };
      const page = await draw('overview', '/overview?window=7d');
      expect(changeLine(page)).toBe(line);
      const reads = harness.windows.length;
      harness.pages = { first: 'fails' };
      await act(async () => { requestLocalPageRefresh(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
      expect(harness.windows.length).toBeGreaterThan(reads);
      expect(changeLine(page)).toBe(line);
    });
  it('R16: a refresh that fails does not bring back the sample runs the page hides', async () => {
    const samples = ['2026-12-10', '2026-12-18'].map((day) => ({ ...older(`sample-${day}`, day), data_source: 'fixture', quality_gate_passed: false }));
    harness.pages = { first: { rows: [...todays(3), ...samples], ignoresWindow: true } };
    const page = await draw('overview', '/overview?window=7d');
    expect(changeLine(page)).toBe('No earlier data');
    harness.pages = { first: 'fails' };
    await act(async () => { requestLocalPageRefresh(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(changeLine(page)).toBe('No earlier data');
  });
  it('R17: a read that fails after the period was changed leaves no line of the period before', async () => {
    harness.pages = { first: { rows: todays(3) } };
    const page = await draw('overview', '/overview?window=7d');
    expect(changeLine(page)).toBe('Not measured: only the last 7 days were read');
    harness.pages = { first: 'fails' };
    await act(async () => { fireEvent.click(page.querySelector('.local-window-menu button')!); });
    await act(async () => { fireEvent.click(screen.getByRole('radio', { name: 'Last 15 days (UTC)' })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
    expect(harness.windows).toContain('15d');
    expect(changeLine(page)).toBeNull();
  });
  it('R15: a first read that fails has nothing to compare, and claims nothing about earlier runs', async () => {
    harness.pages = { first: 'fails' };
    expect(changeLine(await draw('overview', '/overview?window=7d'))).toBeNull();
  });
  it('R12: with no runs in the window the card shows its rate and no line', async () => {
    harness.pages = { first: { rows: [] } };
    const page = await draw('overview', '/overview?window=7d');
    expect(page.querySelector('[data-component="overview-quality"]')?.textContent).toContain('90.0%');
    expect(changeLine(page)).toBeNull();
  });
  it.each([1_000, 6_000])('R12: a window chosen on the page is named once its runs arrive, after %i ms', async (afterMs) => {
    harness.pages = { first: { rows: todays(3) } };
    const page = await draw('overview', '/overview');
    harness.pages = { first: { rows: todays(3), afterMs } };
    await act(async () => { fireEvent.click(page.querySelector('.local-window-menu button')!); });
    await act(async () => { fireEvent.click(screen.getByRole('radio', { name: /Last 7 days/ })); });
    expect(changeLine(page)).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(afterMs + 1_000); });
    expect(harness.windows).toContain('7d');
    expect(changeLine(page)).toBe('Not measured: only the last 7 days were read');
  });
  it('R12: while the runs of a newly chosen window load, the card shows no line', async () => {
    harness.pages = { first: { rows: todays(3) } };
    const page = await draw('overview', '/overview?window=7d');
    harness.pages = { first: 'never' };
    await act(async () => { fireEvent.click(page.querySelector('.local-window-menu button')!); });
    await act(async () => { fireEvent.click(screen.getByRole('radio', { name: /Last 30 days/ })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(harness.windows).toContain('30d');
    expect(changeLine(page)).toBeNull();
  });
  it('R12: a 7-day read that answers after the 5-second limit still says which days were read', async () => {
    harness.pages = { first: { rows: todays(3), afterMs: 6_000 } };
    const page = await draw('overview', '/overview?window=7d');
    expect(changeLine(page)).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(7_000); });
    expect(changeLine(page)).toBe('Not measured: only the last 7 days were read');
  });
  // A real 7-day read names no cursor; this one does only so that the loader has a limit to lose on the way to the figure.
  // As in R4, the load is let walk, so the rows hold an old run behind a gap and only the loader's limit tells.
  const gap = () => { harness.walk = true; harness.pages = { first: { rows: todays(3), next: 'c1' }, c1: { rows: [older('ancient', '2026-12-01')], next: 'c2' }, c2: 'fails' }; };
  it('R9: Overview\'s quality card and charts keep the limit', async () => {
    gap();
    const page = await draw('overview', '/overview?window=7d');
    expect(page.textContent).toContain('Not measured: only the newest 4 runs were read');
    expect(page.textContent).toContain(NOT_MEASURED_FULL_WINDOW);
  });
  it('R9: Usage\'s sparkline and trend keep the limit', async () => {
    gap();
    const page = await draw('usage', '/usage');
    const spark = () => page.querySelector('[data-cell="spark"]')!;
    expect(spark().innerHTML).toContain('13 days before the sample not covered');
    await act(async () => { fireEvent.click(screen.getByRole('tab', { name: /Quality over time/ })); });
    expect(page.querySelector('[data-quality-trend] [data-day="2026-12-20"]')?.getAttribute('data-state')).toBe('not-covered');
    expect(page.querySelector('[data-quality-trend] [data-day="2026-12-28"]')?.getAttribute('data-state')).toBe('value');
  });
});

describe('OMN-28687: the edges of the limit', () => {
  it('R10: the day the read stopped in is not "no runs" for a model it read no run of', () => {
    const rows = [...todays(2), { ...run('b', '2026-12-28T10:00:00.000Z'), model_name: 'model-b' }, run('a', '2026-12-27T23:30:00.000Z')];
    const day = (complete: boolean, name: string) => ({
      trend: qualityTrend(rows, 'model', 14, { complete }).find(series => series.name === name)!.days.find(entry => entry.day === '2026-12-27')!.state,
      spark: groupDecisions(rows, 'model', 14, { complete }).find(group => group.name === name)!.daily.find(entry => entry.day === '2026-12-27')!.runs,
    });
    expect(day(false, 'model-b')).toEqual({ trend: 'not-covered', spark: null });
    expect(day(false, 'model-a')).toEqual({ trend: 'value', spark: 1 });
    expect(day(true, 'model-b')).toEqual({ trend: 'no-runs', spark: 0 });
  });
  it('R11: a rewritten old run from Load more does not stand for the runs between', async () => {
    harness.pages = { first: { rows: todays(3), next: 'c1' }, c1: { rows: [run('x', '2026-12-28T13:00:00.000Z', '2026-10-01T10:00:00.000Z')], next: 'c2' } };
    const more = await loadMoreDecisions(source, await load({ maxPages: 0 }));
    const page = { ...answer([run('n1', '2026-12-28T13:30:00.000Z'), run('x', '2026-12-28T13:00:00.000Z', '2026-10-01T10:00:00.000Z'), run('n2', '2026-12-28T12:30:00.000Z')], 'c9'), topic: DECISIONS };
    expect(mergeNewestDecisions(more.snapshot, page)).toMatchObject({ truncated: true, nextCursor: 'c9', readBackTo: '2026-12-28T12:30:00.000Z' });
  });
  it('R11: pages that do meet stay one unbroken part, refresh after refresh', async () => {
    harness.pages = { first: { rows: todays(3), next: 'c1' } };
    const page = (rows: unknown[]) => ({ ...answer(rows, 'c9'), topic: DECISIONS });
    const one = mergeNewestDecisions(await load({ maxPages: 0 }), page([run('n1', '2026-12-28T12:10:00.000Z'), ...todays(1)]));
    const two = mergeNewestDecisions(one, page([run('n2', '2026-12-28T12:20:00.000Z'), run('n1', '2026-12-28T12:10:00.000Z')]));
    expect(two).toMatchObject({ truncated: true, nextCursor: 'c1', rowCount: 5, readBackTo: '2026-12-28T11:57:00.000Z' });
  });
});

describe('OMN-28687: Runs after older runs are loaded from the oldest end', () => {
  const rows = () => [...todays(3), older('ancient', '2026-10-01')];
  const readBackTo = '2026-12-28T11:57:00.000Z';

  it('R6: the window is not covered and the previous one is not compared', () => {
    expect(windowCoverage(toInsightRuns(rows()), SEVEN, NOW, false, readBackTo).covered).toBe(false);
    expect(compareWindow(rows(), NOW, 7, readBackTo).previousComplete).toBe(false);
    // Without the loader's limit the rows are one newest page, judged as before.
    expect(windowCoverage(toInsightRuns(rows()), SEVEN, NOW, false).covered).toBe(true);
  });
  it('R6: the drawn analysis says the window is not measured', () => {
    render(<InsightsWindowContext.Provider value={{ window: SEVEN, setWindow: () => undefined }}>
      <InsightsSection decisions={rows()} now={NOW} view="analysis" complete={false} olderLoaded readBackTo={readBackTo} />
    </InsightsWindowContext.Provider>);
    expect(screen.getAllByText(NOT_MEASURED_FULL_WINDOW).length).toBeGreaterThan(0);
  });
});

describe('OMN-28687: the answer says which window was applied', () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  const read = async (body: Record<string, unknown>) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ rows: [], row_count: 0, ...body }), { status: 200 })));
    const { HttpSnapshotSource } = await import('@/data-source/http-snapshot-source');
    return new HttpSnapshotSource({ baseUrl: 'http://projection.test' }).readSnapshot(METERING, { window: '7d' });
  };
  it('R13: the HTTP source keeps the window the projection API names, and adds none of its own', async () => {
    // The API's own words (omnimarket projection_read_page_window.window_body).
    expect((await read({ window: { requested: '7d', seconds: 604_800, rows_read: 0 } })).window).toBe('7d');
    expect(await read({})).not.toHaveProperty('window');
    expect(await read({ window: null })).not.toHaveProperty('window');
  });
});
