// @vitest-environment jsdom
// OMN-27629 item 5: with 5 real runs and 3 fixture runs served, every page counts the same 5 and says 3 are hidden.
// Recorded 2026-12-15 17:40Z: Overview 5 runs while Runs and Usage counted 8 for the same window.
// Real data path as LocalDashboardPage.unserved-lookup.test.tsx: only fetch is stubbed.
//
// Amendment 13 A3 (29 December): Workflow, opened without a run, takes the newest real run. Failure modes:
//   A3-1, A3-2  the newest row is a fixture, an experiment or an unknown source, and Workflow opens it;
//   A3-3        only fixture runs are served, and Workflow opens one, or drops the empty page or the note;
//   A3-4        the runs list answers after the read deadline, and that answer still picks the fixture;
//   A3-5        the page and the loader pick different runs: a refresh with a newer fixture and a failed read of the
//               steps then takes the last good steps of the real run off the screen;
//   A3-6        a fixture run opened by its own address no longer opens;
//   A3-7        a row with no data_source, or a blank one, is passed over as if it were a fixture;
//   A3-8        a refresh brings a newer fixture, and the page leaves the real run;
//   A3-9        a failed read of the runs list is shown as "No runs yet";
//   A3-10       Usage shows another run count than the summary serves, or no note.
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/config/generated/data-source-defaults', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/config/generated/data-source-defaults')>()),
  DATA_SOURCE_DEFAULT_MODE: 'http',
  DATA_SOURCE_DEFAULT_URL: '',
  DATA_SOURCE_DEFAULT_SQLITE_DB_PATH: '',
  PROJECTION_TENANT_ID_DEFAULT: 'c94fa3c5-ea87-4dbb-a4fc-424343bac7a0',
  REFRESH_INTERVAL_SECONDS_DEFAULT: 30,
  DECISIONS_PAGE_LIMIT_DEFAULT: 0,
}));

import { LocalDashboardPage } from '@/pages/LocalDashboardPage';
import { resetExposureMetadataCache } from '@/data-source/projection-tenant';
import { requestLocalPageRefresh } from '@/services/local-page-refresh';

const DECISIONS = 'onex.snapshot.projection.delegation.decisions.v1';
const RUN_TRACE = 'onex.snapshot.projection.run-trace.v1';
const METERING = 'onex.snapshot.projection.metering-summary.v1';
const USAGE = 'onex.snapshot.projection.usage-by-model-day.v1';
const row = (id: string, data_source: string, minute: number) => ({
  correlation_id: id, written_at: `2026-12-15T10:${String(minute).padStart(2, '0')}:00Z`, created_at: `2026-12-15T10:${String(minute).padStart(2, '0')}:00Z`,
  quality_gate_passed: true, quality_gate_detail: 'completed', model_name: 'Qwen3.8-27B', latency_ms: 813, terminal_ok: 1,
  tokens_input: 162, tokens_output: 52, task_type: 'summarization', cost_tier_name: 'local', actual_score: '1.000',
  data_source, backend_id: 'local-coder', host: 'lab', cost_tier_type: 'local',
});
const rows = (fixtures: number) => [
  ...Array.from({ length: 5 }, (_, i) => row(`real-run-${i}`, 'real', i)),
  ...Array.from({ length: fixtures }, (_, i) => row(`fixture-run-${i}`, 'fixture', 10 + i)),
];
type Served = { correlation_id: string };
const step = (id: string) => ({
  correlation_id: id, step_sequence: 1, step_kind: 'request', started_at: '2026-12-15T10:00:00Z', duration_ms: 5,
  outcome: 'ok', failure_cause: null, backend_id: null, model_id: null, attempt_number: null, reason: `task of ${id}`,
  candidates: null, failing_step_sequence: null,
});
/** The served summary counts 7 runs while the list serves 5 real ones, so a figure counted from the list shows. */
const summary = (window_kind: string, window_start: string) => ({
  window_kind, window_start, window_end: '2026-12-15T23:59:59Z', as_of: '2026-12-15T10:30:00Z',
  baseline_model: 'claude-sonnet-5-5', pricing_manifest_version: '3', baseline_state: 'resolved', runs_total: 7,
  runs_measured: 7, runs_unknown_tokens: 0, runs_unknown_spend: 0, tokens_in: 810, tokens_out: 260,
  spend_usd: '0.0068', counterfactual_usd: '1.20', savings_usd: '1.19',
});
const lab = {
  served: rows(3) as unknown[],
  /** The exposures the runtime serves besides the runs list. */
  also: [] as string[],
  /** When set, the runs list waits for it before it answers. */
  held: null as Promise<void> | null,
  listFails: false,
  /** When true, a read of a run's steps answers 500. */
  stepsFail: false,
  /** The run every run-trace.v1 read asked for, in order. */
  traced: [] as Array<string | null>,
};

