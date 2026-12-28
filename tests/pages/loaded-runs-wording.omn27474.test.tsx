// @vitest-environment jsdom
// OMN-27474 AC53, AC54, AC55 (spec revision 13), with the page checks AC58 and AC59 need.
//
// Seen in a browser on omnidash 5e683a64, 2026-12-28T17:29Z: with Today chosen, one press of "Load more runs" changed the
// Runs card to "Latest 200 of 363 runs" while the table listed 100 of the 151 runs of Today. A press reads the OLDEST
// unread runs, so the loaded runs are not the latest ones, and nothing said that runs of Today were missing.
//
// The store below is that one: 363 runs, 151 of them today, read 100 at a time as the projection API serves them (the
// newest page by written_at, then an ascending walk from the oldest). Only fetch and the config defaults are stubbed.
//
// Failure modes, each with a case below:
//   F44  after one more page Runs still calls the loaded runs "Latest", or names another number than it loaded;
//   F45  old runs from the oldest end make the chosen day look whole, so nothing says runs of it can be missing;
//   F46  the sentence stays after every run is loaded, or shows when the newest page already holds the whole day;
//   F47  the export box says the file holds every matching run while runs are unread, or "loaded" when all are read;
//   F48  the run details on Runs show no Model call time, show it as Duration, or read a served 0 as Not measured;
//   F49  the hosted Delegation Evidence page speaks of a local cost, or the local page loses its own words.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
import { HostedReaderContext } from '@/hooks/useHostedDashboard';
import { DelegationEvidencePage } from '@/pages/DelegationEvidencePage';
import { LocalDashboardPage, RunsKpis, RunsTable } from '@/pages/LocalDashboardPage';
import { requestLocalPageRefresh } from '@/services/local-page-refresh';

const TENANT = 'c94fa3c5-ea87-4dbb-a4fc-424343bac7a0';
const DECISIONS = 'onex.snapshot.projection.delegation.decisions.v1';
const METERING = 'onex.snapshot.projection.metering-summary.v1';
const SAVINGS = 'onex.snapshot.projection.delegation.savings.v1';
const NOW = Date.parse('2026-12-28T17:30:00Z');
const SETTLE = { timeout: 15_000 };
const PAGE = 100;

type Run = Record<string, unknown> & { projection_cursor: number; written_at: string };
/** A run on a cloud route: no tier or backend of it is named Local, so any "Local" on a page is the page's own word. */
const run = (cursor: number, at: number, extra: Record<string, unknown> = {}): Run => ({
  projection_cursor: cursor, correlation_id: `run-${cursor}`, tenant_id: TENANT, data_source: 'real',
  created_at: new Date(at).toISOString(), written_at: new Date(at).toISOString(), model_name: 'deepseek/deepseek-v4-flash',
  cost_tier_name: 'tenant_overlay', task_type: 'summarization', quality_gate_passed: true, terminal_ok: true,
  quality_gate_detail: 'completed', execution_ms: 4000, latency_ms: 900, tokens_input: 100, tokens_output: 50, cost_usd: 0, ...extra,
});
/** Oldest first: 212 runs before today, one an hour up to 23:00 yesterday, then `today` runs, five minutes apart. */
const storeOf = (today: number): Run[] => [
  ...Array.from({ length: 212 }, (_, i) => run(i + 1, Date.parse('2026-12-27T23:00:00Z') - (211 - i) * 3_600_000)),
  ...Array.from({ length: today }, (_, i) => run(213 + i, NOW - (today - i) * 300_000)),
];

