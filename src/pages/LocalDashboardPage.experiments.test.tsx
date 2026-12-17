// @vitest-environment jsdom
// Use the dashboard's HTTP reader, paging, URL state and real page contracts. All served rows are synthetic.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chooseDropdown, dropdownValue } from '../../tests/test-utils/dropdown';

vi.mock('@/config/generated/data-source-defaults', () => ({
  DATA_SOURCE_DEFAULT_MODE: 'http',
  DATA_SOURCE_DEFAULT_URL: '',
  DATA_SOURCE_DEFAULT_SQLITE_DB_PATH: '',
  PROJECTION_TENANT_ID_DEFAULT: '00000000-0000-4000-8000-000000000001',
  REFRESH_INTERVAL_SECONDS_DEFAULT: 30,
  DECISIONS_PAGE_LIMIT_DEFAULT: 0,
}));

import { LocalDashboardPage } from '@/pages/LocalDashboardPage';
import { resetExposureMetadataCache } from '@/data-source/projection-tenant';

const DECISIONS = 'onex.snapshot.projection.delegation.decisions.v1';
const TRACE = 'onex.snapshot.projection.run-trace.v1';
const TOPICS = [
  DECISIONS, TRACE, 'onex.snapshot.projection.delegation.savings.v1',
  'onex.snapshot.projection.usage-by-model-day.v1', 'onex.snapshot.projection.delegation.model-routing.v1',
];

function run(id: string, source: string, minute: number, passed = true, model = 'model-a') {
  const at = '2026-12-15T10:' + String(minute).padStart(2, '0') + ':00Z';
  return {
    correlation_id: id, data_source: source, written_at: at, created_at: at, model_name: model,
    quality_gate_passed: passed, quality_gate_detail: passed ? 'completed' : 'quality_gate_failed',
    terminal_ok: passed, actual_score: passed ? '1.000' : '0.000', task_type: 'summarization',
    backend_id: 'backend-' + id, host: 'test', latency_ms: 100, tokens_input: 10, tokens_output: 3,
    cost_tier_name: 'local', cost_tier_type: 'local',
  };
}

const REAL = run('match-real', 'real', 1);
const EXP = run('match-exp', 'experiment', 2);
const MIXED = [
  REAL, run('other-real', 'real', 3), EXP, run('match-fail', 'experiment', 4, false, 'model-b'),
  run('other-exp', 'experiment', 5, true, 'model-b'), run('match-demo', 'fixture', 6), run('match-odd', 'unknown', 7),
];
type Decision = ReturnType<typeof run>;
let newest: Decision[];
let older: Decision[];
let exact: Decision[];
const since: string[] = [];
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const real = /^Real runs\b/i;
const experiments = /^Experiments\b/i;
const params = () => new URLSearchParams(window.location.search);
const findRun = (id: string) => screen.findByRole('link', { name: id });
const absent = (...ids: string[]) => {
  for (const id of ids) expect(screen.queryByRole('link', { name: id })).toBeNull();
};

beforeEach(() => {
  window.history.replaceState(null, '', '/runs');
  vi.stubEnv('VITE_DATA_SOURCE', 'http');
  resetExposureMetadataCache();
  newest = MIXED;
  older = [];
  exact = [];
  since.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://localhost');
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
      status, headers: { 'content-type': 'application/json' },
    });
    if (url.pathname === '/projections') return json({ topics: TOPICS.map(topic => ({
      topic, status: 'ok', bus_backed: true, backing: 'bus', tenant_column: 'tenant_id', tenant_scoped: true,
    })) });
    const topic = decodeURIComponent(url.pathname.replace(/^\/projection\//, ''));
    if (!TOPICS.includes(topic)) return json({ error: 'unknown_topic', topic }, 404);
    if (topic !== DECISIONS) return json({ rows: [], row_count: 0 });
    const id = url.searchParams.get('correlation_id');
    const cursor = url.searchParams.get('since');
    if (cursor !== null) since.push(cursor);
    const rows = id !== null ? exact.filter(row => row.correlation_id === id) : cursor !== null ? older : newest;
    const truncated = id === null && cursor === null && older.length > 0;
    return json({ rows, row_count: rows.length, truncated, next_cursor: truncated ? '0' : null });
  }));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetExposureMetadataCache();
  window.history.replaceState(null, '', '/');
});

