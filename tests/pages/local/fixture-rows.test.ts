// OMN-27629 item 5: fixture runs are left out of every page's rows in one place, and the count left out is known, so
// Overview, Runs and Usage count the same rows and the page can say fixtures are hidden.
//
// Failure modes, each with a test below:
//   F1  a fixture run stays in the decisions rows a page counts (Runs and Usage 8, Overview 5)
//   F2  fixtures are dropped with no count, so the page cannot say they are hidden
//   F3  a real run is dropped: data_source real, missing or blank all stay (only a served non-real source is a fixture)
//   F4  another topic's rows that carry a data_source are filtered by mistake
//   F5  a failed read's snapshot, or one with no rows, is changed
import { describe, it, expect } from 'vitest';
import { DELEGATION_DECISIONS_TOPIC, METERING_SUMMARY_TOPIC, type BoundProjectionSnapshot } from '@/layout/local-page-loader';
import { hideFixtureRuns, isFixtureRow } from '@/pages/local/fixture-rows';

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