let store: Run[] = [];
let decisionsFail = false;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
/** decisions.v1 as the projection API answers it: the newest page, or the next page of the walk from the oldest run. */
function decisionsPage(params: URLSearchParams) {
  const limit = Number(params.get('limit') ?? 500);
  const since = params.get('since');
  const left = since === null ? [...store].sort((a, b) => b.written_at.localeCompare(a.written_at)) : store.filter(row => row.projection_cursor > Number(since));
  const rows = left.slice(0, limit);
  const truncated = left.length > limit;
  return { rows, row_count: rows.length, truncated, next_cursor: !truncated ? null : since === null ? '0' : String(rows[rows.length - 1]!.projection_cursor) };
}
const allTime = () => ({ window_kind: 'all', window_start: '', as_of: '2026-12-28T17:29:00Z', baseline_model: 'claude-opus-5-6',
  baseline_state: 'resolved', pricing_manifest_version: '1', runs_total: String(store.length), runs_measured: String(store.length),
  runs_unknown_tokens: '0', runs_unknown_spend: '0', tokens_in: '36300', tokens_out: '18150', spend_usd: '2.00',
  counterfactual_usd: '10.00', savings_usd: '8.00', tenant_id: TENANT });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  store = storeOf(151);
  decisionsFail = false;
  vi.stubEnv('VITE_DATA_SOURCE', 'http');
  resetExposureMetadataCache();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const { pathname, searchParams } = new URL(String(input), 'http://127.0.0.1');
    if (pathname === '/projections') return json({ topics: [DECISIONS, METERING, SAVINGS].map(topic => ({
      topic, status: 'ok', bus_backed: true, backing: 'bus', tenant_column: 'tenant_id', tenant_scoped: true })) });
    const topic = decodeURIComponent(pathname.replace(/^\/projection\//, ''));
    if (topic === DECISIONS) return decisionsFail ? json({ error: 'store_busy' }, 500) : json(decisionsPage(searchParams));
    if (topic === METERING) return json({ rows: [allTime()], row_count: 1 });
    if (topic === SAVINGS) return json({ rows: [], row_count: 0 });
    return json({ error: 'unknown_topic' }, 404);
  }));
});
afterEach(() => {
  cleanup(); window.history.replaceState(null, '', '/');
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks();
});

const as = (hosted: boolean) => function Place({ children }: { children: ReactNode }) {
  return <HostedReaderContext.Provider value={async () => hosted}>{children}</HostedReaderContext.Provider>;
};
/** The pager's own words: "Runs 1–25 of 100". */
const listed = () => /^Runs \d+–\d+ of (\S+)$/.exec(screen.getByText(/^Runs \d+–\d+ of /).textContent ?? '')?.[1];
const pageText = () => document.body.textContent ?? '';
/** Every way Runs has of calling the loaded runs the latest: a count of them, or "the latest returned rows". */
const calledLatest = () => pageText().match(/latest (?:returned|\d[\d,.K]*(?: of| runs| served| loaded))/gi) ?? [];
const missing = () => screen.queryByText(/may not be loaded yet/)?.textContent ?? null;

async function openRuns(address = '/runs', hosted = false) {
  window.history.replaceState(null, '', address);
  const Place = as(hosted);
  render(<Place><LocalDashboardPage pageName="runs" syncUrl /></Place>);
  await waitFor(() => expect(screen.getByText(/^Runs \d+–\d+ of /)).toBeInTheDocument(), SETTLE);
  await waitFor(() => expect(pageText()).toMatch(/363 runs|All [\d,]+ served runs|\d+ of [\d,]+ runs/), SETTLE);
}
async function loadMore() {
  const reads = vi.mocked(fetch).mock.calls.filter(([input]) => String(input).includes('since=')).length;
  fireEvent.click(screen.getByRole('button', { name: 'Load more runs' }));
  await waitFor(() => {
    expect(vi.mocked(fetch).mock.calls.filter(([input]) => String(input).includes('since='))).toHaveLength(reads + 1);
    const button = screen.queryByRole('button', { name: 'Load more runs' });
    expect(button === null || !button.hasAttribute('disabled')).toBe(true);
  }, SETTLE);
}

