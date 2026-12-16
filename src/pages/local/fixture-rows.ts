import { DELEGATION_DECISIONS_TOPIC, type BoundProjectionSnapshot } from '@/layout/local-page-loader';

/**
 * OMN-27629 item 5: a row whose served data_source names anything but real data is fixture data (FR-2). A row with no
 * data_source, or a blank one, is not called a fixture.
 */
export function isFixtureRow(row: unknown): boolean {
  const source = row !== null && typeof row === 'object' ? (row as { data_source?: unknown }).data_source : undefined;
  return typeof source === 'string' && source !== '' && source !== 'real';
}

/**
 * The one place fixture runs leave the page. Every page reads the decisions list from these snapshots, so Overview, Runs,
 * Usage and the charts count the same real rows, and `hidden` is how many fixture runs the page can say it left out.
 * Only the decisions list is filtered; a failed read and every other topic come back as they were.
 */
export function hideFixtureRuns(snapshots: readonly BoundProjectionSnapshot[]): { snapshots: BoundProjectionSnapshot[]; hidden: number } {
  let hidden = 0;
  const visible = snapshots.map((snapshot) => {
    if (snapshot.topic !== DELEGATION_DECISIONS_TOPIC || snapshot.failure || !snapshot.rows?.some(isFixtureRow)) return snapshot;
    const rows = snapshot.rows.filter((row) => !isFixtureRow(row));
    hidden += snapshot.rows.length - rows.length;
    return { ...snapshot, rows, rowCount: rows.length };
  });
  return { snapshots: visible, hidden };
}
