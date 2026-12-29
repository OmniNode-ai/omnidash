// @vitest-environment jsdom
// OMN-27474 AC61 (it replaced AC59 on 2026-12-29): on the hosted dashboard no page says "Local" or "this machine".
//
// A review on 2026-12-29 found that no test read these words on hosted Overview, Workflow and Usage, nor in the
// Settings sections Model providers and Pricing and routing. Each is opened whole here: with served data and, except for
// Model providers, whose ten rows the cloud always serves, with none. Charts are mocked, so words inside one are not read.
//
// Runs and Delegation Evidence are read in loaded-runs-wording.omn27474.test.tsx too, but only their text and some tips.
// Words planted in a label of Runs, and in a chart tab that is closed at the start, went by there. Here both pages are read
// with their labels and tips, with every tab opened, each chart as drawn and as its table, and with the box that asks before
// a download and the details of a run open.
//
// Failure modes, each with a case below:
//   W1  a hosted page says one of the words, in its text, in a label or in a tip;
//   W2  the test reads a page that has not loaded, or the local page, so it proves nothing;
//   W3  the local page loses its own words (Overview, Workflow, Runs) or stops matching the hosted one (Usage, Pricing);
//   W4  hosted Model providers uses the word for anything but the provider whose own name is "local", which AC61 allows;
//   W5  a label of a page says one of the words, or a part does that is closed at the start: a chart tab, the details of a
//       run or the box before a download.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Router } from 'wouter';
import { memoryLocation } from 'wouter/memory-location';

vi.mock('echarts-for-react/lib/core', () => ({ default: () => <div data-testid="served-chart" /> }));
vi.mock('@/config/generated/data-source-defaults', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/config/generated/data-source-defaults')>()),
  DATA_SOURCE_DEFAULT_MODE: 'http', DATA_SOURCE_DEFAULT_URL: '', DATA_SOURCE_DEFAULT_SQLITE_DB_PATH: '',
  PROJECTION_TENANT_ID_DEFAULT: 'c94fa3c5-ea87-4dbb-a4fc-424343bac7a0', DECISIONS_PAGE_LIMIT_DEFAULT: 100,
}));

import { resetExposureMetadataCache } from '@/data-source/projection-tenant';
import { CLOUD_PROVIDER_ORDER, LOCAL_ONLY_NOTE, LOCAL_ONLY_PROVIDERS } from '@/handlers/cloud-models';
import { HostedReaderContext, useHostedDashboard } from '@/hooks/useHostedDashboard';
import { DelegationEvidencePage } from '@/pages/DelegationEvidencePage';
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
/** What the cloud holds of the first run's steps: its prompt, and no answer. */
const STEPS = [{ correlation_id: RUN, tenant_id: TENANT, prompt_text: 'Say hello', response_text: null, created_at: AT }];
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
  'delegation.correlation-trace.v1': STEPS,
  'tenant-credentials.v1': [{ api_key_ref: 'ref-1', tenant_id: TENANT, name: 'key-one', provider: 'openrouter', created_at: AT, revoked_at: null }],
};
/** For Runs and Delegation Evidence: one run passed, and one failed with nothing measured, which fills the failure charts. */
const ONE_FAILED = [run(1, RUN), { ...run(2, '275e6ba3-0000-4000-8000-0000ae7baedf'), quality_gate_passed: false, terminal_ok: false,
  quality_gate_detail: 'provider_timeout', failure_cause: 'timeout', execution_ms: null, tokens_input: null, tokens_output: null, cost_usd: null }];
/** GET /models as the cloud answers it: always the ten providers, two of them used from onex only. */
const PROVIDERS = CLOUD_PROVIDER_ORDER.map(provider => ({
  provider, set_up: provider === 'openrouter', models: provider === 'openrouter' ? ['model-a'] : [], last_test: null,
  setup_note: LOCAL_ONLY_PROVIDERS.has(provider) ? LOCAL_ONLY_NOTE : null, test_note: null,
}));

