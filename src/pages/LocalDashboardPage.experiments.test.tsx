// @vitest-environment jsdom
// OMN-27817: recorded experiments (served data_source 'experiment') have their own view on Runs, and never mix into
// real traffic. Real data path: HttpSnapshotSource, the exposure census and tenant resolution all run; only fetch is
// stubbed.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLocation } from 'wouter';
import { chooseDropdown } from '../../tests/test-utils/dropdown';

const TENANT = 'c94fa3c5-ea87-4dbb-a4fc-424343bac7a0';

vi.mock('@/config/generated/data-source-defaults', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/config/generated/data-source-defaults')>()),
  DATA_SOURCE_DEFAULT_MODE: 'http',
  DATA_SOURCE_DEFAULT_URL: '',
  DATA_SOURCE_DEFAULT_SQLITE_DB_PATH: '',
  PROJECTION_TENANT_ID_DEFAULT: 'c94fa3c5-ea87-4dbb-a4fc-424343bac7a0',
  REFRESH_INTERVAL_SECONDS_DEFAULT: 30,
  DECISIONS_PAGE_LIMIT_DEFAULT: 0,
}));

import { LocalDashboardPage } from './LocalDashboardPage';
import { resetExposureMetadataCache } from '@/data-source/projection-tenant';

const DECISIONS = 'onex.snapshot.projection.delegation.decisions.v1';
const SAVINGS = 'onex.snapshot.projection.delegation.savings.v1';
const RUN_TRACE = 'onex.snapshot.projection.run-trace.v1';
const REAL = '11111111-1111-4111-8111-111111111111';
// Letters in the first eight characters: the page's chart positions are decimals (left: 27.333333333333332%), so an
// all-digit prefix can appear in the markup with no experiment on the page.
const EXP_OK = 'eacbdafe-2222-4222-8222-222222222222';
const EXP_FAIL = 'fbdcaebf-3333-4333-8333-333333333333';
const FIXTURE = '44444444-4444-4444-8444-444444444444';
const UNKNOWN = '55555555-5555-4555-8555-555555555555';

type Row = Record<string, unknown>;

function decision(id: string, source: string, minute: number, extra: Row = {}): Row {
  const at = `2026-10-11T15:0${minute}:00Z`;
  return {
    correlation_id: id, written_at: at, created_at: at, quality_gate_passed: true, terminal_ok: true,
    quality_gate_detail: 'completed', model_name: 'local-model', latency_ms: 813, tokens_input: 162, tokens_output: 52,
    task_type: 'summarization', cost_tier_name: 'local', actual_score: '1.000', data_source: source, tenant_id: TENANT,
    ...extra,
  };
}

const ROWS: Row[] = [
  decision(REAL, 'real', 1),
  decision(EXP_OK, 'experiment', 2, { tokens_input: 733, tokens_output: 417 }),
  decision(EXP_FAIL, 'experiment', 3, { quality_gate_passed: false, terminal_ok: false }),
  decision(FIXTURE, 'fixture', 4),
  decision(UNKNOWN, 'mystery', 5),
];

const requests: URL[] = [];
const served = (rows: Row[]) => new Response(JSON.stringify({ rows, row_count: rows.length }),
  { status: 200, headers: { 'content-type': 'application/json' } });

