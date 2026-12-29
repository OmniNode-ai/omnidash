// @vitest-environment jsdom
// OMN-27474 AC59: on the hosted dashboard no page says "Local" or "this machine".
//
// A review on 2026-12-29 found that no test read these words on hosted Overview, Workflow and Usage, nor in the
// Settings sections Model providers and Pricing and routing. Each is opened whole here: with served data and, except for
// Model providers, whose ten rows the cloud always serves, with none. Charts are mocked, so words inside one are not read.
//
// Failure modes, each with a case below:
//   W1  a hosted page says one of the words, in its text, in a label or in a tip;
//   W2  the test reads a page that has not loaded, or the local page, so it proves nothing;
//   W3  the local page loses its own words (Overview, Workflow) or stops matching the hosted one (Usage, Pricing);
//   W4  hosted Model providers uses the word for anything but the provider whose own name is "local". AC59 as approved
//       on 2026-12-28 does not name that exception, so W4 does not show AC59 met there: revision 14 asks for a decision.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

vi.mock('echarts-for-react/lib/core', () => ({ default: () => <div data-testid="served-chart" /> }));
vi.mock('@/config/generated/data-source-defaults', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/config/generated/data-source-defaults')>()),
  DATA_SOURCE_DEFAULT_MODE: 'http', DATA_SOURCE_DEFAULT_URL: '', DATA_SOURCE_DEFAULT_SQLITE_DB_PATH: '',
  PROJECTION_TENANT_ID_DEFAULT: 'c94fa3c5-ea87-4dbb-a4fc-424343bac7a0', DECISIONS_PAGE_LIMIT_DEFAULT: 100,
}));

import { resetExposureMetadataCache } from '@/data-source/projection-tenant';
import { CLOUD_PROVIDER_ORDER, LOCAL_ONLY_NOTE, LOCAL_ONLY_PROVIDERS } from '@/handlers/cloud-models';
import { HostedReaderContext, useHostedDashboard } from '@/hooks/useHostedDashboard';
import { LocalDashboardPage } from '@/pages/LocalDashboardPage';
import { SettingsPage } from '@/pages/SettingsPage';
import { ThemeProvider } from '@/theme';

const TENANT = 'c94fa3c5-ea87-4dbb-a4fc-424343bac7a0';
const TOPIC = 'onex.snapshot.projection.';
const RUN = '175e6ba3-0000-4000-8000-0000ae7baedf';
const AT = '2026-12-28T17:00:00Z';
const SETTLE = { timeout: 10_000 };
const WORDS = /\blocal\b|this machine/i;