describe('AC53: Runs says which runs it holds and what can be missing', () => {
  it('F44: calls the newest page the latest runs, and after one more page only says how many are loaded', async () => {
    await openRuns();
    expect(pageText()).toContain('Latest 100 of 363 runs');
    await loadMore();
    expect(listed()).toBe('200');
    expect(pageText()).toContain('200 of 363 runs loaded');
    // The run analysis: the oldest runs are loaded now, so it cannot say that earlier activity is left out.
    expect(screen.getByTestId('insights-total')).toHaveTextContent(/^200 loaded runs · /);
    expect(pageText()).not.toContain('Earlier activity is not included');
    const week = screen.getByRole('tab', { name: 'This week' });
    expect(week.textContent).toMatch(/This week\d+ loaded runs$/);
    fireEvent.click(week);
    expect(pageText()).toMatch(/\d+ loaded runs · by created day \(UTC\)/);
    // The Routing note is for screen readers only, behind its own tab.
    fireEvent.click(screen.getByRole('tab', { name: 'Routing groups' }));
    await waitFor(() => expect(document.querySelector('[data-routing-note]')?.textContent).toContain('From the 200 loaded runs, grouped by'), SETTLE);
    expect(calledLatest()).toEqual([]);
  });

  it('F45: says runs of Today can be missing, before and after a page from the oldest end', async () => {
    await openRuns('/runs?window=today');
    expect(listed()).toBe('100');
    expect(missing()).toBe('Some runs of today may not be loaded yet.');
    await loadMore();
    expect(listed()).toBe('100');
    expect(missing()).toBe('Some runs of today may not be loaded yet.');
  });

  it('F45: says so for a past day too, which the oldest page has only part of', async () => {
    // The walk's first page ends inside 23 December, whose later runs are still unread.
    const day = store[PAGE - 1]!.written_at.slice(0, 10);
    const ofDay = store.filter(row => row.written_at.startsWith(day)).length;
    await openRuns('/runs');
    await loadMore();
    act(() => { window.history.pushState(null, '', `/runs?day=${day}`); });
    await waitFor(() => expect(Number(listed())).toBeGreaterThan(0), SETTLE);
    expect(Number(listed())).toBeLessThan(ofDay);
    expect(missing()).toBe(`Some runs of ${day} may not be loaded yet.`);
  });

  it('F44, F45: runs left unread between two newest pages are not called the latest', async () => {
    await openRuns('/runs?window=today');
    // The page slept while 120 runs were written: the next newest page shares no run with the one it holds.
    store = [...store, ...Array.from({ length: 120 }, (_, i) => run(364 + i, NOW - 240_000 + i * 1000))];
    act(() => { requestLocalPageRefresh(); });
    await waitFor(() => expect(listed()).toBe('200'), SETTLE);
    await waitFor(() => expect(pageText()).toContain('200 of 483 runs loaded'), SETTLE);
    expect(calledLatest()).toEqual([]);
    expect(missing()).toBe('Some runs of today may not be loaded yet.');
  });

  it('F46: says nothing is missing with no window chosen, and once every run is loaded', async () => {
    await openRuns('/runs');
    expect(missing()).toBeNull();
    cleanup();
    await openRuns('/runs?window=today');
    // Three pages from the oldest end meet the newest page: all 363 are loaded, although the walk has one more page.
    await loadMore(); await loadMore(); await loadMore();
    expect(listed()).toBe('151');
    expect(pageText()).toContain('All 363 served runs');
    expect(missing()).toBeNull();
    await loadMore();
    expect(screen.queryByRole('button', { name: 'Load more runs' })).toBeNull();
    expect(pageText()).toContain('All 363 served runs');
    expect(missing()).toBeNull();
  });

  it('F46: says nothing when the newest page alone reaches past the start of the day', async () => {
    store = storeOf(40);
    await openRuns('/runs?window=today');
    expect(listed()).toBe('40');
    expect(missing()).toBeNull();
    await loadMore();
    expect(missing()).toBeNull();
  });

  it('F45: keeps saying so while a refresh has failed, since the table keeps its runs', async () => {
    await openRuns('/runs?window=today');
    await loadMore();
    decisionsFail = true;
    act(() => { requestLocalPageRefresh(); });
    // The strip leaves with a failed read (OMN-21166 AC63); the runs stay in the table.
    await waitFor(() => expect(screen.queryByText('200 of 363 runs loaded')).toBeNull(), SETTLE);
    expect(listed()).toBe('100');
    expect(missing()).toBe('Some runs of today may not be loaded yet.');
  });

  it('F47: the export box says the file holds the loaded runs until every run is read', async () => {
    const box = (truncated: boolean) => {
      const view = render(<RunsTable decisions={store.slice(-3)} sessions={[]} now={NOW} truncated={truncated} />);
      fireEvent.click(screen.getByRole('button', { name: 'Export JSON' }));
      const text = pageText();
      view.unmount();
      return text;
    };
    expect(box(false)).toContain('The file holds the runs that match the current search and filters, every field of each.');
    expect(box(true)).toContain('The file holds the loaded runs that match the current search and filters, every field of each.');
  });
});