beforeEach(() => {
  vi.stubEnv('VITE_DATA_SOURCE', 'http');
  resetExposureMetadataCache();
  Object.assign(lab, { served: rows(3), also: [], held: null, listFails: false, stepsFail: false, traced: [] });
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://127.0.0.1:47695');
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (url.pathname === '/projections') {
      return json({ topics: [DECISIONS, ...lab.also].map((topic) => ({ topic, status: 'ok', bus_backed: true, backing: 'bus', tenant_column: 'tenant_id', tenant_scoped: true })) });
    }
    const topic = decodeURIComponent(url.pathname.replace(/^\/projection\//, ''));
    const asked = url.searchParams.get('correlation_id');
    if (topic === DECISIONS) {
      if (asked === null && lab.held) await lab.held;
      if (asked === null && lab.listFails) return json({ error: 'projection_database_unavailable', topic }, 500);
      const answer = asked === null ? lab.served : lab.served.filter((served) => (served as Served).correlation_id === asked);
      return json({ rows: answer, row_count: answer.length });
    }
    if (topic === RUN_TRACE && lab.also.includes(RUN_TRACE)) {
      lab.traced.push(asked);
      if (lab.stepsFail) return json({ error: 'projection_database_unavailable', topic }, 500);
      return json({ rows: asked === null ? [] : [step(asked)], row_count: asked === null ? 0 : 1 });
    }
    if (topic === METERING && lab.also.includes(METERING)) {
      return json({ rows: [summary('all', ''), summary('day', '2026-12-15')], row_count: 2 });
    }
    if (topic === USAGE && lab.also.includes(USAGE)) {
      return json({ rows: [{ usage_day: '2026-12-15', model_id: 'Qwen3.8-27B', input_tokens: 810, output_tokens: 260, call_count: 7 }], row_count: 1 });
    }
    return json({ error: 'unknown_topic', topic }, 404);
  }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); window.history.replaceState(null, '', '/'); });

describe('fixture runs on the local pages (OMN-27629 item 5)', () => {
  it('runs: lists the 5 real runs, not the fixture runs, and says 3 are hidden', async () => {
    const { container } = render(<LocalDashboardPage pageName="runs" />);
    expect((await screen.findByTestId('fixtures-hidden')).textContent).toContain('3 fixture runs hidden');
    await waitFor(() => expect(container.textContent).toContain('real-run-0'));
    expect(container.textContent).not.toContain('fixture-run-0');
  });
  it('overview: counts 5 runs, not 8, and says 3 fixture runs are hidden', async () => {
    const { container } = render(<LocalDashboardPage pageName="overview" />);
    expect((await screen.findByTestId('fixtures-hidden')).textContent).toContain('3 fixture runs hidden');
    await waitFor(() => expect(container.textContent).toMatch(/\b5 runs\b/));
    expect(container.textContent).not.toMatch(/\b8 runs\b/);
  });
  it('says nothing when no fixture run was served', async () => {
    lab.served = rows(0);
    const { container } = render(<LocalDashboardPage pageName="runs" />);
    await waitFor(() => expect(container.textContent).toContain('real-run-0'));
    expect(screen.queryByTestId('fixtures-hidden')).toBeNull();
  });
  it('names one hidden fixture run in the singular', async () => {
    lab.served = rows(1);
    render(<LocalDashboardPage pageName="runs" />);
    expect((await screen.findByTestId('fixtures-hidden')).textContent).toContain('1 fixture run hidden');
  });
});

