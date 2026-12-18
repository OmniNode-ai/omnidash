// @vitest-environment jsdom
// OMN-27474 spec r5 AC12: on the hosted dashboard the Runs table drops a column the cloud records for no run, and
// says so once; a column one run fills stays, the local dashboard never drops one, and the export keeps every field.
// Failure modes written before the fix (each fails on aa1ff2d5 unless marked as a guard):
//   F7 a cloud Runs table shows Backend, Host and Duration columns that read "Not recorded" or "Not measured" on
//      every row (dev.dash.omninode.ai, 19 of 19 runs, 2026-12-18);
//   F8 a column is dropped when ONE run fills it, on the local dashboard, or from the CSV/JSON export (guards).
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

vi.mock('echarts-for-react/lib/core', () => ({ default: () => <div data-testid="served-chart" /> }));
vi.mock('@/theme', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useTheme: () => ({ theme: 'light', setTheme: () => {}, availableThemes: ['light', 'dark'] }),
}));

import { HostedReaderContext } from '@/hooks/useHostedDashboard';
import { runsToCsv, runsToJson } from '@/pages/local/runs-sort-export';
import { RunsTable } from './LocalDashboardPage';

const NOW = Date.parse('2026-12-18T12:00:00Z');
const NOTE = 'Backend, host and whole-run time are not recorded for cloud runs yet.';
const as = (hosted: boolean) => function Hosted({ children }: { children: ReactNode }) {
  return <HostedReaderContext.Provider value={async () => hosted}>{children}</HostedReaderContext.Provider>;
};
/** A cloud run as dev.dash serves it: model, route and tokens, but no backend, host or whole-run time. */
function cloudRun(index: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const at = new Date(NOW - index * 60_000).toISOString();
  return { correlation_id: `cloud-${index}`, written_at: at, created_at: at, model_name: 'nvidia/nemotron-3.5-super-vl:free',
    quality_gate_passed: 1, terminal_ok: 1, task_type: 'summarization', tokens_input: 281, tokens_output: 202,
    cost_tier_name: 'tenant_overlay', backend_id: null, host: null, latency_ms: null, execution_ms: null,
    delegation_latency_ms: 15636, ...extra };
}
const columns = () => [...document.querySelectorAll('table th[data-column]')].map(th => th.getAttribute('data-column'));

async function renderTable(hosted: boolean, decisions: Record<string, unknown>[]) {
  const Wrapper = as(hosted);
  render(<Wrapper><RunsTable decisions={decisions} sessions={[]} now={NOW} /></Wrapper>);
  await act(async () => { await Promise.resolve(); });
}
afterEach(() => cleanup());

describe('F7: hosted, every run lacks the field', () => {
  it('drops Backend, Host and Duration and says why once', async () => {
    await renderTable(true, [cloudRun(0), cloudRun(1), cloudRun(2)]);
    await waitFor(() => expect(columns()).not.toContain('duration'));
    expect(columns()).not.toContain('backend');
    expect(columns()).not.toContain('host');
    expect(screen.getAllByText(NOTE)).toHaveLength(1);
    // Every row still has as many cells as the header has columns.
    for (const row of document.querySelectorAll('table tbody tr')) {
      expect(row.querySelectorAll('td').length).toBe(columns().length);
    }
    expect(document.querySelector('table td[data-label="Backend"], table td[data-label="Host"], table td[data-label="Duration"]')).toBeNull();
  });
});

describe('F8 guards', () => {
  it('a column one run fills stays, and the note names only what is dropped', async () => {
    await renderTable(true, [cloudRun(0), cloudRun(1, { host: 'gw-1.onex-dev' })]);
    await waitFor(() => expect(columns()).not.toContain('duration'));
    expect(columns()).toContain('host');
    expect(columns()).not.toContain('backend');
    expect(screen.getByText('Backend and whole-run time are not recorded for cloud runs yet.')).toBeTruthy();
  });
  it('one dropped field reads "is"', async () => {
    await renderTable(true, [cloudRun(0, { host: 'h', backend_id: 'b' })]);
    await waitFor(() => expect(screen.getByText('Whole-run time is not recorded for cloud runs yet.')).toBeTruthy());
    expect(columns()).toEqual(expect.arrayContaining(['backend', 'host']));
  });
  it('hosted rows that fill every field drop nothing and say nothing', async () => {
    await renderTable(true, [cloudRun(0, { host: 'h', backend_id: 'b', execution_ms: 1200 })]);
    await act(async () => { await Promise.resolve(); });
    expect(columns()).toEqual(expect.arrayContaining(['backend', 'host', 'duration']));
    expect(document.body.textContent).not.toContain('not recorded for cloud runs yet');
  });
  it('the local dashboard never drops a column, even when every run lacks it', async () => {
    await renderTable(false, [cloudRun(0), cloudRun(1)]);
    await act(async () => { await Promise.resolve(); });
    expect(columns()).toEqual(expect.arrayContaining(['backend', 'host', 'duration']));
    expect(document.body.textContent).not.toContain('not recorded for cloud runs yet');
  });
  it('the export keeps every field', () => {
    const rows = [cloudRun(0)];
    expect(JSON.parse(runsToJson(rows))[0]).toHaveProperty('backend_id');
    expect(runsToCsv(rows).split('\n')[0]).toMatch(/backend_id/);
    expect(runsToCsv(rows).split('\n')[0]).toMatch(/host/);
  });
});
