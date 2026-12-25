import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { DataSourceTestProvider } from '@/test-utils/dataSourceTestProvider';
import { TOPICS } from '@shared/types/topics';
import type { ProtocolSnapshotSource } from '@/data-source';
import { buildDelegationModelRouting } from '@/storybook/fixtures/delegation-routing';
import { useDelegationEvidenceSnapshot } from './useDelegationEvidenceSnapshot';
import type { DelegationDecisionProjectionRow, DelegationRun } from './delegation-control-plane.types';

/** OMN-21607: a run whose answer failed its acceptance check never reads passed, and keeps that check's reason. */
const REASON = 'TASK_MISMATCH: answer is missing the requested summary';

function decision(patch: Partial<DelegationDecisionProjectionRow>): DelegationDecisionProjectionRow {
  return { id: 1, correlation_id: 'corr-21607', created_at: '2026-12-20T10:00:00Z', ...patch };
}

async function runFor(
  decisions: DelegationDecisionProjectionRow[],
  traceVerdict?: boolean,
): Promise<DelegationRun> {
  const routing = buildDelegationModelRouting({ provisioned: true });
  const traces = traceVerdict === undefined
    ? []
    : [{ id: 't1', correlation_id: 'corr-21607', task_type: 'summarization', model_name: 'test-model', quality_gate_passed: traceVerdict, created_at: '2026-12-20T10:00:00Z' }];
  const rows: Record<string, unknown[]> = {
    [TOPICS.delegationDecisions]: decisions,
    [TOPICS.delegationModelRouting]: [{ ...routing, decision_traces: traces }],
  };
  const source: ProtocolSnapshotSource = {
    async *readAll(topic: string) {
      yield* rows[topic] ?? [];
    },
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { result } = renderHook(() => useDelegationEvidenceSnapshot(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <DataSourceTestProvider client={client} source={source}>{children}</DataSourceTestProvider>
    ),
  });
  await waitFor(() => expect(result.current.isLoading).toBe(false));
  const run = result.current.runs.find((candidate) => candidate.correlationId === 'corr-21607');
  if (!run) throw new Error('run not built');
  return run;
}

describe('useDelegationEvidenceSnapshot verdicts (OMN-21607)', () => {
  it('reads failed, with the reason, when the decision row failed and the routing trace says passed', async () => {
    const run = await runFor([decision({ quality_gate_passed: false, quality_gate_detail: REASON })], true);
    expect(run.status).toBe('failed');
    expect(run.qualityGateDetail).toBe(REASON);
  });

  it('takes the decision row over a routing trace that says failed', async () => {
    const run = await runFor([decision({ quality_gate_passed: true })], false);
    expect(run.status).toBe('passed');
  });

  it('takes the newest decision row of one correlation, whatever order they are served in', async () => {
    const older = decision({ id: 1, quality_gate_passed: true, quality_gate_detail: 'all checks passed' });
    const newer = decision({ id: 2, quality_gate_passed: 0, quality_gate_detail: REASON, created_at: '2026-12-20T10:01:00Z' });
    for (const rows of [[older, newer], [newer, older]]) {
      const run = await runFor(rows);
      expect(run.status).toBe('failed');
      expect(run.qualityGateDetail).toBe(REASON);
    }
  });

  it('reads a row with no served verdict as projected, not failed', async () => {
    const run = await runFor([decision({ quality_gate_passed: null })]);
    expect(run.status).toBe('projected');
  });
});
