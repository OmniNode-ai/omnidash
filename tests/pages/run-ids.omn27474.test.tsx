// @vitest-environment jsdom
// OMN-27474 AC57 (spec revision 13): two runs with different correlation ids show two different ids on the Runs page, in
// run details and in the JSON export.
//
// A run id is a time-ordered UUID, so runs minted together share their leading characters. omnidash#558 made the table
// keep the last 8 characters; before it, the two ids below read alike in the table. The test it added renders the run
// link alone. These cases open the whole Runs page: only fetch, the config defaults and the file download are stubbed.
//
// Failure modes, from the spec and the criterion's falsifier:
//   F52  two ids look the same in the table although the link alone is right (another shortening). Text cut off by the
//        column width is not seen here: jsdom has no layout;
//   F52a the run details name the other run, or an id that is not whole;
//   F52b the JSON export holds one id twice, a shortened id, or lacks one of the two.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('echarts-for-react/lib/core', () => ({ default: () => <div data-testid="served-chart" /> }));
vi.mock('@/config/generated/data-source-defaults', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/config/generated/data-source-defaults')>()),
  DATA_SOURCE_DEFAULT_MODE: 'http', DATA_SOURCE_DEFAULT_URL: '', DATA_SOURCE_DEFAULT_SQLITE_DB_PATH: '',
  PROJECTION_TENANT_ID_DEFAULT: 'c94fa3c5-ea87-4dbb-a4fc-424343bac7a0', DECISIONS_PAGE_LIMIT_DEFAULT: 100,
}));

import { resetExposureMetadataCache } from '@/data-source/projection-tenant';
import { HostedReaderContext } from '@/hooks/useHostedDashboard';
import { LocalDashboardPage } from '@/pages/LocalDashboardPage';

const TENANT = 'c94fa3c5-ea87-4dbb-a4fc-424343bac7a0';
const DECISIONS = 'onex.snapshot.projection.delegation.decisions.v1';
const NOW = Date.parse('2026-12-28T17:30:00Z');
const SETTLE = { timeout: 15_000 };
/** Minted in the same millisecond: the first 24 and the last 4 characters are the same. */
const TOGETHER = ['019b1c2e-7a10-7c3d-8e41-5f6a7b8c11aa', '019b1c2e-7a10-7c3d-8e41-9d2e4c6f11aa'] as const;
const IDS = [...TOGETHER, '019b1c2f-0b52-7d10-9a77-1c2d3e4f5a6b'];
const rows = IDS.map((id, i) => ({
  projection_cursor: i + 1, correlation_id: id, tenant_id: TENANT, data_source: 'real', model_name: 'model-a',
  created_at: '2026-12-28T17:00:00Z', written_at: '2026-12-28T17:00:00Z', cost_tier_name: 'tenant_overlay', task_type: 'summarization',
  quality_gate_passed: true, terminal_ok: true, quality_gate_detail: 'completed', execution_ms: 4000, latency_ms: 900,
  tokens_input: 100, tokens_output: 50, cost_usd: 0,
}));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const readBlob = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.onerror = () => reject(reader.error);
  reader.readAsText(blob);
});

let exported: Blob[] = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  exported = [];
  vi.stubEnv('VITE_DATA_SOURCE', 'http');
  resetExposureMetadataCache();
  vi.stubGlobal('URL', Object.assign(class extends URL {}, {
    createObjectURL: (blob: Blob) => { exported.push(blob); return 'blob:test'; }, revokeObjectURL: () => {} }));
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const { pathname } = new URL(String(input), 'http://127.0.0.1');
    if (pathname === '/projections') return json({ topics: [{ topic: DECISIONS, status: 'ok', bus_backed: true, backing: 'bus', tenant_column: 'tenant_id', tenant_scoped: true }] });
    return pathname.endsWith(encodeURIComponent(DECISIONS)) || pathname.endsWith(DECISIONS)
      ? json({ rows, row_count: rows.length, truncated: false, next_cursor: null }) : json({ error: 'unknown_topic' }, 404);
  }));
});
afterEach(() => {
  cleanup(); window.history.replaceState(null, '', '/');
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks();
});

const runCells = () => [...document.querySelectorAll<HTMLElement>('.local-runs-wrap tbody td[data-label="Run"]')];
async function openRuns(hosted: boolean) {
  window.history.replaceState(null, '', '/runs');
  render(<HostedReaderContext.Provider value={async () => hosted}><LocalDashboardPage pageName="runs" syncUrl /></HostedReaderContext.Provider>);
  await waitFor(() => expect(runCells()).toHaveLength(IDS.length), SETTLE);
  // Only the hosted page says which columns the cloud does not record, so each case ran on the page it names.
  await waitFor(() => expect(screen.queryByTestId('cloud-unrecorded')?.textContent ?? null)
    .toBe(hosted ? 'Backend and host are not recorded for cloud runs yet.' : null), SETTLE);
}

describe.each([['local', false], ['hosted', true]] as const)('AC57: runs minted together keep two ids on the %s Runs page', (_, hosted) => {
  it('F52: in the table, as shown and as read out', async () => {
    await openRuns(hosted);
    const shown = runCells().map(cell => cell.textContent);
    expect(new Set(shown).size).toBe(IDS.length);
    const links = runCells().map(cell => within(cell).getByRole('link'));
    expect(links.map(link => link.getAttribute('aria-label')).sort()).toEqual([...IDS].sort());
    // Each link leads to its own run, and the short text is a part of that run's id.
    for (const link of links) {
      const id = link.getAttribute('aria-label')!;
      expect(link.getAttribute('href')).toContain(id);
      const [head, tail] = link.textContent!.split('…');
      expect(id.startsWith(head!) && id.endsWith(tail!)).toBe(true);
    }
  });

  it('F52a: in the run details, each with its own whole id', async () => {
    await openRuns(hosted);
    for (const id of TOGETHER) {
      fireEvent.click(screen.getByRole('link', { name: id }).closest('tr')!);
      const dialog = screen.getByRole('dialog', { name: 'Selected run' });
      expect(within(dialog).getByText(id)).toBeInTheDocument();
      expect(dialog.textContent).not.toContain(TOGETHER.find(other => other !== id)!);
      expect(within(dialog).getByRole('link', { name: /Open full run/ }).getAttribute('href')).toContain(id);
      fireEvent.keyDown(dialog, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Selected run' })).toBeNull());
    }
  });

  it('F52b: in the JSON export, whole and once each', async () => {
    await openRuns(hosted);
    fireEvent.click(screen.getByRole('button', { name: 'Export JSON' }));
    fireEvent.click(screen.getByRole('button', { name: 'Download JSON' }));
    expect(exported).toHaveLength(1);
    const ids = (JSON.parse(await readBlob(exported[0]!)) as Array<{ correlation_id: string }>).map(row => row.correlation_id);
    expect(ids.sort()).toEqual([...IDS].sort());
  });
});
