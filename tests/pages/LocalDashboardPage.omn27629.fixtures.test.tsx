// @vitest-environment jsdom
// OMN-27629 item 5: with 5 real runs and 3 fixture runs served, every page counts the same 5 and says 3 are hidden.
// Recorded 2026-12-15 17:40Z: Overview 5 runs while Runs and Usage counted 8 for the same window.
// Real data path as LocalDashboardPage.unserved-lookup.test.tsx: only fetch is stubbed.
import { cleanup, render, screen, waitFor } from '@testing-library/react';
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

const DECISIONS = 'onex.snapshot.projection.delegation.decisions.v1';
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
const lab = { served: rows(3) as unknown[] };

beforeEach(() => {
  vi.stubEnv('VITE_DATA_SOURCE', 'http');
  resetExposureMetadataCache();
  lab.served = rows(3);
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://127.0.0.1:47695');
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (url.pathname === '/projections') {
      return json({ topics: [{ topic: DECISIONS, status: 'ok', bus_backed: true, backing: 'bus', tenant_column: 'tenant_id', tenant_scoped: true }] });
    }
    const topic = decodeURIComponent(url.pathname.replace(/^\/projection\//, ''));
    return topic === DECISIONS ? json({ rows: lab.served, row_count: lab.served.length }) : json({ error: 'unknown_topic', topic }, 404);
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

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
