// @vitest-environment jsdom
// OMN-27474 AC1: the Overview run count, the Runs table row count and the JSON export row count are equal for the same
// window, and the page names what it leaves out when they differ (recorded: Overview 16, export 17).
// The first three cases never render the Runs table, so they stay green when it drops a run; most of the others do.
// Failure modes they catch, each tried against the product code:
//   C1  the Runs table drops a run the Overview counts;
//   C2  the table's pages together miss or repeat a run, or its own total is wrong;
//   C3  the Export JSON button writes other rows than the table lists, or starts no download;
//   C4  the Overview shows the metering count (16) while the table lists 17, in the strip itself or because the page
//       does not tell the strip that its read is complete;
//   F34 a run that crosses midnight UTC is on another day on the Overview than on the Runs table (AC47);
//   F35 a run with no readable time is listed on the Runs table and not counted on the Overview (AC48);
//   F36 an old run rewritten today makes a read that stopped early look complete for today (AC49);
//   F37 the time a run was last written, which "Last run" shows, moves to created_at with its day, or is lost with a
//       created_at that cannot be read.
//   F39 a run placed by its written time is ordered, grouped or shown by a created_at that cannot be read (AC50);
//   F40 a run written before its created_at is unread and missing from a day whose read is called complete (AC51);
//   F41 a run with no readable written time proves how far back a read went (AC51);
//   F42 the Row timestamps caption names another span than the charts beside it draw (AC52);
//   F43 an export changes a served time (AC50).
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/config/generated/data-source-defaults', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/config/generated/data-source-defaults')>()),
  DATA_SOURCE_DEFAULT_MODE: 'http', DATA_SOURCE_DEFAULT_URL: '', DATA_SOURCE_DEFAULT_SQLITE_DB_PATH: '',
  PROJECTION_TENANT_ID_DEFAULT: 'c94fa3c5-ea87-4dbb-a4fc-424343bac7a0', DECISIONS_PAGE_LIMIT_DEFAULT: 0,
}));

import { resetExposureMetadataCache } from '@/data-source/projection-tenant';
import { LocalDashboardPage, RunsTable } from '@/pages/LocalDashboardPage';
import { toInsightRuns } from '@/pages/local/insights';
import { InsightsSection } from '@/pages/local/insight-charts';
import { OverviewStatusStrip } from '@/pages/local/page-overview';
import { compareWindow } from '@/pages/local/insight-aggregates';
import { dayOf } from '@/pages/local/decision-analysis';
import { qualityChangeLine } from '@/pages/local/page-headline';
import { LAST_VISIT_KEY, SinceLastVisit } from '@/pages/local/since-last-visit';
import { runsToCsv, runsToJson, sortRuns } from '@/pages/local/runs-sort-export';

const NOW = Date.parse('2026-12-11T12:00:00Z');
const decisions = Array.from({ length: 17 }, (_, i) => ({
  correlation_id: `corr-${i}`, created_at: '2026-12-11T10:00:00Z', model_name: 'qwen', cost_usd: null,
}));
const meteringRows = [{ window_kind: 'all', window_start: '', as_of: '2026-12-11T09:00:00Z', baseline_model: 'm',
  pricing_manifest_version: '1', baseline_state: 'resolved', runs_total: '16', runs_measured: '0',
  runs_unknown_tokens: '16', runs_unknown_spend: '16', tokens_in: '0', tokens_out: '0' }];
afterEach(() => { cleanup(); window.history.replaceState(null, '', '/'); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });
const readBlob = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.onerror = () => reject(reader.error);
  reader.readAsText(blob);
});
/** A loaded CI runner can take longer than waitFor's default second to settle a whole page. */
const SETTLE = { timeout: 15_000 };
/** The whole run id of every row on the table's current page, read from its run link. */
const listedIds = () => [...document.querySelectorAll('tbody td[data-label="Run"]')]
  .map(cell => cell.querySelector('a')?.getAttribute('title') ?? 'no run link');
