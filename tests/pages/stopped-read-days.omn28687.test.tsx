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
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectionSnapshot, ProtocolSnapshotSource } from '@/data-source/protocol-snapshot-source';

const DECISIONS = 'onex.snapshot.projection.delegation.decisions.v1';
const METERING = 'onex.snapshot.projection.metering-summary.v1';
const NOW = Date.parse('2026-12-28T12:00:00Z');
const SEVEN = { kind: 'days', days: 7 } as const;

type Page = { rows: unknown[]; next?: string } | 'fails';
/** The first decisions page and the page behind each cursor, as the projection API serves them. */
const harness = vi.hoisted(() => ({ pages: {} as Record<string, unknown>, metering: [] as unknown[], walk: false }));

const answer = (rows: unknown[], next?: string): ProjectionSnapshot => ({
  rows, rowCount: rows.length, dataFreshness: 'fresh', latestEventAt: null, readAt: '2026-12-28T12:00:00Z',
  ...(next === undefined ? {} : { truncated: true, nextCursor: next }),
});
const readPage = async (topic: string, params?: Readonly<Record<string, string>>): Promise<ProjectionSnapshot> => {
  if (topic === METERING) return answer(harness.metering);
  if (topic !== DECISIONS) return answer([]);
  const page = harness.pages[params?.since ?? 'first'] as Page | undefined;
  if (page === undefined || page === 'fails') throw new Error(`Projection ${topic} failed: HTTP 503`);
  return answer(page.rows, page.next);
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
  fetchExposureCensus: async () => ({ rows: [DECISIONS, METERING].map(topic => ({ topic, reachability: 'reachable' })) }),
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

beforeEach(() => { harness.pages = {}; harness.metering = []; harness.walk = false; });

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
