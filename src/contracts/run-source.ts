export type RunScope = 'real' | 'experiment';

/** Legacy decisions have no marker. Only the explicit experiment marker opts a run into that view. */
export function runSource(row: unknown): RunScope | 'fixture' {
  const source = row !== null && typeof row === 'object' ? (row as { data_source?: unknown }).data_source : undefined;
  if (source === 'experiment') return 'experiment';
  if (source === undefined || source === null || source === '' || source === 'real') return 'real';
  return 'fixture';
}