/** The run count the Overview strip shows for a window, and the number of runs the Runs page lists for the same one. */
const bothCounts = (rows: readonly unknown[], window: 'all' | 'today' | `day:${string}`) => {
  const overview = render(<OverviewStatusStrip env={null} decisions={rows} routing={null} now={NOW} window={window} complete />);
  const shown = overview.getByText(/^\d+ runs$/).textContent;
  overview.unmount();
  globalThis.window.history.replaceState(null, '',
    window === 'all' ? '/runs' : window === 'today' ? '/runs?window=today' : `/runs?day=${window.slice(4)}`);
  const runs = render(<RunsTable decisions={rows} sessions={[]} now={NOW} syncUrl />);
  const listed = `${listedIds().length} runs`;
  runs.unmount();
  return { overview: shown, runs: listed };
};

describe('OMN-27474 AC1 run count agrees across Overview, Runs and export', () => {
  it('shows the Runs table count (17) when the complete read holds more rows than the metering summary (16), and names the gap', () => {
    const { container } = render(<OverviewStatusStrip env={null} decisions={decisions} routing={null} now={NOW}
      window="all" metering={meteringRows} complete />);
    const text = container.textContent ?? '';
    expect(text).toContain('17 runs');
    expect(text).not.toContain('16 runs');
    expect(text).toContain('metering summary counts 16');
    expect(JSON.parse(runsToJson(decisions))).toHaveLength(17);
  });
  it('names nothing extra when the counts agree', () => {
    const { container } = render(<OverviewStatusStrip env={null} decisions={decisions.slice(0, 16)} routing={null} now={NOW}
      window="all" metering={meteringRows} complete />);
    expect(container.textContent).toContain('16 runs');
    expect(container.textContent).not.toContain('metering summary counts');
  });
  it('keeps the metering count when the read is not complete', () => {
    const { container } = render(<OverviewStatusStrip env={null} decisions={decisions.slice(0, 5)} routing={null} now={NOW}
      window="all" metering={meteringRows} complete={false} />);
    expect(container.textContent).toContain('16 runs');
  });
  it('lists on the Runs table, over all its pages, and exports from its button the same 17 runs the Overview counts', async () => {
    const exported: Blob[] = [];
    vi.stubGlobal('URL', Object.assign(class extends URL {}, {
      createObjectURL: (blob: Blob) => { exported.push(blob); return 'blob:test'; }, revokeObjectURL: () => {} }));
    const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const ids = decisions.map(run => run.correlation_id).sort();

    const overview = render(<OverviewStatusStrip env={null} decisions={decisions} routing={null} now={NOW}
      window="all" metering={meteringRows} complete />);
    expect(screen.getByText('17 runs')).toBeInTheDocument();
    overview.unmount();

    render(<RunsTable decisions={decisions} sessions={[]} now={NOW} pageSize={10} />);
    const listed = listedIds();
    expect(listed).toHaveLength(10);
    expect(screen.getByText('Runs 1–10 of 17')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    listed.push(...listedIds());
    expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();
    expect(listed).toHaveLength(17);
    expect([...listed].sort()).toEqual(ids);

    fireEvent.click(screen.getByRole('button', { name: 'Export JSON' }));
    fireEvent.click(screen.getByRole('button', { name: 'Download JSON' }));
    expect(exported).toHaveLength(1);
    expect(download).toHaveBeenCalledOnce();
    const rows = JSON.parse(await readBlob(exported[0]!)) as Array<{ correlation_id: string }>;
    expect(rows).toHaveLength(17);
    expect(rows.map(row => row.correlation_id).sort()).toEqual(ids);
  });
  it('shows 17 on the Overview page and lists 17 on the Runs page when both read the same served runs', async () => {
    // Only fetch and the config defaults are stubbed: the pages read, page and bind the rows themselves.
    const tenant = 'c94fa3c5-ea87-4dbb-a4fc-424343bac7a0';
    const rows: Record<string, unknown[]> = {
      'onex.snapshot.projection.delegation.decisions.v1': decisions.map(run => ({ ...run, written_at: run.created_at, data_source: 'real', tenant_id: tenant })),
      'onex.snapshot.projection.metering-summary.v1': meteringRows.map(row => ({ ...row, tenant_id: tenant })),
    };
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    vi.stubEnv('VITE_DATA_SOURCE', 'http');
    resetExposureMetadataCache();
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const { pathname } = new URL(String(input), 'http://127.0.0.1');
      if (pathname === '/projections') return json({ topics: Object.keys(rows).map(topic => ({
        topic, status: 'ok', bus_backed: true, backing: 'bus', tenant_column: 'tenant_id', tenant_scoped: true })) });
      const served = rows[decodeURIComponent(pathname.replace(/^\/projection\//, ''))];
      return served ? json({ rows: served, row_count: served.length }) : json({ error: 'unknown_topic' }, 404);
    }));

    const overview = render(<LocalDashboardPage pageName="overview" />);
    await waitFor(() => expect(screen.getByTestId('runs-count-gap')).toHaveTextContent('metering summary counts 16'), SETTLE);
    expect(screen.getByText('17 runs')).toBeInTheDocument();
    overview.unmount();

    render(<LocalDashboardPage pageName="runs" />);
    await waitFor(() => expect(listedIds()).toHaveLength(17), SETTLE);
    expect(listedIds().sort()).toEqual(decisions.map(run => run.correlation_id).sort());
  });
});

describe('OMN-27474 AC47 to AC49 a run is on one UTC day on both pages', () => {
  const sameDay = decisions.slice(1).map(run => ({ ...run, written_at: '2026-12-11T10:00:05Z' }));
  const crossing = { ...decisions[0]!, created_at: '2026-12-10T23:59:00Z', written_at: '2026-12-11T00:01:00Z' };

  it('AC47: counts a run that crosses midnight UTC on the day it was created, on both pages', () => {
    const rows = [crossing, ...sameDay];
    expect(bothCounts(rows, 'today')).toEqual({ overview: '16 runs', runs: '16 runs' });
    expect(bothCounts(rows, 'day:2026-12-10')).toEqual({ overview: '1 runs', runs: '1 runs' });
    expect(bothCounts(rows, 'all')).toEqual({ overview: '17 runs', runs: '17 runs' });
  });
  it('AC47: the charts read the same day and hour, and the time last written is kept', () => {
    expect(toInsightRuns([crossing])).toMatchObject([{ day: '2026-12-10', hour: 23, at: Date.parse('2026-12-11T00:01:00Z') }]);
  });
  it.each([null, '', 'not a time'])('AC47: a run whose created_at is %j is placed by the time it was written, on both pages', (created) => {
    const run = { ...decisions[0]!, created_at: created, written_at: '2026-12-11T11:59:00Z' };
    expect(bothCounts([run, ...sameDay], 'today')).toEqual({ overview: '17 runs', runs: '17 runs' });
    // It is still the newest run read, so "Last run" and "Since your last visit" do not lose it.
    expect(toInsightRuns([run])).toMatchObject([{ day: '2026-12-11', hour: 11, at: Date.parse('2026-12-11T11:59:00Z') }]);
  });
  it.each([null, 'not a time'])('AC48: counts a run whose time is %s for all time and on no day, on both pages', (time) => {
    const rows = [{ ...decisions[0]!, created_at: time }, ...sameDay];
    expect(bothCounts(rows, 'all')).toEqual({ overview: '17 runs', runs: '17 runs' });
    expect(bothCounts(rows, 'today')).toEqual({ overview: '16 runs', runs: '16 runs' });
  });
  it('AC49: a read that stopped early is not complete for today because it holds an old run rewritten today', () => {
    const rewritten = { ...decisions[0]!, created_at: '2026-12-01T10:00:00Z', written_at: '2026-12-11T11:00:00Z' };
    render(<OverviewStatusStrip env={null} decisions={[rewritten, ...sameDay.slice(0, 5)]} routing={null} now={NOW} window="today"
      metering={[{ ...meteringRows[0]!, window_kind: 'day', window_start: '2026-12-11', runs_total: '40' }]} complete={false} />);
    expect(screen.getByText('40 runs')).toBeInTheDocument();
  });
});

describe('OMN-27474 AC50 the Runs table orders, shows and groups a run by the time that places it', () => {
  const times = () => [...document.querySelectorAll('tbody td[data-label="Time"]')].map(cell => cell.querySelector('time')?.getAttribute('datetime') ?? cell.textContent);
  const older = { ...decisions[1]!, created_at: '2026-12-11T09:00:00Z', written_at: '2026-12-11T09:00:05Z' };
  const oldest = { ...decisions[2]!, created_at: '2026-12-10T09:00:00Z', written_at: '2026-12-10T09:00:05Z' };
  const older2 = { ...decisions[3]!, created_at: '2026-12-11T08:00:00Z', written_at: '2026-12-11T08:00:05Z' };
  // The run sits between two others of its day, so the day rule must read its time both for its own row and the next.
  it.each([null, '', 'not a time'])('AC50: a run whose created_at is %j is listed and shown at its written time', (created) => {
    const run = { ...decisions[0]!, created_at: created, written_at: '2026-12-11T08:30:00Z' };
    window.history.replaceState(null, '', '/runs');
    render(<RunsTable decisions={[oldest, run, older2, older]} sessions={[]} now={NOW} syncUrl />);
    expect(listedIds()).toEqual(['corr-1', 'corr-0', 'corr-3', 'corr-2']);
    expect(times()).toEqual(['2026-12-11T09:00:00Z', '2026-12-11T08:30:00Z', '2026-12-11T08:00:00Z', '2026-12-10T09:00:00Z']);
    expect([...document.querySelectorAll('tbody tr')].map(row => row.hasAttribute('data-day-start'))).toEqual([true, false, false, true]);
  });
  it.each(['asc', 'desc'] as const)('AC50: sorting by time (%s) puts that run in its place', (dir) => {
    const run = { ...decisions[0]!, created_at: 'not a time', written_at: '2026-12-11T08:00:00Z' };
    const ids = sortRuns([older, oldest, run], 'created', dir, () => undefined).map(row => row.correlation_id);
    expect(ids).toEqual(dir === 'asc' ? ['corr-2', 'corr-0', 'corr-1'] : ['corr-1', 'corr-0', 'corr-2']);
  });
});

describe('OMN-27474 AC50 the rest of the rule', () => {
  const at = (id: number, created: unknown, written: unknown) => ({ ...decisions[id]!, created_at: created, written_at: written });
  const a = at(1, '2026-12-11T09:00:00Z', '2026-12-11T09:00:05Z'); const b = at(2, '2026-12-10T09:00:00Z', '2026-12-10T09:00:05Z');
  it('AC50: a run created after it was written is ordered and shown at its written time', () => {
    window.history.replaceState(null, '', '/runs');
    render(<RunsTable decisions={[at(0, '2026-12-11T11:00:00Z', '2026-12-11T08:00:00Z'), a, b]} sessions={[]} now={NOW} syncUrl />);
    expect(listedIds()).toEqual(['corr-1', 'corr-0', 'corr-2']);
    expect(document.querySelectorAll('tbody td[data-label="Time"] time')[1]?.getAttribute('datetime')).toBe('2026-12-11T08:00:00Z');
  });
  it('AC50: the run details show the time that places the run', () => {
    window.history.replaceState(null, '', '/runs');
    render(<RunsTable decisions={[at(0, 'not a time', '2026-12-11T09:30:00Z')]} sessions={[]} now={NOW} syncUrl />);
    fireEvent.click(document.querySelector('tbody tr')!);
    expect(document.querySelector('.local-run-selected-facts')?.innerHTML).toContain('2026-12-11T09:30:00Z');
  });
  it('AC50 (guard): runs with neither time stay last, in the table and in both sort directions', () => {
    const none = at(0, 'not a time', null); const none2 = at(3, null, null);
    window.history.replaceState(null, '', '/runs');
    render(<RunsTable decisions={[none, b, none2, a]} sessions={[]} now={NOW} syncUrl />);
    expect(listedIds()).toEqual(['corr-1', 'corr-2', 'corr-0', 'corr-3']);
    for (const dir of ['asc', 'desc'] as const) {
      expect(sortRuns([none, b, none2, a], 'created', dir, () => undefined).slice(2).map(row => row.correlation_id)).toEqual(['corr-0', 'corr-3']);
    }
  });
  it('AC50 (guard): the exports keep the served times', () => {
    const run = at(0, 'not a time', '2026-12-11T09:30:00Z');
    expect(JSON.parse(runsToJson([run]))).toEqual([run]);
    expect(runsToCsv([run])).toContain('not a time');
  });
});

describe('OMN-27474 AC51 a read called complete for a window misses no run of it', () => {
  const early = { ...decisions[0]!, created_at: '2026-12-11T00:01:00Z', written_at: '2026-12-10T23:59:00Z' };
  const today = { ...decisions[1]!, created_at: '2026-12-11T10:00:00Z', written_at: '2026-12-11T10:00:05Z' };
  const before = { ...decisions[2]!, created_at: '2026-12-10T23:59:20Z', written_at: '2026-12-10T23:59:30Z' };
  it('AC51: a run written before its created_at is on the day it was written, on both pages', () => {
    expect(bothCounts([today, before, early], 'today')).toEqual({ overview: '1 runs', runs: '1 runs' });
    expect(bothCounts([today, before, early], 'day:2026-12-10')).toEqual({ overview: '2 runs', runs: '2 runs' });
  });
  it('AC51: the count of a read that stopped early, where it is called complete, is the count of the whole read', () => {
    const count = (rows: readonly unknown[], complete: boolean) => {
      const view = render(<OverviewStatusStrip env={null} decisions={rows} routing={null} now={NOW} window="today" complete={complete} />);
      const text = view.getByText(/^\d+ runs$/).textContent; view.unmount(); return text;
    };
    expect(count([today, before], false)).toBe(count([today, before, early], true));
  });
  it.each([null, 'not a time'])('AC51: an old run whose written_at is %j does not make a read that stopped early complete', (written) => {
    const undated = { ...decisions[3]!, created_at: '2026-12-01T10:00:00Z', written_at: written };
    render(<OverviewStatusStrip env={null} decisions={[undated, today]} routing={null} now={NOW} window="today"
      metering={[{ ...meteringRows[0]!, window_kind: 'day', window_start: '2026-12-11', runs_total: '40' }]} complete={false} />);
    expect(screen.getByText('40 runs')).toBeInTheDocument();
  });
});

describe('OMN-27474 AC51 the other places that judge or place by the same rule', () => {
  const undated = { ...decisions[0]!, created_at: '2026-11-01T10:00:00Z', written_at: null };
  const today = { ...decisions[1]!, created_at: '2026-12-11T10:00:00Z', written_at: '2026-12-11T10:00:05Z' };
  it('AC51: a run with no written time does not prove the previous window was read', () => {
    expect(compareWindow([undated, today], NOW, 7).previousComplete).toBe(false);
  });
  it('AC51: a run with no written time does not prove the read spans the last visit', () => {
    window.localStorage.setItem(LAST_VISIT_KEY, String(Date.parse('2026-12-11T09:00:00Z')));
    const { container } = render(<SinceLastVisit decisions={[undated, today]} now={NOW} capped />);
    window.localStorage.removeItem(LAST_VISIT_KEY);
    expect(container.textContent).toContain('1+ new runs');
  });
  const graded = (id: number, created: string, written: string, passed: boolean) => ({ ...decisions[id]!, created_at: created, written_at: written, quality_gate_passed: passed });
  const early = graded(2, '2026-12-05T00:01:00Z', '2026-12-04T23:59:00Z', false);
  it('AC51: Usage places a run written before its created_at on the day it was written', () => {
    expect(dayOf(early)).toBe('2026-12-04');
  });
  it('AC51: the quality change line places that run on the same day', () => {
    const rows = [graded(3, '2026-11-28T10:00:00Z', '2026-11-28T10:00:05Z', true), early, graded(4, '2026-12-11T10:00:00Z', '2026-12-11T10:00:05Z', true)];
    expect(qualityChangeLine(rows, { kind: 'days', days: 7 } as Parameters<typeof qualityChangeLine>[1], NOW)).toBe('Last 7 days: +50.0 pts vs previous 7 days');
  });
});

describe('OMN-27474 AC52 the Row timestamps caption covers the times the charts beside it use', () => {
  it('AC52: starts at the created time of a run that crosses midnight UTC', () => {
    const crossing = { ...decisions[0]!, created_at: '2026-12-10T23:59:00Z', written_at: '2026-12-11T00:01:00Z' };
    const { container } = render(<InsightsSection decisions={[...decisions.slice(1), crossing]} now={NOW} view="analysis" complete />);
    expect(container.textContent).toContain('Row timestamps: 2026-12-10 23:59:00–2026-12-11 10:00:00 UTC');
  });
});
