/**
 * OMN-27474 AC22: a run whose spend is unknown shows its cost as Not measured, never $0.00.
 *
 * dev.dash (read live 2026-12-18T13:20Z): 12 of 19 cloud runs are served cost_usd "0.0" (the catalogue price of a
 * ':free' model on a metered BYOK route) with savings_measurement 'unknown_spend', and the stale delegation.savings.v1
 * view serves their sessions local_cost_usd 0. The Runs table and the Delegation Evidence selected-run card showed
 * "$0.00" beside "Not measured: cost not recorded". decision-analysis.ts servedCostOf already holds the rule.
 *
 * Failure modes:
 * - F1 Runs: an unknown-spend run served cost_usd "0.0" reads $0.00;
 * - F2 Runs: an unknown-spend run whose session serves local_cost_usd 0 reads $0.00 (the session wins today);
 * - F3 Evidence: the selected-run card reads $0.00 for an unknown-spend run;
 * - F4 (guard) a measured free run keeps its muted $0.00;
 * - F5 (guard) a measured priced run keeps its figure, and a run with no decision row keeps the trace's figure.
 */
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { costOf, CostCell } from '@/pages/local/page-shared';
import { selectedRunCost } from '@/pages/DelegationEvidencePage';

afterEach(cleanup);

const cloudRun = { correlation_id: 'c1', cost_usd: '0.0', savings_measurement: 'unknown_spend', cost_tier_name: 'tenant_overlay' };
const freeLocal = { correlation_id: 'l1', cost_usd: '0.0', savings_measurement: 'measured', cost_tier_name: 'local' };
const priced = { correlation_id: 'p1', cost_usd: '0.0123', savings_measurement: 'measured', cost_tier_name: 'cheap_frontier' };

const cellText = (session: Record<string, unknown> | undefined, run: Record<string, unknown>) => {
  const { container } = render(<CostCell session={session} run={run} />);
  return { text: container.textContent, muted: container.querySelector('.local-cost-free') !== null };
};

describe('OMN-27474 AC22: unknown spend is never $0.00', () => {
  it('F1: Runs reads Not measured for an unknown-spend run served cost_usd 0.0', () => {
    expect(costOf(undefined, cloudRun)).toBe('Not measured');
    expect(cellText(undefined, cloudRun)).toEqual({ text: 'Not measured', muted: false });
  });

  it('F2: a served session cost of 0 does not make an unknown-spend run $0.00', () => {
    const session = { session_id: 'c1', local_cost_usd: 0 };
    expect(costOf(session, cloudRun)).toBe('Not measured');
    expect(cellText(session, cloudRun)).toEqual({ text: 'Not measured', muted: false });
  });

  it('F3: the Evidence selected-run card reads Not measured for an unknown-spend run', () => {
    const { container } = render(<>{selectedRunCost('0.0', cloudRun)}</>);
    expect(container.textContent).toBe('Not measured');
    expect(container.querySelector('.local-cost-free')).toBeNull();
  });

  it('F4: a measured free run keeps its muted $0.00 in both places', () => {
    expect(cellText(undefined, freeLocal)).toEqual({ text: '$0.00', muted: true });
    const { container } = render(<>{selectedRunCost('0.0', freeLocal)}</>);
    expect(container.textContent).toBe('$0.00');
    expect(container.querySelector('.local-cost-free')).not.toBeNull();
  });

  it('F5: a priced run keeps its figure, and no decision row keeps the trace figure', () => {
    expect(costOf(undefined, priced)).toBe('$0.0123');
    const { container } = render(<>{selectedRunCost('0.0123', priced)}</>);
    expect(container.textContent).toBe('$0.0123');
    cleanup();
    const bare = render(<>{selectedRunCost('0.0', undefined)}</>);
    expect(bare.container.textContent).toBe('$0.00');
  });
});
