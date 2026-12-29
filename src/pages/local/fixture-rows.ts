import { DELEGATION_DECISIONS_TOPIC, RUN_DECISION_SNAPSHOT, type BoundProjectionSnapshot } from '@/layout/local-page-loader';

/**
 * OMN-27629 item 5: a row whose served data_source names anything but real data is fixture data (FR-2). A row with no
 * data_source, or a blank one, is not called a fixture.
 */
export function isFixtureRow(row: unknown): boolean {
  const source = row !== null && typeof row === 'object' ? (row as { data_source?: unknown }).data_source : undefined;
  return typeof source === 'string' && source !== '' && source !== 'real';
}

/** OMN-27817: a recorded experiment is a real model call, served apart from real traffic under this source only. */
export function isExperimentRow(row: unknown): boolean {
  return row !== null && typeof row === 'object' && (row as { data_source?: unknown }).data_source === 'experiment';
}

export type RunRecords = 'real' | 'experiments';

/** OMN-27817: which records an address asks for. Anything but `records=experiments` is real traffic. */
export function readRunRecords(search: string): RunRecords {
  return new URLSearchParams(search).get('records') === 'experiments' ? 'experiments' : 'real';
}

/**
 * The one place fixture runs leave the page. Every page reads the decisions list from these snapshots, so Overview, Runs,
 * Usage and the charts count the same real rows, and `hidden` is how many fixture runs the page can say it left out
 * (experiments are not fixtures and are never counted there). `records` picks real traffic or experiments (OMN-27817).
 * Only the named topics are filtered; every other topic comes back as it was. After a failed read the last good rows are
 * still on the page, so they are filtered too (OMN-28687).
 */
export function hideFixtureRuns(snapshots: readonly BoundProjectionSnapshot[], records: RunRecords = 'real'): { snapshots: BoundProjectionSnapshot[]; hidden: number } {
  let hidden = 0;
  const wanted = (row: unknown) => (records === 'experiments' ? isExperimentRow(row) : !isFixtureRow(row));
  const visible = snapshots.map((snapshot) => {
    // The one-run decision read (Workflow) is narrowed for experiments only, so no other source can be opted in there.
    const filtered = snapshot.topic === DELEGATION_DECISIONS_TOPIC || (records === 'experiments' && snapshot.topic === RUN_DECISION_SNAPSHOT);
    if (!filtered || !snapshot.rows?.some((row) => !wanted(row))) return snapshot;
    const rows = snapshot.rows.filter(wanted);
    if (snapshot.topic === DELEGATION_DECISIONS_TOPIC) {
      hidden += snapshot.rows.filter((row) => isFixtureRow(row) && !isExperimentRow(row)).length;
    }
    return { ...snapshot, rows, rowCount: rows.length };
  });
  return { snapshots: visible, hidden };
}
