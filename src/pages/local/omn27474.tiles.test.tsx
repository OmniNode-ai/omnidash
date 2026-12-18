// @vitest-environment jsdom
// OMN-27474 AC2: the Saved and Measured tiles show a figure for a run answered locally, and for an unpriced paid run a
// one-sentence reason naming the missing input, never an empty tile.
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { loadLocalPageConfig } from '@/layout/local-page-loader';
import { MeteringTotalCard } from '@/pages/LocalDashboardPage';

const page = loadLocalPageConfig('overview');
const NOW = Date.parse('2026-12-11T12:00:00Z');
const base = { window_kind: 'all', window_start: '', as_of: '2026-12-11T10:00:00Z', baseline_model: 'claude-sonnet-5-5',
  pricing_manifest_version: '1.0.0', baseline_state: 'resolved' };
const local = { ...base, runs_total: '1', runs_measured: '1', runs_unknown_tokens: '0', runs_unknown_spend: '0',
  tokens_in: '1200', tokens_out: '300', spend_usd: '0', savings_usd: '0.0123' };
const unpriced = { ...base, runs_total: '1', runs_measured: '0', runs_unknown_tokens: '0', runs_unknown_spend: '1',
  tokens_in: '1200', tokens_out: '300', spend_usd: null, savings_usd: null };
afterEach(cleanup);
function card(id: string, row: Record<string, unknown>) {
  const component = page.components.find(c => c.component_id === id)!;
  const config = page.dashboard.widgets.find(w => w.data_source === id)!.config;
  return render(<MeteringTotalCard component={component} config={config as Parameters<typeof MeteringTotalCard>[0]['config']}
    rows={[row]} window="all" now={NOW} />);
}
describe('OMN-27474 AC2 Saved and Measured tiles', () => {
  it('shows a figure for a local run', () => {
    expect(card('overview-savings', local).container.textContent).toContain('$0.01');
    expect(card('overview-measured', local).container.textContent).toContain('1');
  });
  it('names the missing price for an unpriced paid run on Saved', () => {
    const text = card('overview-savings', unpriced).container.textContent ?? '';
    expect(text).toContain('Saved is not measured: 1 run has no price for its model in pricing v1.0.0, and its route is not one the routing settings count as free.');
  });
  it('names the missing input for Measured when no run was measured', () => {
    const text = card('overview-measured', unpriced).container.textContent ?? '';
    expect(text).toContain('No run is measured: 1 run has no price for its model, and its route is not one the routing settings count as free.');
  });
});
