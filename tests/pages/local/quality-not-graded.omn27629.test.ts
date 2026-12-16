// OMN-27629 item 4: a run that never reached a model (its provider key was refused, or it was refused before dispatch)
// has no answer to grade. Quality must not count it as a failed answer; it reads "Not graded".
//
// Failure modes, each with a test below:
//   N1  a provider-key failure (terminal_ok false, no verdict, cause auth_failed) is counted failed in the insight pass rate
//   N2  Runs' status for it reads "failed" instead of "Not graded"
//   N3  (control) a run that reached the model and failed (provider_error, timeout, a gate verdict of 0) still counts failed
//   N4  the rule over-reaches: a run with a served verdict, or one that ended ok, is made Not graded by its cause alone
import { describe, expect, it } from 'vitest';
import { toInsightRuns } from '@/pages/local/insights';
import { statusOf } from '@/pages/local/page-shared';

const at = '2026-12-15T08:00:00Z';
const run = (extra: Record<string, unknown>) => ({ written_at: at, created_at: at, ...extra });
const keyFailure = run({ terminal_ok: 0, quality_gate_passed: null, terminal_failure_cause: 'auth_failed' });

describe('OMN-27629: a run that never reached a model is not graded', () => {
  it('N1: the insight pass rate leaves it out instead of counting it failed', () => {
    expect(toInsightRuns([keyFailure])[0]?.status).toBeNull();
    expect(toInsightRuns([run({ terminal_ok: 0, quality_gate_passed: null, terminal_failure_cause: 'refused_before_dispatch' })])[0]?.status).toBeNull();
  });
  it('N2: Runs and Workflow read Not graded for it', () => {
    expect(statusOf(keyFailure)).toBe('Not graded');
  });
  it('N3 (control): a run that reached the model and failed is still failed', () => {
    for (const cause of ['provider_error', 'timeout', 'quality_gate_refused']) {
      const failed = run({ terminal_ok: 0, quality_gate_passed: null, terminal_failure_cause: cause });
      expect(toInsightRuns([failed])[0]?.status, cause).toBe('failed');
      expect(statusOf(failed), cause).toBe('failed');
    }
    expect(statusOf(run({ terminal_ok: 1, quality_gate_passed: 0 }))).toBe('failed');
  });
  it('N4: a served verdict, or a run that ended ok, keeps its verdict whatever its cause says', () => {
    expect(statusOf(run({ terminal_ok: 0, quality_gate_passed: 0, terminal_failure_cause: 'auth_failed' }))).toBe('failed');
    expect(statusOf(run({ terminal_ok: 1, quality_gate_passed: 1, terminal_failure_cause: 'auth_failed' }))).toBe('passed');
  });
});
