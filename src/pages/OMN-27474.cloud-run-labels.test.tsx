// @vitest-environment jsdom
// OMN-27474 AC40: a cloud run's Workflow page says plainly what the cloud records about it.
//
// Read on dev.dash.omninode.ai 2026-12-22 (run c9feea41-83ad-4344-8a87-fa2d247cbe0a and the runs before it):
//   * a cloud request names no model (onex cloud delegate takes none), so Requested model read "Not recorded", which
//     reads as lost data; the route chose the model from the customer's own model list;
//   * a cloud run's routing step now names the models its route chose from (omnimarket, OMN-27474 AC39), and those are
//     model ids, which the tier-name label turned into "Deepseek/deepseek v4 flash";
//   * Duration on every cloud run without it said "the cloud does not record the whole-run time yet", which stopped
//     being true when dev first ran the cloud run timing (omninode_infra 7ad5bd6f, 2026-12-21T03:46:15Z). Runs since
//     then show it (6.7 s on c9feea41); runs before it never carried it.
//
// Failure modes, each with a test below:
//   L1  a hosted run with no requested model reads "Not recorded" instead of saying the route chose the model;
//   L2  the local dashboard gains the cloud wording, or a requested model that is served is replaced;
//   L3  a model id among the candidates is reworded as if it were a tier name, or a tier name loses its words;
//   L4  a cloud run from before the timing reached dev says the cloud does not record it, or gives no reason;
//   L5  a later cloud run with no whole-run time is told it was recorded before the timing existed;
//   L6  a served duration is replaced by any of these sentences;
//   L7  the Runs page Routing table still says "Not recorded" for a hosted run's requested model, or marks a run
//       that named no model as Rerouted (review of omnidash#578).
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

vi.mock('echarts-for-react/lib/core', () => ({ default: () => <div data-testid="served-chart" /> }));
vi.mock('@/theme', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useTheme: () => ({ theme: 'light', setTheme: () => {}, availableThemes: ['light', 'dark'] }),
}));

import { CLOUD_RUN_TIMING_SINCE, durationText } from '@/contracts/run-duration';
import { HostedReaderContext } from '@/hooks/useHostedDashboard';
import { RunSummary, RunTimeline } from '@/pages/local/page-workflow';
import { candidateLabel, requestedModelText } from '@/pages/local/plain-text';
import { routesOf } from '@/pages/local/decision-analysis';

afterEach(() => cleanup());
const as = (hosted: boolean) => function Hosted({ children }: { children: ReactNode }) {
  return <HostedReaderContext.Provider value={async () => hosted}>{children}</HostedReaderContext.Provider>;
};

const CLOUD_RUN = {
  correlation_id: 'c9feea41-83ad-4344-8a87-fa2d247cbe0a', quality_gate_passed: 1, quality_gate_detail: 'completed',
  task_type: 'document', model_name: 'example-vendor/served-model', cost_tier_name: 'tenant_overlay',
  requested_model: null, latency_ms: null, delegation_latency_ms: 6479, execution_ms: 6700,
  created_at: '2026-12-22T15:41:02Z',
};

async function summaryFact(run: Record<string, unknown>, hosted: boolean, term: string): Promise<Element> {
  const Wrapper = as(hosted);
  render(<Wrapper><RunSummary decision={run} /></Wrapper>);
  await act(async () => { await Promise.resolve(); });
  const summary = screen.getByRole('region', { name: 'Run summary' });
  return within(summary).getAllByRole('term').find(t => t.textContent === term)!.nextElementSibling!;
}

describe('OMN-27474 AC40: requested model on a cloud run', () => {
  it('L1: a hosted run with no requested model says its route chose one from the model list', async () => {
    const fact = await summaryFact(CLOUD_RUN, true, 'Requested model');
    await waitFor(() => expect(fact.textContent).toBe('None chosen, routed from your model list'));
  });

  it('L1: a hosted run on another route with no requested model says none was chosen', () => {
    expect(requestedModelText(null, true, 'cheap_cloud')).toBe('None chosen');
  });

  it('L2: the local dashboard keeps Not recorded, and a served requested model shows as served', async () => {
    const fact = await summaryFact(CLOUD_RUN, false, 'Requested model');
    await waitFor(() => expect(fact.textContent).toBe('Not recorded'));
    expect(requestedModelText('example-vendor/second-model', true, 'tenant_overlay')).toBe('example-vendor/second-model');
    expect(requestedModelText('example-vendor/second-model', false, 'local')).toBe('example-vendor/second-model');
  });
});