function stubFetch() {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://127.0.0.1:47695');
    if (url.pathname === '/projections') {
      return new Response(JSON.stringify({ topics: [DECISIONS, RUN_TRACE, SAVINGS].map((topic) => ({
        topic, status: 'ok', bus_backed: true, backing: 'bus', tenant_column: 'tenant_id', tenant_scoped: true,
      })) }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    requests.push(url);
    const topic = decodeURIComponent(url.pathname.replace(/^\/projection\//, ''));
    if (topic === DECISIONS) {
      const id = url.searchParams.get('correlation_id');
      return served(id === null ? ROWS : ROWS.filter((row) => row.correlation_id === id));
    }
    if (topic === RUN_TRACE) return served([]);
    if (topic === SAVINGS) return served([{ sessions: [] }]);
    return new Response(JSON.stringify({ error: 'unknown_topic', topic }), { status: 404 });
  }));
}

function App() {
  const [path] = useLocation();
  const pageName = path === '/workflow' ? 'workflow' : path === '/overview' ? 'overview' : path === '/usage' ? 'usage' : 'runs';
  return <LocalDashboardPage key={pageName} pageName={pageName} syncUrl />;
}

function open(path: string) {
  window.history.replaceState(null, '', path);
  return render(<App />);
}

const runLink = (id: string) => screen.queryByRole('link', { name: id });
const params = () => new URLSearchParams(window.location.search);
const viewButton = (name: string) => within(screen.getByRole('group', { name: 'Runs view' })).getByRole('button', { name });

async function listed(...ids: string[]) {
  await waitFor(() => { for (const id of ids) expect(runLink(id)).toBeInTheDocument(); });
  for (const id of [REAL, EXP_OK, EXP_FAIL, FIXTURE, UNKNOWN]) {
    if (!ids.includes(id)) expect(runLink(id)).not.toBeInTheDocument();
  }
}

beforeEach(() => {
  vi.stubEnv('VITE_DATA_SOURCE', 'http');
  resetExposureMetadataCache();
  requests.length = 0;
  stubFetch();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  window.history.replaceState(null, '', '/');
});

describe('OMN-27817 AC1: the Experiments view on Runs', () => {
  it('shows real traffic by default', async () => {
    open('/runs');
    await listed(REAL);
    expect(viewButton('Real traffic')).toHaveAttribute('aria-pressed', 'true');
    expect(viewButton('Experiments')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByText('Experiment')).not.toBeInTheDocument();
    // Experiments are not sample data: only the fixture and the unknown source are counted as hidden.
    expect(screen.getByTestId('fixtures-hidden')).toHaveTextContent('2 fixture runs hidden');
  });

  it('switches to labelled experiment records, keeps the choice in the address, and switches back', async () => {
    open('/runs');
    await listed(REAL);
    fireEvent.click(viewButton('Experiments'));
    await listed(EXP_OK, EXP_FAIL);
    expect(params().get('records')).toBe('experiments');
    expect(screen.getAllByText('Experiment')).toHaveLength(2);
    fireEvent.click(viewButton('Real traffic'));
    await listed(REAL);
    expect(params().get('records')).toBeNull();
  });

  it('keeps the view after a reload, and search and status stay inside it', async () => {
    open('/runs?records=experiments');
    await listed(EXP_OK, EXP_FAIL);
    fireEvent.change(screen.getByLabelText('Search runs'), { target: { value: REAL } });
    await waitFor(() => expect(screen.getByText('No runs match these filters')).toBeInTheDocument());
    expect(params().get('records')).toBe('experiments');
    fireEvent.change(screen.getByLabelText('Search runs'), { target: { value: '' } });
    await listed(EXP_OK, EXP_FAIL);
    chooseDropdown('Status', 'failed');
    await listed(EXP_FAIL);
    expect(params().get('records')).toBe('experiments');
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    await listed(EXP_OK, EXP_FAIL);
    expect(params().get('records')).toBe('experiments');
  });

  it('exports only the selected view', async () => {
    const blobs: Blob[] = [];
    URL.createObjectURL = vi.fn((blob: Blob) => { blobs.push(blob); return 'blob:x'; }) as typeof URL.createObjectURL;
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.open = true; };
    HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.open = false; };
    open('/runs?records=experiments');
    await listed(EXP_OK, EXP_FAIL);
    fireEvent.click(screen.getByRole('button', { name: 'Export JSON' }));
    fireEvent.click(screen.getByRole('button', { name: 'Download JSON', hidden: true }));
    const body = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(blobs[0]);
    });
    expect((JSON.parse(body) as Row[]).map((row) => row.correlation_id).sort()).toEqual([EXP_OK, EXP_FAIL]);
  });

  it('treats any other value of records as real traffic', async () => {
    open('/runs?records=fixture');
    await listed(REAL);
  });
});

describe('OMN-27817 AC2: an experiment opens as that exact run', () => {
  const summary = (label: string) => document.querySelector(`[data-summary-field="${label}"]`)?.textContent;

  it('shows its served tokens and outcome, and again after a reload', async () => {
    open('/runs?records=experiments');
    await listed(EXP_OK, EXP_FAIL);
    fireEvent.click(runLink(EXP_OK)!);
    await waitFor(() => expect(summary('Tokens in')).toContain('733'));
    expect(summary('Tokens out')).toContain('417');
    expect(screen.getAllByText('passed').length).toBeGreaterThan(0);
    expect(screen.getByText('Experiment')).toBeInTheDocument();
    expect(params().get('correlation_id')).toBe(EXP_OK);

    const address = `${window.location.pathname}${window.location.search}`;
    cleanup();
    resetExposureMetadataCache();
    open(address);
    await waitFor(() => expect(summary('Tokens in')).toContain('733'));
    expect(summary('Tokens out')).toContain('417');
    expect(screen.getByText('Experiment')).toBeInTheDocument();
  });

  it.each([['fixture', FIXTURE], ['unknown source', UNKNOWN]])('cannot opt a %s run in as an experiment', async (_name, id) => {
    open(`/workflow?correlation_id=${id}&from=${encodeURIComponent('/runs?records=experiments')}`);
    await waitFor(() => expect(requests.some((url) => url.searchParams.get('correlation_id') === id)).toBe(true));
    await waitFor(() => expect(screen.queryByText('Loading data…')).not.toBeInTheDocument());
    expect(summary('Tokens in')).toBeUndefined();
    expect(screen.queryByText('Experiment')).not.toBeInTheDocument();
  });

  it.each([['overview', '/overview'], ['usage', '/usage']])('leaves experiment records off %s, whatever the address says', async (_name, path) => {
    open(`${path}?records=experiments`);
    await waitFor(() => expect(screen.getByTestId('fixtures-hidden')).toHaveTextContent('2 fixture runs hidden'));
    for (const id of [EXP_OK, EXP_FAIL]) expect(document.body.innerHTML).not.toContain(id.slice(0, 8));
  });
});
