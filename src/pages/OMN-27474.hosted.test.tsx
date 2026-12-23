// @vitest-environment jsdom
// OMN-27474 AC6 (spec revision 4, approved 2026-12-17): the hosted dashboard shows only what the cloud records, and
// does not talk about "this machine". On dev.dash.omninode.ai nothing writes the local environment, local alerts,
// usage by model and day or run trace projections (omninode_infra k8s/onex-dev at d2e605da327d deploys no writer for
// them), so their sections stood empty for every customer. The local dashboard keeps every section.
//
// Failure modes, each with a test below:
//   H1  the hosted page still carries a section nothing in the cloud writes, or the local page loses one;
//   H2  hosted Settings lacks a section the local one has, or its System status describes this machine (r7 AC34/AC35
//       amend AC6: tests/pages/hosted-settings.omn27474-r7.test.tsx covers both cloud sections);
//   H3  the Overview strip still reads "Runtime status not recorded" on the hosted dashboard;
//   H4  the sidebar is still named "Local" on the hosted dashboard: src/components/frame/Sidebar.omn27474-hosted.test.tsx;
//   H5  a cloud run's Duration reads a bare "Not measured" with no reason, or the local one gains the cloud's reason
//       (OMN-27474 AC40: the reason now depends on when the run was recorded: OMN-27474.cloud-run-labels.test.tsx L4, L5);
//   H6  the server's answer does not say whether the dashboard is hosted: tests/server/settings-hosted.omn27474.test.ts.
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

vi.mock('echarts-for-react/lib/core', () => ({ default: () => <div data-testid="served-chart" /> }));
vi.mock('@/theme', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useTheme: () => ({ theme: 'light', setTheme: () => {}, availableThemes: ['light', 'dark'] }),
}));
vi.mock('@/data-source/data-source-override', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveEffectiveDataSource: () => ({ mode: 'http' }),
}));
vi.mock('@/data-source/projection-tenant', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveTenantFor: async () => ({ kind: 'unscoped' }),
}));
vi.mock('@/data-source/authed-fetch', () => ({
  authedFetch: async () => new Response(JSON.stringify({ rows: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
}));

import { HostedReaderContext, hostedPage } from '@/hooks/useHostedDashboard';
import { loadLocalPageConfig } from '@/layout/local-page-loader';
import { OverviewStatusStrip } from '@/pages/local/page-overview';
import { RunSummary } from './LocalDashboardPage';
import { SettingsPage } from './SettingsPage';

const NOW = Date.parse('2026-12-17T12:00:00Z');
const as = (hosted: boolean) => function Hosted({ children }: { children: ReactNode }) {
  return <HostedReaderContext.Provider value={async () => hosted}>{children}</HostedReaderContext.Provider>;
};

beforeEach(() => window.history.replaceState(null, '', '/'));
afterEach(() => cleanup());

describe('OMN-27474 AC6: the hosted dashboard shows what the cloud records', () => {
  it('H1: the hosted page leaves out exactly the sections nothing in the cloud writes; the local page keeps them', () => {
    const ids = (page: ReturnType<typeof loadLocalPageConfig> | null) => page?.components.map(c => c.component_id) ?? [];
    for (const name of ['status', 'api-keys', 'usage', 'overview', 'runs', 'workflow'] as const) {
      const page = loadLocalPageConfig(name);
      expect(ids(hostedPage(page, false))).toEqual(ids(page));
    }
    // 2026-12-21: the cloud now writes usage by model and day (tenant-projection writer, omnimarket #8237), so the
    // hosted Usage page keeps every section: tests/pages/hosted-steps-usage.omn27474.test.tsx U1.
    expect(ids(hostedPage(loadLocalPageConfig('usage'), true))).toEqual(ids(loadLocalPageConfig('usage')));
    expect(ids(hostedPage(loadLocalPageConfig('status'), true))).toEqual(['status-environment']);
    expect(ids(hostedPage(loadLocalPageConfig('api-keys'), true))).toEqual([]);
    // The pages the cloud does fill keep every section.
    for (const name of ['overview', 'runs', 'workflow'] as const) {
      expect(ids(hostedPage(loadLocalPageConfig(name), true))).toEqual(ids(loadLocalPageConfig(name)));
    }
  });

  // r7 AC34/AC35 amend AC6: the hosted dashboard now has all four sections, and its System status is the cloud's.
  it.each([true, false])('H2: Settings on the hosted dashboard (%s) offers all four sections, System status never this machine\'s', async (hosted) => {
    window.history.replaceState(null, '', '/settings#system');
    const Wrapper = as(hosted);
    render(<Wrapper><SettingsPage navigationCache={{ context: null, snapshots: new Map() }} /></Wrapper>);
    const menu = screen.getByRole('navigation', { name: 'Settings sections' });
    const names = within(menu).getAllByRole('link').map(link => link.textContent?.replace(/^\d+/, ''));
    expect(names).toEqual(['Model providers', 'Access', 'Pricing and routing', 'System status']);
    const open = within(menu).getAllByRole('link').find(link => link.getAttribute('aria-current') === 'page');
    expect(open?.textContent).toContain('System status');
    const system = document.getElementById('settings-system-status')!;
    await waitFor(() => expect((system.textContent ?? '').includes('on this machine')).toBe(!hosted));
  });

  it.each([true, false])('H3: the Overview strip on the hosted dashboard (%s) names no runtime status', (hosted) => {
    const { container } = render(<OverviewStatusStrip env={null} decisions={[]} routing={null} now={NOW} hosted={hosted} />);
    expect((container.textContent ?? '').includes('Runtime status')).toBe(!hosted);
    // The run facts stay on both.
    expect(container.textContent).toContain('Last run');
  });

  it.each([true, false])('H5: a run with no whole-run time on the hosted dashboard (%s) says why', async (hosted) => {
    const Wrapper = as(hosted);
    const run = { correlation_id: 'run-cloud', quality_gate_passed: 1, quality_gate_detail: 'completed', task_type: 'summarization',
      model_name: 'nvidia/nemotron-3.5-super-vl:free', latency_ms: null, delegation_latency_ms: 15636, execution_ms: null };
    render(<Wrapper><RunSummary decision={run} /></Wrapper>);
    await act(async () => { await Promise.resolve(); });
    const summary = screen.getByRole('region', { name: 'Run summary' });
    const duration = within(summary).getAllByRole('term').find(term => term.textContent === 'Duration')!.nextElementSibling!;
    await waitFor(() => expect(duration.textContent).toBe(hosted
      ? 'Not measured: the cloud did not record this run\'s whole-run time.' : 'Not measured'));
    expect(duration.closest('[data-field-unavailable]')?.getAttribute('data-field-unavailable')).toBe('true');
  });
});
