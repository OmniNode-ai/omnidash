// OMN-27629 item 5: fixture runs are left out of every page's rows in one place, and the count left out is known, so
// Overview, Runs and Usage count the same rows and the page can say fixtures are hidden.
//
// Failure modes, each with a test below:
//   F1  a fixture run stays in the decisions rows a page counts (Runs and Usage 8, Overview 5)
//   F2  fixtures are dropped with no count, so the page cannot say they are hidden
//   F3  a real run is dropped: data_source real, missing or blank all stay
//   F4  another topic's rows that carry a data_source are filtered by mistake
//   F5  a failed read's snapshot, or one with no rows, is changed
import { describe, it, expect } from 'vitest';
import { DELEGATION_DECISIONS_TOPIC, METERING_SUMMARY_TOPIC, type BoundProjectionSnapshot } from '@/layout/local-page-loader';
import { hideFixtureRuns, isExperimentRow, isFixtureRow, selectRunSnapshots } from '@/pages/local/fixture-rows';

const snap = (topic: string, rows: unknown[], extra: Partial<BoundProjectionSnapshot> = {}): BoundProjectionSnapshot =>
  ({ topic, rows, rowCount: rows.length, dataFreshness: 'fresh', latestEventAt: null, readAt: '2026-12-15T17:40:00Z', ...extra }) as BoundProjectionSnapshot;
const runs = [
  ...Array.from({ length: 5 }, (_, i) => ({ correlation_id: `real-${i}`, data_source: 'real' })),
  ...Array.from({ length: 3 }, (_, i) => ({ correlation_id: `fx-${i}`, data_source: 'fixture' })),
];

describe('hideFixtureRuns', () => {
  it('F1, F2: the decisions rows are the real runs, and the hidden count is served beside them', () => {
    const { snapshots, hidden } = hideFixtureRuns([snap(DELEGATION_DECISIONS_TOPIC, runs)]);
    expect(snapshots[0]!.rows).toHaveLength(5);
    expect(snapshots[0]!.rowCount).toBe(5);
    expect(hidden).toBe(3);
  });
  it('F3: real, missing and blank data_source stay', () => {
    const rows = [{ correlation_id: 'a', data_source: 'real' }, { correlation_id: 'b' }, { correlation_id: 'c', data_source: '' }, { correlation_id: 'd', data_source: null }];
    const { snapshots, hidden } = hideFixtureRuns([snap(DELEGATION_DECISIONS_TOPIC, rows)]);
    expect(snapshots[0]!.rows).toHaveLength(4);
    expect(hidden).toBe(0);
    expect(isFixtureRow({ data_source: 'seeded' })).toBe(true);
  });
  it('F4: another topic keeps every row', () => {
    const other = snap(METERING_SUMMARY_TOPIC, [{ data_source: 'fixture' }]);
    const { snapshots, hidden } = hideFixtureRuns([other]);
    expect(snapshots[0]).toBe(other);
    expect(hidden).toBe(0);
  });
  it('F5: a failed read and an empty one come back as they were', () => {
    const failed = snap(DELEGATION_DECISIONS_TOPIC, [], { failure: { kind: 'error', message: 'x' } });
    const empty = snap(DELEGATION_DECISIONS_TOPIC, []);
    const { snapshots, hidden } = hideFixtureRuns([failed, empty]);
    expect(snapshots).toEqual([failed, empty]);
    expect(hidden).toBe(0);
  });
});

describe('selectRunSnapshots', () => {
  const experiment = { correlation_id: 'trial-1', data_source: 'experiment' };
  const real = { correlation_id: 'run-1', data_source: 'real' };

  it('keeps experiment calls out of the default list and the hidden fixture count', () => {
    const mixed = snap(DELEGATION_DECISIONS_TOPIC, [experiment, real, ...runs.slice(5)]);
    expect(hideFixtureRuns([mixed])).toEqual({ snapshots: [{ ...mixed, rows: [real], rowCount: 1 }], hidden: 3 });
    expect(isExperimentRow(experiment)).toBe(true);
    expect(isFixtureRow(experiment)).toBe(false);
    expect(selectRunSnapshots([mixed], 'experiment')).toEqual({
      snapshots: [{ ...mixed, rows: [experiment], rowCount: 1 }], real: 1, experiments: 1, hidden: 3,
    });
    expect(mixed.rows).toHaveLength(5);
  });

  it('uses only the served marker, never a name or a lookalike, and preserves order', () => {
    const legacy = { correlation_id: 'experiment', task_type: 'experiment' };
    const unknown = ['fixture', 'seeded', 'synthetic', 'Experiment', 'experiment ', 1].map(data_source => ({ data_source }));
    const second = { ...experiment, correlation_id: 'trial-2' };
    const mixed = snap(DELEGATION_DECISIONS_TOPIC, [legacy, experiment, ...unknown, real, second]);
    expect(selectRunSnapshots([mixed], 'experiment').snapshots[0]!.rows).toEqual([experiment, second]);
    expect(selectRunSnapshots([mixed], 'real').snapshots[0]!.rows).toEqual([legacy, real]);
    for (const row of unknown) expect(isExperimentRow(row)).toBe(false);
  });

  it('preserves the cursor on a page without matches and leaves per-run and metering reads alone', () => {
    const first = snap(DELEGATION_DECISIONS_TOPIC, [real], { truncated: true, nextCursor: 'next' });
    const own = snap(`${DELEGATION_DECISIONS_TOPIC}#run`, [real], { runId: real.correlation_id });
    const metering = snap(METERING_SUMMARY_TOPIC, [real]);
    const { snapshots, experiments, real: count } = selectRunSnapshots([first, own, metering], 'experiment');
    expect(snapshots[0]).toEqual({ ...first, rows: [], rowCount: 0 });
    expect(snapshots[1]).toBe(own);
    expect(snapshots[2]).toBe(metering);
    expect([experiments, count]).toEqual([0, 1]);
  });

  it('keeps the failure and the time of the last good read without revealing the other scope', () => {
    const failed = snap(DELEGATION_DECISIONS_TOPIC, [], { failure: { kind: 'timeout', message: 'late' } });
    const stale = snap(DELEGATION_DECISIONS_TOPIC, [experiment, real], { failure: failed.failure, lastGoodAt: failed.readAt });
    expect(selectRunSnapshots([failed], 'experiment').snapshots[0]).toBe(failed);
    expect(selectRunSnapshots([stale], 'experiment').snapshots[0]).toEqual({ ...stale, rows: [experiment], rowCount: 1 });
    expect(hideFixtureRuns([stale]).snapshots[0]).toEqual({ ...stale, rows: [real], rowCount: 1 });
  });
});