describe('Experiment decisions in the local dashboard', () => {
  it('opens on real runs and keeps search and status across source changes and shareable URLs', async () => {
    render(<LocalDashboardPage pageName="runs" syncUrl />);
    await findRun('match-real');
    expect(button(real)).toHaveAttribute('aria-pressed', 'true');
    expect(button(experiments)).toHaveAttribute('aria-pressed', 'false');
    absent('match-exp', 'match-fail', 'other-exp', 'match-demo', 'match-odd');
    expect(screen.getByTestId('fixtures-hidden')).toHaveTextContent('2 fixture runs hidden');

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search runs' }), { target: { value: 'match' } });
    chooseDropdown('Status', 'passed');
    fireEvent.click(button(experiments));
    const link = await findRun('match-exp');
    expect(within(link.closest('tr')!).getByText('Experiment')).toBeVisible();
    expect(button(experiments)).toHaveAttribute('aria-pressed', 'true');
    expect(button(real)).toHaveAttribute('aria-pressed', 'false');
    absent('match-real', 'match-fail', 'other-exp', 'match-demo', 'match-odd');
    expect(params().get('source')).toBe('experiment');
    expect(params().get('status')).toBe('passed');
    expect(params().get('q')).toBe('match');

    fireEvent.click(button(real));
    await findRun('match-real');
    absent('match-exp', 'other-real', 'match-demo', 'match-odd');
    expect(params().has('source')).toBe(false);
    expect(screen.getByRole('searchbox', { name: 'Search runs' })).toHaveValue('match');
    expect(dropdownValue('Status')).toBe('passed');
  });

  it('offers Experiments even when there are no real decisions', async () => {
    newest = [EXP];
    render(<LocalDashboardPage pageName="runs" />);
    const toggle = await screen.findByRole('button', { name: experiments });
    expect(toggle).toBeVisible();
    expect(button(real)).toHaveAttribute('aria-pressed', 'true');
    absent('match-exp');
    expect(screen.getByText('No real runs recorded.')).toBeVisible();
    fireEvent.click(toggle);
    await findRun('match-exp');
    expect(screen.queryByTestId('fixtures-hidden')).toBeNull();
  });

  it('keeps local filters across an empty experiment view without URL sync', async () => {
    newest = [REAL];
    render(<LocalDashboardPage pageName="runs" />);
    await findRun('match-real');
    chooseDropdown('Status', 'passed');
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search runs' }), { target: { value: 'match' } });
    fireEvent.click(button(experiments));
    expect(await screen.findByText('No experiment runs recorded.')).toBeVisible();
    fireEvent.click(button(real));
    await findRun('match-real');
    expect(dropdownValue('Status')).toBe('passed');
    expect(screen.getByRole('searchbox')).toHaveValue('match');
    expect(window.location.search).toBe('');
  });

  it('resets the page when switching between two multi-page sources', async () => {
    newest = Array.from({ length: 26 }, (_, index) => [
      run('r-' + index, 'real', index), run('e-' + index, 'experiment', index),
    ]).flat();
    window.history.replaceState(null, '', '/runs?page=2');
    render(<LocalDashboardPage pageName="runs" syncUrl />);
    await findRun('r-0');
    fireEvent.click(button(experiments));
    await findRun('e-25');
    expect(params().has('page')).toBe(false);
    absent('e-0', 'r-0');
  });

  it('limits the failure link and drilldown button to experiments and hides global tier totals', async () => {
    window.history.replaceState(null, '', '/runs?source=experiment&insight=failures');
    render(<LocalDashboardPage pageName="runs" syncUrl />);
    const link = await screen.findByRole('link', { name: /^View runs failed by/ });
    expect(new URL(link.getAttribute('href')!, window.location.href).searchParams.get('source')).toBe('experiment');
    expect(screen.queryByRole('tab', { name: /Tier breakdown/ })).toBeNull();
    fireEvent.click(button(/^Show runs failed by/));
    expect(params().get('source')).toBe('experiment');
    expect(params().get('status')).toBe('failed');
    await findRun('match-fail');
    absent('match-exp', 'other-exp', 'match-real');
  });

  it('can fetch an older experiment from a truncated page containing only real runs', async () => {
    newest = [REAL];
    older = [run('older-exp', 'experiment', 0)];
    render(<LocalDashboardPage pageName="runs" />);
    await findRun('match-real');
    fireEvent.click(button(experiments));
    absent('match-real', 'older-exp');
    expect(since).toEqual([]);
    fireEvent.click(await screen.findByRole('button', { name: 'Load more runs' }));
    await findRun('older-exp');
    expect(since).toEqual(['0']);
    absent('match-real');
    fireEvent.click(button(real));
    await findRun('match-real');
    absent('older-exp');
  });

  it('restores a shared experiment view and exports only experiment rows matching a model quick filter', async () => {
    window.history.replaceState(null, '', '/runs?source=experiment');
    const downloads: Blob[] = [];
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL(blob: Blob) { downloads.push(blob); return 'blob:test'; }
      static revokeObjectURL() {}
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(<LocalDashboardPage pageName="runs" syncUrl />);
    const row = (await findRun('match-exp')).closest('tr')!;
    await findRun('match-fail');
    await findRun('other-exp');
    absent('match-real', 'match-demo', 'match-odd');
    fireEvent.click(within(row).getByRole('button', { name: 'Show only runs of model model-a' }));
    expect(params().get('source')).toBe('experiment');
    absent('match-fail', 'other-exp');
    fireEvent.click(button('Export JSON'));
    expect(downloads).toHaveLength(0);
    fireEvent.click(button('Download JSON'));
    expect(downloads).toHaveLength(1);
    const text = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsText(downloads[0]!);
    });
    expect(JSON.parse(text)).toEqual([EXP]);
  });

  it.each(['overview', 'usage'] as const)('keeps %s decision totals real-only despite the source query', async pageName => {
    window.history.replaceState(null, '', '/' + pageName + '?source=experiment');
    const { container } = render(<LocalDashboardPage pageName={pageName} syncUrl />);
    await screen.findByTestId('fixtures-hidden');
    if (pageName === 'usage') {
      const analysis = await screen.findByRole('region', { name: 'Usage analysis' });
      expect(analysis).toHaveTextContent(/\b2 served runs\b/);
      expect(analysis).not.toHaveTextContent('model-b');
    } else {
      await waitFor(() => expect(container.textContent).toMatch(/\b2 runs\b/));
      expect(container.textContent).not.toMatch(/\b5 runs\b|match-exp|match-fail|other-exp|match-demo|match-odd/);
    }
  });

  it('shows the requested experiment and its label on Workflow even outside the newest decision list', async () => {
    newest = [REAL];
    exact = [{ ...EXP, tokens_input: 731, tokens_output: 49 }];
    window.history.replaceState(null, '', '/workflow?correlation_id=match-exp');
    const first = render(<LocalDashboardPage pageName="workflow" syncUrl />);
    await screen.findByRole('region', { name: 'Run summary' });
    first.unmount();
    render(<LocalDashboardPage pageName="workflow" syncUrl />);
    const panel = (await screen.findByRole('heading', { name: 'Run path' })).closest('article')!;
    await waitFor(() => expect(panel).toHaveTextContent('backend-match-exp'));
    expect(within(panel).getByText('Experiment')).toBeVisible();
    expect(panel).not.toHaveTextContent('backend-match-real');
    const summary = within(panel).getByRole('region', { name: 'Run summary' });
    const field = (name: string) => within(summary).getByText(name, { selector: 'dt' }).nextElementSibling;
    expect(field('Tokens in')).toHaveTextContent(/^731$/);
    expect(field('Tokens out')).toHaveTextContent(/^49$/);
    expect(field('Status')).toHaveTextContent(/passed/i);
  });

  it('defaults Workflow to the newest real decision, skipping newer experiments and fixtures', async () => {
    window.history.replaceState(null, '', '/workflow');
    render(<LocalDashboardPage pageName="workflow" syncUrl />);
    const summary = await screen.findByRole('region', { name: 'Run summary' });
    expect(summary).toHaveTextContent('backend-other-real');
    expect(screen.queryByText('Experiment')).toBeNull();
  });

  it('uses only experiment neighbours for the requested experiment', async () => {
    newest = [REAL, EXP, run('exp-next', 'experiment', 3)];
    window.history.replaceState(null, '', '/workflow?correlation_id=match-exp');
    render(<LocalDashboardPage pageName="workflow" syncUrl />);
    const neighbours = await screen.findByRole('navigation', { name: 'Neighbouring runs' });
    expect(within(neighbours).getByRole('link', { name: 'Newer run' })).toHaveAttribute('title', 'exp-next');
    expect(within(neighbours).queryByRole('link', { name: 'Older run' })).toBeNull();
  });

  it.each(['fixture', 'unknown'])('does not show a %s decision from a pasted Workflow address', async source => {
    newest = [REAL];
    exact = [run('demo', source, 2)];
    window.history.replaceState(null, '', '/workflow?correlation_id=demo');
    const { container } = render(<LocalDashboardPage pageName="workflow" syncUrl />);
    await screen.findByText('This run has a fixture or unrecognized source.');
    expect(container.textContent).not.toContain('backend-demo');
    expect(screen.queryByText('Experiment')).toBeNull();
  });
});
