// @vitest-environment jsdom
// OMN-26044: the Running and Done figures show or hide by one store setting. Exemplar: LocalDashboardPage.omn21015.layout.test.tsx.
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('echarts-for-react/lib/core', () => ({ default: () => <div data-testid="served-chart" /> }));
vi.mock('@/data-source', () => ({
  createSnapshotSource: () => ({
    async *readAll() { yield []; },
    readSnapshot: async () => ({ rows: [], rowCount: 0, dataFreshness: 'fresh', latestEventAt: null, readAt: new Date().toISOString() }),
  }),
}));
vi.mock('@/data-source/data-source-override', () => ({ resolveEffectiveDataSource: () => ({ mode: 'http' }) }));
vi.mock('@/data-source/exposure-census', () => ({ fetchExposureCensus: async () => ({ rows: [] }) }));
const tenant = vi.hoisted(() => ({ value: null as string | null }));
vi.mock('@/data-source/projection-tenant', async (original) => ({
  ...(await original<typeof import('@/data-source/projection-tenant')>()),
  resolveConfiguredTenant: () => tenant.value,
}));
const setting = vi.hoisted(() => ({ read: async (): Promise<boolean | null> => null }));
vi.mock('@/services/work-figures-setting', () => ({ readWorkFiguresVisible: () => setting.read() }));

import { LocalDashboardPage } from './LocalDashboardPage';

async function titles(): Promise<string[]> {
  const { container } = render(<LocalDashboardPage pageName="overview" />);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  const panels = [...container.querySelectorAll('article.local-dashboard-panel > h2')].map(h => h.textContent ?? '');
  // The figures are chips on the status line (WorkFigures), not panels.
  const chips = [...container.querySelectorAll('.local-status-chip')].map(chip => chip.textContent ?? '');
  return [...panels, ...(chips.some(text => text.includes('Done')) ? ['Done'] : []), ...(chips.some(text => text.includes('Running')) ? ['Running'] : [])];
}

let consoleError: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-10-13T12:00:00Z') });
  tenant.value = null;
  setting.read = async () => null;
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { cleanup(); vi.useRealTimers(); consoleError.mockRestore(); });

describe('OMN-26044 Running and Done toggle', () => {
  it('with the setting on, both figures render as today', async () => {
    setting.read = async () => true;
    const found = await titles();
    expect(found).toContain('Done');
    expect(found).toContain('Running');
  });

  it('with the setting off, the chips are absent and the page renders with no console error', async () => {
    setting.read = async () => false;
    const found = await titles();
    expect(found).not.toContain('Done');
    expect(found).not.toContain('Running');
    expect(found).toContain('Actual spend');
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('the local dashboard defaults on when the setting is unreadable', async () => {
    const found = await titles();
    expect(found).toContain('Done');
    expect(found).toContain('Running');
  });

  it('a hosted customer account defaults off when the setting is unreadable, with no console error', async () => {
    tenant.value = 'customer-1';
    const found = await titles();
    expect(found).not.toContain('Done');
    expect(found).not.toContain('Running');
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('a hosted customer account shows the figures when the setting is on', async () => {
    tenant.value = 'customer-1';
    setting.read = async () => true;
    expect(await titles()).toContain('Done');
  });
});
