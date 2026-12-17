// @vitest-environment jsdom
// OMN-27474 AC7 (spec revision 4, approved 2026-12-17): Overview's Savings card, Usage's Saved tile and Delegation
// Evidence's savings show one figure for the same window, all read from the metering summary's all-time row. The
// omnimarket half (the savings view and model-routing count free and local runs as the headline does) is
// tests/unit/projection/test_free_runs_three_counts_agree_omn27474.py in omnimarket.
//
// Failure modes, each with a test below:
//   S1  one of the three pages reads its savings from another source, so the figures part for the same store;
//   S2  the comparison cannot fail: a page fed a different row must read differently (positive control).
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Router } from 'wouter';
import { memoryLocation } from 'wouter/memory-location';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const network: { rows: unknown[] } = { rows: [] };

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
vi.mock('@/data-source/projection-base-url', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  projectionUrl: (topic: string, query?: string) => `/projection/${topic}${query ? `?${query}` : ''}`,
}));
vi.mock('@/data-source/authed-fetch', () => ({
  authedFetch: async (url: string) => {
    const topic = decodeURIComponent(url.split('/projection/')[1]?.split('?')[0] ?? '');
    const rows = topic.endsWith('metering-summary.v1') ? network.rows : [];
    return new Response(JSON.stringify({ rows }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  },
}));

import { loadLocalPageConfig } from '@/layout/local-page-loader';
import { MeteringTotalCard } from '@/pages/LocalDashboardPage';
import { UsageKpis } from '@/pages/local/page-headline';
import { DelegationEvidencePage } from './DelegationEvidencePage';

afterEach(() => cleanup());

const NOW = Date.parse('2026-12-17T12:00:00Z');
// A store of free and local runs after AC2: spend $0, every run measured, the saving at the baseline price.
const row = (savings: string) => ({
  window_kind: 'all', window_start: '', as_of: '2026-12-17T11:00:00Z', baseline_model: 'claude-sonnet-5-5',
  pricing_manifest_version: '1.0.0', baseline_state: 'resolved', runs_total: '19', runs_measured: '19',
  runs_unknown_tokens: '0', runs_unknown_spend: '0', tokens_in: '7600', tokens_out: '2280', spend_usd: '0', savings_usd: savings,
});

function overview(rows: unknown[]): string {
  const page = loadLocalPageConfig('overview');
  const component = page.components.find(c => c.component_id === 'overview-savings')!;
  const config = page.dashboard.widgets.find(w => w.data_source === 'overview-savings')!.config;
  const { container, unmount } = render(<MeteringTotalCard component={component}
    config={config as Parameters<typeof MeteringTotalCard>[0]['config']} rows={rows} window="all" now={NOW} />);
  const text = container.textContent ?? '';
  unmount();
  return text;
}

function usage(rows: unknown[]): string {
  const { container, unmount } = render(<UsageKpis rows={rows} />);
  const saved = [...container.querySelectorAll('*')].find(node => node.textContent?.trim().startsWith('Saved')
    && node.children.length > 0)?.textContent ?? container.textContent ?? '';
  unmount();
  return saved;
}

async function evidence(rows: unknown[]): Promise<string> {
  network.rows = rows;
  const { hook, searchHook } = memoryLocation({ path: '/delegation-evidence' });
  const { container, unmount } = render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Router hook={hook} searchHook={searchHook}><DelegationEvidencePage /></Router>
    </QueryClientProvider>,
  );
  for (let tick = 0; tick < 20; tick += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  const text = container.textContent ?? '';
  unmount();
  return text;
}

describe('OMN-27474 AC7: the three Savings figures agree', () => {
  it('S1: Overview, Usage and Delegation Evidence show the same saving for one metering row', async () => {
    const rows = [row('12.34')];
    expect(overview(rows)).toContain('$12.34');
    expect(usage(rows)).toContain('$12.34');
    expect(await evidence(rows)).toContain('$12.34');
  });

  it('S2: positive control: a page fed another row reads another figure, so S1 can fail', async () => {
    expect(overview([row('56.78')])).not.toContain('$12.34');
    expect(usage([row('56.78')])).not.toContain('$12.34');
    expect(await evidence([row('56.78')])).not.toContain('$12.34');
  });
});
