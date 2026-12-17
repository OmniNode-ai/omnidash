// @vitest-environment jsdom
// OMN-27474 AC4 (spec revision 4, approved 2026-12-17): a cloud run's model call time shows, and Duration keeps its
// one meaning. A run answered in the cloud is stored by the canonical terminal, which records its model call time in
// delegation_latency_ms only (latency_ms stays empty) and records no whole-run time (execution_ms). On
// dev.dash.omninode.ai on 2026-12-17, 19 of 19 runs held delegation_latency_ms and 0 of 19 held latency_ms or
// execution_ms, so Model call time read "Not measured" on Workflow and Delegation Evidence for every run. On a local
// run the two columns are equal (1,711 of 1,711 local rows, read 2026-12-17).
//
// Failure modes, each with a test below:
//   M1  a cloud run's stored delegation_latency_ms is not shown as Model call time on Workflow;
//   M2  the model call time is shown under the Duration label, so Duration means two things;
//   M3  a run that serves latency_ms shows delegation_latency_ms instead (latency_ms is the column the page names);
//   M4  a served latency_ms of 0 is treated as missing and replaced: a measured zero is a figure;
//   M5  Delegation Evidence's recent runs and run detail still read latency_ms alone;
//   M6  the Workflow contract does not declare the column the page now reads.
import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Router } from 'wouter';
import { memoryLocation } from 'wouter/memory-location';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

type Serve = (topic: string) => { status: number; body: unknown };
const network: { serve: Serve } = { serve: () => ({ status: 200, body: { rows: [] } }) };

vi.mock('echarts-for-react/lib/core', () => ({ default: () => <div data-testid="served-chart" /> }));
vi.mock('@/theme', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useTheme: () => ({ theme: 'light', setTheme: () => {}, availableThemes: ['light', 'dark'] }),
}));
vi.mock('@/data-source/data-source-override', () => ({ resolveEffectiveDataSource: () => ({ mode: 'http' }) }));
vi.mock('@/data-source/projection-tenant', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveTenantFor: async () => ({ kind: 'unscoped' }),
}));
vi.mock('@/data-source/projection-base-url', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  projectionUrl: (topic: string, query?: string) => `/projection/${topic}${query ? `?${query}` : ''}`,
}));
vi.mock('@/data-source/authed-fetch', () => ({
  authedFetch: async (url: string) => {
    const topic = decodeURIComponent(url.split('/projection/')[1]?.split('?')[0] ?? '');
    const { status, body } = network.serve(topic);
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  },
}));

import { RunSummary } from './LocalDashboardPage';
import { DelegationEvidencePage } from './DelegationEvidencePage';

afterEach(() => cleanup());

// The cloud run 78daec6b read on dev.dash.omninode.ai at 2026-12-17 13:33Z: model call time 15636 ms, nothing else timed.
const cloudRun = (extra: Record<string, unknown> = {}) => ({
  correlation_id: '78daec6b-0000-4000-8000-000000000001', quality_gate_passed: 1, quality_gate_detail: 'completed',
  task_type: 'summarization', model_name: 'nvidia/nemotron-3.5-super-vl:free', cost_tier_name: 'tenant_overlay',
  latency_ms: null, delegation_latency_ms: 15636, execution_ms: null, queue_wait_ms: null,
  tokens_input: 400, tokens_output: 120, tokens_to_compliance: 520, created_at: '2026-12-16T16:29:00Z', ...extra,
});

function summaryFields(): Record<string, string> {
  const summary = screen.getByRole('region', { name: 'Run summary' });
  return Object.fromEntries(within(summary).getAllByRole('term').map((term) => [term.textContent ?? '', term.nextElementSibling?.textContent ?? '']));
}

describe('OMN-27474 AC4: a cloud run shows its model call time; Duration keeps one meaning', () => {
  it('M1, M2: Workflow shows a cloud run\'s delegation_latency_ms as Model call time, and its Duration as Not measured', () => {
    render(<RunSummary decision={cloudRun()} />);
    const shown = summaryFields();
    expect(shown['Model call time']).toBe('15.6 s');
    expect(shown.Duration).toBe('Not measured');
  });

  it('M3: a run that serves latency_ms shows latency_ms, not delegation_latency_ms', () => {
    render(<RunSummary decision={cloudRun({ latency_ms: 743, delegation_latency_ms: 900, execution_ms: 4788 })} />);
    const shown = summaryFields();
    expect(shown['Model call time']).toBe('743 ms');
    expect(shown.Duration).toBe('4.8 s');
  });

  it('M4: a served latency_ms of 0 is a figure, never replaced by delegation_latency_ms', () => {
    render(<RunSummary decision={cloudRun({ latency_ms: 0, delegation_latency_ms: 900 })} />);
    expect(summaryFields()['Model call time']).toBe('0 ms');
  });

  it('M5: Delegation Evidence shows a cloud run\'s model call time in recent runs and in the opened run', async () => {
    network.serve = (topic) => {
      if (topic.endsWith('delegation.decisions.v1')) return { status: 200, body: { rows: [cloudRun()] } };
      if (topic.endsWith('delegation.correlation-trace.v1')) return { status: 200, body: { rows: [cloudRun({ response_text: 'answer' })] } };
      return { status: 200, body: { rows: [] } };
    };
    const { hook, searchHook } = memoryLocation({ path: '/delegation-evidence' });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <Router hook={hook} searchHook={searchHook}><DelegationEvidencePage /></Router>
      </QueryClientProvider>,
    );
    for (let tick = 0; tick < 20; tick += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    const shownInTable = screen.getAllByText('15.6 s');
    expect(shownInTable.length).toBeGreaterThanOrEqual(1);
    const before = shownInTable.length;
    fireEvent.click(shownInTable[shownInTable.length - 1]!);
    for (let tick = 0; tick < 20; tick += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(screen.getAllByText('15.6 s').length).toBeGreaterThan(before);
  });

  it('M6: the Workflow contract declares delegation_latency_ms on the decisions read', () => {
    const contracts = JSON.parse(readFileSync('src/pages/local/workflow.contracts.yaml', 'utf8')) as {
      components: Array<{ data_bindings: Array<{ projection_topic: string; required_fields: string[] }> }>;
    };
    const binding = contracts.components.flatMap((c) => c.data_bindings).find((b) => b.projection_topic.endsWith('delegation.decisions.v1'));
    expect(binding?.required_fields).toContain('delegation_latency_ms');
  });
});