describe('OMN-27474 AC40: the models a cloud route chose from', () => {
  it('L3: model ids read verbatim and tier names read as words, in the served order', () => {
    expect(['example-vendor/served-model', 'example-model-mini', 'local', 'cheap_frontier'].map(candidateLabel))
      .toEqual(['example-vendor/served-model', 'example-model-mini', 'Local', 'Cheap frontier']);
  });

  it('L3: the routing step of a cloud run lists its key models as served', () => {
    const steps = [{ step_sequence: 2, step_kind: 'routing_decision', outcome: 'ok', started_at: '2026-12-22T15:41:02Z',
      duration_ms: 3, reason: 'tenant overlay', confidence: 1, model_id: 'example-vendor/served-model',
      candidates: ['example-vendor/served-model', 'example-vendor/second-model'] }];
    const { container } = render(<RunTimeline steps={steps} />);
    expect(container.textContent).toContain('example-vendor/served-model, example-vendor/second-model');
    expect(container.textContent).not.toContain('Example-vendor/served');
  });
});

describe('OMN-27474 AC40: Duration on a cloud run', () => {
  const before = '2026-12-20T09:12:00Z';
  const after = '2026-12-22T15:41:02Z';

  it('L4: a cloud run from before the timing reached dev says so', () => {
    expect(Date.parse(before)).toBeLessThan(Date.parse(CLOUD_RUN_TIMING_SINCE));
    expect(durationText('Not measured', null, true, before))
      .toBe('Not measured: recorded before the cloud kept the whole-run time.');
  });

  it('L4: the run summary of such a run shows that reason', async () => {
    const fact = await summaryFact({ ...CLOUD_RUN, execution_ms: null, created_at: before }, true, 'Duration');
    await waitFor(() => expect(fact.textContent).toBe('Not measured: recorded before the cloud kept the whole-run time.'));
  });

  it('L5: a later cloud run, or one with no recorded time, is not told it predates the timing', () => {
    for (const at of [after, null, 'not a date']) {
      const text = durationText('Not measured', null, true, at);
      expect(text).toBe('Not measured: the cloud did not record this run\'s whole-run time.');
    }
  });

  it('L6: a served duration is shown, hosted or local, before or after', () => {
    for (const hosted of [true, false]) {
      for (const at of [before, after]) expect(durationText('6.7 s', 6700, hosted, at)).toBe('6.7 s');
    }
    expect(durationText('Not measured', null, false, before)).toBe('Not measured');
  });
});

describe('OMN-27474 AC40 L7: the Routing table reads like the rest of the Runs page', () => {
  const routed = (requested: string | null, tier: string) => ({
    correlation_id: 'c9feea41-83ad-4344-8a87-fa2d247cbe0a', requested_model: requested, model_name: 'example-vendor/served-model',
    cost_tier_name: tier, backend_id: 'openrouter', finish_reason: 'stop', escalation_count: 0, execution_ms: 6700,
  });

  it('L7: a hosted run that named no model reads as the run details do, and is not marked Rerouted', () => {
    const [own] = routesOf([routed(null, 'tenant_overlay')], true);
    expect(own.requested).toBe(requestedModelText(null, true, 'tenant_overlay'));
    expect(own.requested).toBe('None chosen, routed from your model list');
    expect(own.requestedRecorded).toBe(false);
    const [other] = routesOf([routed(null, 'cheap_frontier')], true);
    expect(other.requested).toBe('None chosen');
  });

  it('L7: local keeps Not recorded, and a named model that differs from the served one is still Rerouted', () => {
    const [local] = routesOf([routed(null, 'local')]);
    expect(local.requested).toBe('Not recorded');
    expect(local.requestedRecorded).toBe(false);
    const [asked] = routesOf([routed('example-vendor/second-model', 'tenant_overlay')], true);
    expect(asked.requested).toBe('example-vendor/second-model');
    expect(asked.requestedRecorded).toBe(true);
  });
});
