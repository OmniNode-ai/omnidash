import { runSource, type RunScope } from '@/contracts/run-source';
import { DELEGATION_DECISIONS_TOPIC, RUN_DECISION_SNAPSHOT, type BoundProjectionSnapshot } from '@/layout/local-page-loader';

export function isFixtureRow(row: unknown): boolean {
  return runSource(row) === 'fixture';
}

export function isExperimentRow(row: unknown): boolean {
  return runSource(row) === 'experiment';
}

/**
 * Count both kinds of recorded calls before selecting the visible list. Keep the original cursor even when
 * the selected page is empty. A failed refresh can carry last-good rows, which need the same selection.
 */
export function selectRunSnapshots(snapshots: readonly BoundProjectionSnapshot[], scope: RunScope) {
  let hidden = 0;
  let experiments = 0;
  let real = 0;
  const visible = snapshots.map((snapshot) => {
    if (snapshot.topic !== DELEGATION_DECISIONS_TOPIC || !snapshot.rows?.length) return snapshot;
    const rows = snapshot.rows.filter((row) => {
      const source = runSource(row);
      if (source === 'fixture') hidden++;
      else if (source === 'experiment') experiments++;
      else real++;
      return source === scope;
    });
    return rows.length === snapshot.rows.length ? snapshot : { ...snapshot, rows, rowCount: rows.length };
  });
  return { snapshots: visible, hidden, experiments, real };
}

/** Overview, Usage and the default Runs list count the same real decisions. */
export function hideFixtureRuns(snapshots: readonly BoundProjectionSnapshot[]): { snapshots: BoundProjectionSnapshot[]; hidden: number } {
  const { snapshots: visible, hidden } = selectRunSnapshots(snapshots, 'real');
  return { snapshots: visible, hidden };
}

/** A pasted id may be absent from the newest page. Prefer its exact decision, checking both ids. */
export function workflowScope(snapshots: readonly BoundProjectionSnapshot[], id: string | null): RunScope {
  if (!id) return 'real';
  const matches = (row: unknown) => row !== null && typeof row === 'object'
    && 'correlation_id' in row && row.correlation_id === id;
  const exact = snapshots.find(read => read.topic === RUN_DECISION_SNAPSHOT && read.runId === id);
  const decision = exact?.rows.find(matches)
    ?? snapshots.find(read => read.topic === DELEGATION_DECISIONS_TOPIC)?.rows.find(matches);
  return isExperimentRow(decision) ? 'experiment' : 'real';
}