/** Runs on a cloud route: no tier or backend of them is named Local, so the word on a page is the page's own. */
const run = (cursor: number, id: string) => ({
  projection_cursor: cursor, correlation_id: id, tenant_id: TENANT, data_source: 'real', created_at: AT, written_at: AT,
  model_name: 'model-a', delegated_to: 'model-a', backend_id: 'cloud-backend', cost_tier_name: 'tenant_overlay',
  task_type: 'summarization', quality_gate_passed: true, terminal_ok: true, quality_gate_detail: 'completed',
  execution_ms: 4000, latency_ms: 900, tokens_input: 100, tokens_output: 50, cost_usd: 0.25,
});
const metering = (kind: 'all' | 'day', start: string) => ({
  tenant_id: TENANT, window_kind: kind, window_start: start, as_of: AT, baseline_model: 'baseline-model',
  baseline_state: 'resolved', pricing_manifest_version: '1', runs_total: 2, runs_measured: 2, runs_unknown_tokens: 0,
  runs_unknown_spend: 0, tokens_in: 200, tokens_out: 100, spend_usd: '0.5', counterfactual_usd: '2.5', savings_usd: '2.0',
});
const SERVED: Record<string, unknown[]> = {
  'delegation.decisions.v1': [run(1, RUN), run(2, '275e6ba3-0000-4000-8000-0000ae7baedf')],
  'metering-summary.v1': [metering('all', ''), metering('day', '2026-12-27'), metering('day', '2026-12-28')],
  'delegation.model-routing.v1': [{ tenant_id: TENANT, total_delegations: 2, captured_at: AT,
    by_model: [{ model: 'model-a', count: 2 }],
    by_tier: { tiers: [{ cost_tier_name: 'tenant_overlay', count: 2, tier_routed: true, pct_of_tier_routed: 1 }],
      tier_routed_total: 2, total_tasks: 2, not_tier_routed_count: 0, local_call_share: 0, local_call_count: 0, total_call_count: 2 } }],
  'delegation.quality-gate.v1': [{ tenant_id: TENANT, overall_pass_rate: 1, total_passed: 2, total_failed: 0, total_checks: 2,
    avg_actual_score: 0.9, avg_required_bar: 0.8, captured_at: AT }],
  'usage-by-model-day.v1': [{ tenant_id: TENANT, usage_day: '2026-12-28', model_id: 'model-a', cost_tier_name: 'tenant_overlay',
    input_tokens: 200, output_tokens: 100, cost_usd: 0.5, measured_cost_usd: 0.5, unmeasured_call_count: 0, call_count: 2, call_share: 1 }],
  'run-trace.v1': ['request', 'routing_decision', 'provider_call', 'quality_gate', 'terminal'].map((kind, index) => ({
    tenant_id: TENANT, correlation_id: RUN, step_sequence: index + 1, step_kind: kind, started_at: AT, duration_ms: 3,
    outcome: 'succeeded', failure_cause: null, backend_id: 'cloud-backend', model_id: 'model-a', attempt_number: 1,
    reason: 'summarization', candidates: null })),
  'tenant-credentials.v1': [{ api_key_ref: 'ref-1', tenant_id: TENANT, name: 'key-one', provider: 'openrouter', created_at: AT, revoked_at: null }],
};
/** GET /models as the cloud answers it: always the ten providers, two of them used from onex only. */
const PROVIDERS = CLOUD_PROVIDER_ORDER.map(provider => ({
  provider, set_up: provider === 'openrouter', models: provider === 'openrouter' ? ['model-a'] : [], last_test: null,
  setup_note: LOCAL_ONLY_PROVIDERS.has(provider) ? LOCAL_ONLY_NOTE : null, test_note: null,
}));

let served = true;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  served = true;
  vi.stubEnv('VITE_DATA_SOURCE', 'http');
  resetExposureMetadataCache();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const { pathname } = new URL(String(input), 'http://127.0.0.1');
    if (pathname === '/projections') return json({ topics: Object.keys(SERVED).map(topic => ({
      topic: TOPIC + topic, status: 'ok', bus_backed: true, backing: 'bus', tenant_column: 'tenant_id', tenant_scoped: true })) });
    if (pathname.endsWith('/models')) return json({ providers: PROVIDERS });
    const rows = SERVED[decodeURIComponent(pathname.replace(/^\/projection\//, '')).replace(TOPIC, '')];
    if (rows === undefined) return json({ error: 'unknown_topic' }, 404);
    return json(served ? { rows, row_count: rows.length } : { rows: [], row_count: 0 });
  }));
});
afterEach(() => {
  cleanup(); window.history.replaceState(null, '', '/');
  vi.unstubAllGlobals(); vi.unstubAllEnvs();
});

/** Shows which dashboard the page has settled on: it starts from the host name, which reads as local in this test. */
function Settled() {
  return <i data-testid="settled" data-hosted={String(useHostedDashboard())} />;
}
const as = (hosted: boolean) => function Place({ children }: { children: ReactNode }) {
  return <HostedReaderContext.Provider value={async () => hosted}><Settled /><ThemeProvider>{children}</ThemeProvider></HostedReaderContext.Provider>;
};
const settledOn = (hosted: boolean) => waitFor(() => expect(screen.getByTestId('settled').dataset.hosted).toBe(String(hosted)), SETTLE);
const text = (root: Element) => root.textContent ?? '';

/** The texts under `root` with one of the words: what is written, the opened tips, and the attributes a reader meets. */
function said(root: Element): string[] {
  for (const anchor of root.querySelectorAll('.ds-tooltip-anchor')) fireEvent.mouseEnter(anchor);
  const found: string[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) found.push(node.textContent ?? '');
  for (const part of [root, ...root.querySelectorAll('*')]) {
    for (const name of ['aria-label', 'aria-valuetext', 'title', 'alt', 'placeholder', 'data-label']) found.push(part.getAttribute(name) ?? '');
  }
  return found.filter(words => WORDS.test(words)).map(words => words.trim());
}