describe('AC54, AC58: the run details on Runs show Model call time, and Duration keeps its one meaning', () => {
  /** The facts of the opened run, by the words of their terms. */
  async function facts(row: Record<string, unknown>, hosted: boolean) {
    const Place = as(hosted);
    render(<Place><RunsTable decisions={[run(1, NOW - 60_000, row)]} sessions={[]} now={NOW} /></Place>);
    await act(async () => { await Promise.resolve(); });
    fireEvent.click(document.querySelector('tbody tr td[data-label="Task type"]')!);
    const dialog = screen.getByRole('dialog', { name: 'Selected run' });
    return Object.fromEntries(within(dialog).getAllByRole('term').map(term => [term.textContent ?? '', term.nextElementSibling?.textContent ?? '']));
  }
  const cloud = { execution_ms: null, latency_ms: null, delegation_latency_ms: 15636, backend_id: null, host: null };

  it('F48: a run with only delegation_latency_ms shows 15.6 s as Model call time and never as Duration', async () => {
    const shown = await facts(cloud, false);
    expect(shown['Model call time']).toBe('15.6 s');
    expect(shown.Duration).toBe('Not measured');
  });

  it('F48: on the hosted dashboard it shows although no run has a Duration, so that column is left out', async () => {
    const shown = await facts(cloud, true);
    expect(shown['Model call time']).toBe('15.6 s');
    expect(shown.Duration ?? '').not.toContain('15.6');
  });

  it('F48: latency_ms comes first, a served 0 is a figure, and no value reads Not measured', async () => {
    expect((await facts({ latency_ms: 743, delegation_latency_ms: 900 }, false))['Model call time']).toBe('743 ms');
    cleanup();
    expect((await facts({ latency_ms: 0, delegation_latency_ms: 900 }, false))['Model call time']).toBe('0 ms');
    cleanup();
    expect((await facts({ latency_ms: null, delegation_latency_ms: null }, false))['Model call time']).toBe('Not measured');
  });

  it('F48: the median and p95 on Runs are of the whole run time', () => {
    const rows = [2000, 3000, 4000].map((ms, i) => run(i + 1, NOW - i * 60_000, { execution_ms: ms, latency_ms: null, delegation_latency_ms: 15636 }));
    render(<RunsKpis rows={rows} now={NOW} complete />);
    expect(pageText()).toMatch(/Median duration.*3(\.0)? s/);
    expect(pageText()).toMatch(/p95 duration.*4(\.0)? s/);
    expect(pageText()).not.toContain('15.6');
  });
});

describe('AC55, AC59: the hosted pages use no words of one machine', () => {
  /** What each column header on the page says when it is hovered or focused. */
  const headerTips = (part: ParentNode) => [...part.querySelectorAll('th .ds-tooltip-anchor')].map((anchor) => {
    fireEvent.mouseEnter(anchor);
    const tip = anchor.querySelector('[role="tooltip"]')?.textContent ?? '';
    fireEvent.mouseLeave(anchor);
    return tip;
  });
  async function openEvidence(hosted: boolean) {
    const Place = as(hosted);
    const { hook, searchHook } = memoryLocation({ path: '/delegation-evidence' });
    render(<Place><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Router hook={hook} searchHook={searchHook}><DelegationEvidencePage /></Router></QueryClientProvider></Place>);
    await waitFor(() => expect(pageText()).toContain('Cloud baseline cost'), SETTLE);
    await waitFor(() => expect(pageText()).toContain('$2.00'), SETTLE);
  }

  it('F49: the hosted Delegation Evidence page names the cost without the word local', async () => {
    await openEvidence(true);
    await waitFor(() => expect(pageText()).toContain('Delegated cost'), SETTLE);
    expect(pageText()).toContain('baseline and saving modelled, run cost measured');
    expect(pageText()).not.toMatch(/\blocal\b|this machine/i);
  });

  it('F49: the local Delegation Evidence page keeps its own words', async () => {
    await openEvidence(false);
    expect(pageText()).toContain('Local / delegated cost');
    expect(pageText()).toContain('baseline and saving modelled, local cost measured');
    expect(pageText()).not.toContain('run cost measured');
  });

  it('F49: the hosted Runs page says neither Local nor this machine for runs on a cloud route', async () => {
    await openRuns('/runs', true);
    fireEvent.click(document.querySelector('tbody tr td[data-label="Task type"]')!);
    expect(screen.getByRole('dialog', { name: 'Selected run' })).toBeInTheDocument();
    expect(pageText()).not.toMatch(/\blocal\b|this machine/i);
  });

  it('F49: no column of the hosted Runs table explains itself with this machine', async () => {
    await openRuns('/runs', true);
    const tips = headerTips(document.querySelector('.local-runs-wrap')!);
    expect(tips.join(' ')).toContain('What the run cost.');
    expect(tips.join(' ')).not.toMatch(/\blocal\b|this machine/i);
  });

  it('F49: nor does a column of its Cost per run chart read as a table', async () => {
    await openRuns('/runs', true);
    fireEvent.click(screen.getByRole('tab', { name: 'Cost per run' }));
    for (const table of screen.getAllByRole('button', { name: /^Show as table/ })) fireEvent.click(table);
    const tips = headerTips(document);
    expect(tips.join(' ')).toContain('What the runs cost, in US dollars.');
    expect(tips.join(' ')).not.toMatch(/\blocal\b|this machine/i);
  });
});
