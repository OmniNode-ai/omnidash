// @vitest-environment jsdom
// OMN-27474 AC6 amended (2026-12-21): the hosted dashboard hid run steps and usage by model and day because nothing in
// the cloud wrote them (omninode_infra k8s/onex-dev at d2e605da). That stopped being true: dev runs the run-trace writer
// (omninode_infra AC33) and dev.dash served 10 run-trace.v1 rows at 2026-12-21T09:30Z while the Workflow page still
// showed no timeline; and the tenant-projection writer runs node_projection_usage_by_model_day, fed by the cloud
// orchestrator's usage calls (omnimarket #8237). Failure modes:
//   S1  a hosted run whose steps are served shows no timeline (the live defect);
//   S2  a hosted run whose steps cannot be read loses the prompt and answer card;
//   U1  the hosted Usage page still leaves out usage by model and day;
//   L1  the hosted page shows a section that describes this machine (alerts, local identity, access).
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { ReactNode } from 'react';
import { HostedReaderContext, hostedPage } from '@/hooks/useHostedDashboard';
import {
  CORRELATION_TRACE_TOPIC,
  DELEGATION_DECISIONS_TOPIC,
  RUN_TRACE_TOPIC,
  loadLocalPageConfig,
  type BoundProjectionSnapshot,
} from '@/layout/local-page-loader';
import { WorkflowRun } from '@/pages/LocalDashboardPage';

const RUN = '175e6ba3-0000-4000-8000-0000ae7baedf';
const component = loadLocalPageConfig('workflow').components[0]!;
const snap = (topic: string, rows: unknown[], extra: Partial<BoundProjectionSnapshot> = {}): BoundProjectionSnapshot => ({
  topic, rows, rowCount: rows.length, dataFreshness: 'fresh' as never, latestEventAt: null, readAt: '2026-12-21T09:30:00Z', ...extra,
});
const decision = { correlation_id: RUN, status: 'passed', model_name: 'example-vendor/example-model', task_type: 'summarization' };
const steps = [
  { correlation_id: RUN, step_sequence: 1, step_kind: 'routing_decision', outcome: 'succeeded', started_at: '2026-12-21T08:27:40Z', duration_ms: 3 },
  { correlation_id: RUN, step_sequence: 2, step_kind: 'provider_call', outcome: 'succeeded', started_at: '2026-12-21T08:27:41Z', duration_ms: 9620 },
];
const hosted = ({ children }: { children: ReactNode }) =>
  <HostedReaderContext.Provider value={async () => true}>{children}</HostedReaderContext.Provider>;

afterEach(() => cleanup());

// The page starts from the hostname guess (localhost under jsdom, so not hosted) and settles on the reader's answer a
// tick later. Each hosted assertion waits for that answer, so it reads the hosted render, not the first one.
const settleHosted = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

describe('OMN-27474 AC6 amended: the hosted dashboard shows the run steps and usage the cloud now records', () => {
  it('S1: a hosted run with served steps shows its run timeline', async () => {
    window.history.replaceState(null, '', '/workflow');
    render(<WorkflowRun component={component} requested={RUN} onOpen={() => {}} snapshots={[
      snap(DELEGATION_DECISIONS_TOPIC, [decision]),
      snap(RUN_TRACE_TOPIC, steps, { runId: RUN }),
      snap(CORRELATION_TRACE_TOPIC, [], { runId: RUN }),
    ]} />, { wrapper: hosted });
    await settleHosted();
    expect(screen.getByRole('region', { name: 'Run timeline' })).toBeInTheDocument();
  });

  it('S2: a hosted run whose steps cannot be read keeps the prompt and answer card, and no timeline', async () => {
    render(<WorkflowRun component={component} requested={RUN} onOpen={() => {}} snapshots={[
      snap(DELEGATION_DECISIONS_TOPIC, [decision]),
      snap(RUN_TRACE_TOPIC, [], { runId: RUN, failure: { kind: 'error', message: 'read failed' }, lastGoodAt: null }),
      snap(CORRELATION_TRACE_TOPIC, [], { runId: RUN }),
    ]} />, { wrapper: hosted });
    await settleHosted();
    expect(screen.getByRole('region', { name: 'Answer' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Run timeline' })).toBeNull();
  });

  it('U1: the hosted Usage page carries usage by model and day', () => {
    const ids = hostedPage(loadLocalPageConfig('usage'), true)?.components.map(c => c.component_id) ?? [];
    expect(ids).toContain('usage-by-model-day');
  });

  it('L1: sections that describe this machine stay out of the hosted page', () => {
    expect(hostedPage(loadLocalPageConfig('status'), true)?.components.map(c => c.component_id)).not.toContain('status-alerts');
    expect(hostedPage(loadLocalPageConfig('api-keys'), true)?.components.map(c => c.component_id)).toEqual([]);
  });
});