describe('the run Workflow opens by itself (OMN-27629 Amendment 13 A3)', () => {
  const text = () => document.body.textContent ?? '';
  beforeEach(() => { lab.also = [RUN_TRACE]; });

  it.each(['fixture', 'experiment', 'mystery'])('A3-1, A3-2: a newer %s run is passed over for the newest real run and its steps', async (source) => {
    lab.served = [...rows(0), row('newer-run', source, 30)];
    render(<LocalDashboardPage pageName="workflow" />);
    await waitFor(() => expect(lab.traced.length).toBeGreaterThan(0));
    await waitFor(() => expect(text()).toContain('task of real-run-4'));
    expect(text()).toContain('Run real-run-4');
    expect(lab.traced).toEqual(['real-run-4']);
    expect(text()).not.toContain('newer-run');
  });

  it.each([3, 100])('A3-3: with only %i fixture runs it shows the empty page and the note, and opens none', async (count) => {
    lab.served = Array.from({ length: count }, (_, i) => row(`fixture-run-${i}`, 'fixture', i % 60));
    render(<LocalDashboardPage pageName="workflow" />);
    expect((await screen.findByTestId('fixtures-hidden')).textContent).toContain(`${count} fixture runs hidden`);
    await waitFor(() => expect(text()).toContain('No runs yet'));
    expect(text()).not.toContain('fixture-run-');
    expect(lab.traced).toEqual([]);
  });

  it('A3-4: a runs list that answers after the read deadline opens the newest real run', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    let release = () => {};
    lab.held = new Promise<void>((resolve) => { release = resolve; });
    const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    render(<LocalDashboardPage pageName="workflow" />);
    await pass(6_000);
    expect(text()).not.toContain('Run real-run-4');
    release();
    for (let turn = 0; turn < 10; turn += 1) await pass(50);
    expect(lab.traced).toEqual(['real-run-4']);
    expect(text()).toContain('task of real-run-4');
    expect(text()).not.toContain('fixture-run-');
  });

  it('A3-5: a refresh with a newer fixture run and a failed read of the steps keeps the last good steps', async () => {
    lab.served = rows(0);
    render(<LocalDashboardPage pageName="workflow" />);
    await waitFor(() => expect(text()).toContain('task of real-run-4'));
    lab.served = rows(3);
    lab.stepsFail = true;
    act(() => { requestLocalPageRefresh(); });
    await screen.findByTestId('fixtures-hidden');
    await waitFor(() => expect(text()).toContain('HTTP 500'));
    expect(text()).toContain('task of real-run-4');
  });

  it('A3-6: a fixture run opened by its own address still opens, with its steps and its result', async () => {
    window.history.replaceState(null, '', '/workflow?correlation_id=fixture-run-0');
    render(<LocalDashboardPage pageName="workflow" syncUrl />);
    await waitFor(() => expect(text()).toContain('task of fixture-run-0'));
    expect(text()).toContain('Run fixture-run-0');
    await waitFor(() => expect(text()).toContain('Quality score1.000'));
  });

  it.each([['no', undefined], ['a blank', '']])('A3-7: a newest run with %s data_source counts as real and opens', async (_name, source) => {
    lab.served = [...rows(3), { ...row('unmarked-run', 'real', 30), data_source: source }];
    render(<LocalDashboardPage pageName="workflow" />);
    await waitFor(() => expect(text()).toContain('task of unmarked-run'));
  });

  it('A3-8: a newer fixture run that arrives with a refresh does not replace the real run', async () => {
    lab.served = rows(0);
    render(<LocalDashboardPage pageName="workflow" />);
    await waitFor(() => expect(text()).toContain('task of real-run-4'));
    lab.served = rows(3);
    act(() => { requestLocalPageRefresh(); });
    await screen.findByTestId('fixtures-hidden');
    await waitFor(() => expect(lab.traced.length).toBeGreaterThan(1));
    expect(new Set(lab.traced)).toEqual(new Set(['real-run-4']));
    expect(text()).toContain('task of real-run-4');
  });

  it('A3-9: a runs list that cannot be read is not called "No runs yet"', async () => {
    lab.listFails = true;
    render(<LocalDashboardPage pageName="workflow" />);
    await waitFor(() => expect(text()).toContain('HTTP 500'));
    expect(text()).not.toContain('No runs yet');
  });
});

describe('the run counts on Usage (OMN-27629 Amendment 13 A3)', () => {
  it('A3-10: shows the count the summary serves, analyses only the real runs, and says 3 are hidden', async () => {
    lab.also = [METERING, USAGE];
    render(<LocalDashboardPage pageName="usage" />);
    expect((await screen.findByTestId('fixtures-hidden')).textContent).toContain('3 fixture runs hidden');
    const day = await screen.findByRole('row', { name: /^Dec 15 \$1\.19/ });
    expect(day).toHaveTextContent(/7$/);
    await waitFor(() => expect(document.body.textContent).toContain('From all 5 served runs'));
  });
});