/** What a page says, without its "As of" age, which changes from second to second. */
const words = (root: Element) => text(root).replace(/As of \d+s ago/g, '');

async function open(page: 'overview' | 'workflow' | 'usage', hosted: boolean, loaded: string) {
  window.history.replaceState(null, '', page === 'workflow' ? `/workflow?correlation_id=${RUN}` : `/${page}`);
  const Place = as(hosted);
  render(<Place><LocalDashboardPage pageName={page} syncUrl /></Place>);
  await settledOn(hosted);
  await waitFor(() => expect(text(document.body)).toContain(loaded), SETTLE);
}
async function openSettings(hash: 'providers' | 'pricing', id: string, loaded: string, hosted = true) {
  window.history.replaceState(null, '', `/settings#${hash}`);
  const Place = as(hosted);
  render(<Place><SettingsPage navigationCache={{ context: null, snapshots: new Map() }} /></Place>);
  const section = document.getElementById(id)!;
  await settledOn(hosted);
  await waitFor(() => expect(text(section)).toContain(loaded), SETTLE);
  return section;
}

describe('AC59: hosted Overview, Workflow and Usage use no words of one machine', () => {
  it('W1, W2: hosted Overview', async () => {
    await open('overview', true, '$0.50');
    await waitFor(() => expect(text(document.body)).not.toContain('Runtime status'), SETTLE);
    expect(said(document.body)).toEqual([]);
  });

  it('W3: the local Overview keeps its runtime status', async () => {
    await open('overview', false, '$0.50');
    expect(text(document.body)).toContain('Runtime status');
  });

  it('W1, W2: hosted Workflow, with the steps of a run', async () => {
    await open('workflow', true, 'None chosen, routed from your model list');
    expect(await screen.findByRole('region', { name: 'Run timeline' })).toBeInTheDocument();
    expect(said(document.body)).toEqual([]);
  });

  it('W3: the local Workflow keeps its own words for a run with no requested model', async () => {
    await open('workflow', false, 'cloud-backend');
    expect(text(document.body)).toContain('Requested modelNot recorded');
  });

  it('W1, W2: hosted Usage', async () => {
    await open('usage', true, '$2.50');
    expect(said(document.body)).toEqual([]);
  });

  it('W3: the local Usage says the same as the hosted one', async () => {
    await open('usage', true, '$2.50');
    const hosted = words(document.body);
    cleanup(); resetExposureMetadataCache();
    await open('usage', false, '$2.50');
    await waitFor(() => expect(words(document.body)).toBe(hosted), SETTLE);
  });

  it.each([['overview', 'No runs yet'], ['workflow', 'No decision is served for this run'], ['usage', 'No served runs to analyse yet']] as const)(
    'W1: hosted %s with nothing served', async (page, loaded) => {
      served = false;
      await open(page, true, loaded);
      expect(said(document.body)).toEqual([]);
    });
});

describe('AC59: the two Settings sections no test had read', () => {
  it.each([[true, 'baseline-model'], [false, 'No pricing recorded yet']])('W1, W2: hosted Pricing and routing (served: %s)', async (rows, loaded) => {
    served = rows;
    expect(said(await openSettings('pricing', 'settings-pricing', loaded))).toEqual([]);
  });

  it('W3: the local Pricing and routing says the same as the hosted one', async () => {
    const hosted = words(await openSettings('pricing', 'settings-pricing', 'baseline-model'));
    cleanup(); resetExposureMetadataCache();
    const local = await openSettings('pricing', 'settings-pricing', 'baseline-model', false);
    await waitFor(() => expect(words(local)).toBe(hosted), SETTLE);
  });

  it('W4: hosted Model providers says "local" only as the name of the provider so named', async () => {
    const section = await openSettings('providers', 'settings-model-providers', LOCAL_ONLY_NOTE);
    const named = within(section).getByRole('article', { name: 'local' });
    // Its name, its id, the label of its card and the labels of its two lists.
    expect(said(named).sort()).toEqual(['local', 'local', 'local', 'local key list', 'local model list']);
    named.remove();
    expect(said(section)).toEqual([]);
  });
});