let served = true;
let decisions: unknown[] | null = null;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  served = true;
  decisions = null;
  vi.stubEnv('VITE_DATA_SOURCE', 'http');
  resetExposureMetadataCache();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const { pathname } = new URL(String(input), 'http://127.0.0.1');
    if (pathname === '/projections') return json({ topics: Object.keys(SERVED).map(topic => ({
      topic: TOPIC + topic, status: 'ok', bus_backed: true, backing: 'bus', tenant_column: 'tenant_id', tenant_scoped: true })) });
    if (pathname.endsWith('/models')) return json({ providers: PROVIDERS });
    const topic = decodeURIComponent(pathname.replace(/^\/projection\//, '')).replace(TOPIC, '');
    const rows = topic === 'delegation.decisions.v1' && decisions !== null ? decisions : SERVED[topic];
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
async function openRuns(hosted: boolean) {
  decisions = ONE_FAILED;
  window.history.replaceState(null, '', '/runs');
  const Place = as(hosted);
  render(<Place><LocalDashboardPage pageName="runs" syncUrl /></Place>);
  await settledOn(hosted);
  await waitFor(() => expect(text(document.body)).toMatch(/Runs 1–2 of 2/), SETTLE);
}
/** The details of the run in this row of the Runs table, opened. */
async function detailsOf(row: number) {
  fireEvent.click(document.querySelectorAll('.local-runs-wrap tbody tr')[row]!.querySelector('td[data-label="Task type"]')!);
  return screen.findByRole('dialog', { name: 'Selected run' });
}
/** Opens every tab on the page and reads the page after each, with its charts as drawn and as tables. Returns the tabs' names. */
async function readEveryTab(found: string[]): Promise<string[]> {
  const names = screen.getAllByRole('tab').map(text);
  for (const index of names.keys()) {
    fireEvent.click(screen.getAllByRole('tab')[index]!);
    await waitFor(() => expect(screen.getAllByRole('tab')[index]).toHaveAttribute('aria-selected', 'true'));
    found.push(...said(document.body));
    for (const button of screen.queryAllByRole('button', { name: /^Show as table/ })) fireEvent.click(button);
    found.push(...said(document.body));
  }
  return names;
}
/** Opens the box that asks before each of the two downloads, reads it and leaves it without a download. */
async function readExports(found: string[]) {
  for (const kind of ['CSV', 'JSON']) {
    fireEvent.click(screen.getByRole('button', { name: `Export ${kind}` }));
    const box = await screen.findByRole('dialog', { name: new RegExp(`^Download 2 .* as ${kind}\\?$`) });
    found.push(...said(box));
    fireEvent.click(within(box).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  }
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

describe('AC61: hosted Overview, Workflow and Usage use no words of one machine', () => {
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

describe('AC61: the two Settings sections no test had read', () => {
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

describe('AC61: Runs and Delegation Evidence, with their labels, their tips and every tab', () => {
  it('W1, W2, W5: hosted Runs, every column and the details of both runs', async () => {
    await openRuns(true);
    // Only the hosted Runs says this.
    expect(text(document.body)).toContain('Host is not recorded for cloud runs yet.');
    const found = said(document.body);
    const tabs = (await readEveryTab(found)).join(' ');
    // The tabs of all three groups of charts were there to open.
    for (const name of ['Cost per run', 'This week', 'Why runs failed', 'Routing groups']) expect(tabs).toContain(name);
    for (const name of ['Show all run fields', 'Routing columns']) fireEvent.click(screen.getByRole('checkbox', { name }));
    expect(screen.getByRole('columnheader', { name: /Requested model/ })).toBeInTheDocument();
    found.push(...said(document.body));
    await readExports(found);
    for (const row of [0, 1]) {
      const details = await detailsOf(row);
      found.push(...said(details));
      fireEvent.keyDown(details, { key: 'Escape' });
    }
    expect(found).toEqual([]);
  });

  it('W3: the local Runs keeps its own words', async () => {
    await openRuns(false);
    for (const name of ['Show all run fields', 'Routing columns']) fireEvent.click(screen.getByRole('checkbox', { name }));
    // It keeps the column Host with no host served, so it has no sentence on what cloud runs do not record.
    expect(screen.getByRole('columnheader', { name: /Host/ })).toBeInTheDocument();
    expect(text(document.body)).not.toContain('not recorded for cloud runs yet');
    fireEvent.click(screen.getByRole('tab', { name: /^Routing groups/ }));
    const routes = await screen.findByRole('columnheader', { name: /Routed model/ });
    expect(text(routes.closest('table')!)).toContain('Not recorded');
    const details = text(await detailsOf(1));
    expect(details).toContain('DurationNot measuredModel call time');
    expect(details).toContain('Requested modelNot recorded');
    expect(text(document.body)).not.toContain('None chosen');
  });

  it('W1, W2, W5: hosted Delegation Evidence', async () => {
    decisions = ONE_FAILED;
    const Place = as(true);
    const { hook, searchHook } = memoryLocation({ path: '/delegation-evidence' });
    render(<Place><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Router hook={hook} searchHook={searchHook}><DelegationEvidencePage /></Router></QueryClientProvider></Place>);
    await settledOn(true);
    // The money comes from the summary, the failed run from the runs.
    await waitFor(() => expect(text(document.body)).toContain('$0.50'), SETTLE);
    await waitFor(() => expect(text(document.body)).toContain('1 failed run'), SETTLE);
    const found = said(document.body);
    expect((await readEveryTab(found)).join(' ')).toContain('By model');
    await readExports(found);
    fireEvent.click(screen.getByRole('button', { name: `Open run ${RUN}` }));
    const details = await screen.findByRole('dialog', { name: 'Selected run' });
    await waitFor(() => expect(text(details)).toContain('Answer not recorded'), SETTLE);
    found.push(...said(details));
    expect(found).toEqual([]);
  });
});
