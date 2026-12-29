/**
 * OMN-27629 item 5: a row whose served data_source names anything but real data is fixture data (FR-2). A row with no
 * data_source, or a blank one, is not called a fixture. Kept apart from the pages, so the loader reads the same rule.
 */
export function isFixtureRow(row: unknown): boolean {
  const source = row !== null && typeof row === 'object' ? (row as { data_source?: unknown }).data_source : undefined;
  return typeof source === 'string' && source !== '' && source !== 'real';
}
