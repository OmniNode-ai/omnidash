// @vitest-environment jsdom
/**
 * OMN-28324 AC9: the hosted dashboard points at the web app's pages where a customer needs them, from one table.
 *
 * Keys and the account page live on the web app. Besides the menu, the hosted dashboard names them in three places:
 * Settings' Model providers section (Provider API Keys), Settings' Access section (Account), and an Overview with no
 * runs (Add a provider key, Manage OmniNode keys). The local dashboard shows none of them.
 *
 * Failure modes, each with a test below:
 *   S1  hosted Settings: a section's link is missing, sits in the wrong section, or points anywhere but that page
 *   S2  the local dashboard's Settings, or a hosted one served no web app address, shows a link
 *   O1  an Overview with no runs offers nothing, or offers it once per panel instead of once
 *   O2  an Overview that has runs still offers "add a key"
 *   O3  the local dashboard's empty Overview, or a hosted one with no address, offers a cloud page
 *   T1  a link opens a new tab, or spells a name or path the table does not hold
 *   T2  a place spells a page's address itself: a path changed in the table does not reach the menu, Settings or the offer
 *   O4  while the runs are still being read, the Overview already says the account has none
 */
import { cleanup, configure, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

const DECISIONS = 'onex.snapshot.projection.delegation.decisions.v1';

const harness = vi.hoisted(() => ({ answer: (_topic: string): Promise<unknown[]> => Promise.resolve([]) }));

vi.mock('echarts-for-react/lib/core', () => ({ default: () => <div data-testid="served-chart" /> }));
vi.mock('@/data-source', () => ({
  SnapshotSourceProvider: ({ children }: { children: ReactNode }) => children,
  createSnapshotSource: () => ({
    async *readAll() { yield []; },
    readSnapshot: async (topic: string) => {
      const rows = await harness.answer(topic);
      return { rows, rowCount: rows.length, dataFreshness: 'fresh', latestEventAt: null, readAt: new Date().toISOString() };
    },
  }),
}));
vi.mock('@/data-source/data-source-override', () => ({ resolveEffectiveDataSource: () => ({ mode: 'http' }) }));
vi.mock('@/data-source/projection-tenant', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/data-source/projection-tenant')>()),
  resolveConfiguredTenant: () => 'tenant-a',
  resolveTenantFor: async () => ({ kind: 'unscoped' }),
}));
vi.mock('@/data-source/exposure-census', () => ({
  fetchExposureCensus: async () => ({ rows: [{ topic: DECISIONS, reachability: 'reachable' }] }),
}));
vi.mock('@/data-source/authed-fetch', () => ({
  authedFetch: async () => new Response(JSON.stringify({ rows: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
}));

import { AccountSiteReaderContext, HostedReaderContext } from '@/hooks/useHostedDashboard';
import { ACCOUNT_PAGES, accountPageHref } from '@/components/frame/account-pages';
import { LocalDashboardPage } from './LocalDashboardPage';
import { SettingsPage } from './SettingsPage';
import { Sidebar } from '@/components/frame/Sidebar';
import { Providers } from '@/providers/Providers';
import { RegistryProvider } from '@/registry/RegistryProvider';

// On a heavily loaded host the menu's first draw has taken longer than the testing library's one-second default wait:
// on 2026-12-25, at a load of 100 on 16 cores, the row a test waited for had not been drawn when the wait ended, and
// the test failed with "Unable to find role" and nothing wrong on screen. Every findBy and waitFor in this file
// therefore gets ten seconds. Such a wait still returns the moment its row is there, so a passing run is no slower.
// The fixed sleeps before the "is absent" checks are unchanged.
configure({ asyncUtilTimeout: 10_000 });

const SITE = 'https://app.example.test';
const place = (hosted: boolean, site: string | null) => function Place({ children }: { children: ReactNode }) {
  return (
    <HostedReaderContext.Provider value={async () => hosted}>
      <AccountSiteReaderContext.Provider value={async () => site}>{children}</AccountSiteReaderContext.Provider>
    </HostedReaderContext.Provider>
  );
};
const toSite = () => [...document.querySelectorAll<HTMLAnchorElement>(`a[href^="${SITE}"]`)];

const decisionRow = (id: string) => ({
  correlation_id: id, written_at: '2026-12-25T04:00:00Z', created_at: '2026-12-25T04:00:00Z', quality_gate_passed: true,
  quality_gate_detail: 'completed', model_name: 'sample-model', latency_ms: 813, tokens_input: 162, tokens_output: 52,
  task_type: 'summarization', cost_tier_name: 'local', actual_score: '1.000', data_source: 'real',
});

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  harness.answer = () => Promise.resolve([]);
});
afterEach(() => cleanup());

describe('OMN-28324 AC9: hosted Settings names the web app page that owns each thing', () => {
  it.each([
    ['providers', 'settings-model-providers', 'provider-keys'],
    ['access', 'settings-access', 'account'],
  ] as const)('S1/T1: the %s section links to its web app page, in the same tab', async (hash, sectionId, page) => {
    window.history.replaceState(null, '', `/settings#${hash}`);
    const Place = place(true, SITE);
    render(<Place><SettingsPage navigationCache={{ context: null, snapshots: new Map() }} /></Place>);
    const section = document.getElementById(sectionId)!;
    expect(section).not.toBeNull();
    const link = await within(section).findByRole('link', { name: ACCOUNT_PAGES[page].label });
    expect(link.getAttribute('href')).toBe(accountPageHref(SITE, page));
    expect(link.getAttribute('href')).toBe(`${SITE}${ACCOUNT_PAGES[page].path}`);
    expect(link.getAttribute('target')).toBeNull();
    // one link to the web app in this section, and none in the sections that own nothing there
    expect(toSite().filter((a) => section.contains(a))).toHaveLength(1);
    for (const other of ['settings-pricing', 'settings-system-status']) {
      const quiet = document.getElementById(other);
      expect(toSite().filter((a) => quiet?.contains(a) ?? false)).toHaveLength(0);
    }
  });

  it.each([
    ['the local dashboard', false, SITE],
    ['a hosted dashboard served no web app address', true, null],
  ])('S2: %s shows no link to the web app', async (_name, hosted, site) => {
    window.history.replaceState(null, '', '/settings#access');
    const Place = place(hosted, site);
    render(<Place><SettingsPage navigationCache={{ context: null, snapshots: new Map() }} /></Place>);
    await waitFor(() => expect(screen.getByRole('navigation', { name: 'Settings sections' })).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(toSite()).toHaveLength(0);
    expect(screen.queryByRole('link', { name: ACCOUNT_PAGES.account.label })).toBeNull();
    // not the sentence either: with no address there is nothing to point at, in the open section or a closed one
    expect(document.body.textContent).not.toContain('Manage your account on');
    expect(document.body.textContent).not.toContain('Add or change keys on');
  });
});

describe('OMN-28324 AC9: a hosted Overview with no runs says where to start', () => {
  it('O1/T1: offers the two key pages once, by the table\'s own words', async () => {
    const Place = place(true, SITE);
    render(<Place><LocalDashboardPage pageName="overview" /></Place>);
    await waitFor(() => expect(screen.getAllByText('No runs yet').length).toBeGreaterThan(0));
    const offers = await screen.findByRole('group', { name: 'Get started' });
    const links = within(offers).getAllByRole('link');
    expect(links.map((a) => a.textContent)).toEqual([ACCOUNT_PAGES['provider-keys'].offer, ACCOUNT_PAGES['omninode-keys'].offer]);
    expect(links.map((a) => a.textContent)).toEqual(['Add a provider key', 'Manage OmniNode keys']);
    expect(links.map((a) => a.getAttribute('href'))).toEqual([`${SITE}/app/inference-credentials`, `${SITE}/app/api-keys`]);
    for (const a of links) expect(a.getAttribute('target')).toBeNull();
    // once on the page, not once in every empty panel
    expect(screen.getAllByRole('group', { name: 'Get started' })).toHaveLength(1);
    expect(toSite()).toHaveLength(2);
  });

  it('O2: an Overview that has runs offers nothing', async () => {
    harness.answer = (topic) => Promise.resolve(topic === DECISIONS ? [decisionRow('run-1')] : []);
    const Place = place(true, SITE);
    render(<Place><LocalDashboardPage pageName="overview" /></Place>);
    await waitFor(() => expect(document.body.textContent).toContain('1 runs'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole('group', { name: 'Get started' })).toBeNull();
    expect(toSite()).toHaveLength(0);
  });

  it.each([
    ['the local dashboard', false, SITE],
    ['a hosted dashboard served no web app address', true, null],
  ])('O3: %s offers no cloud page on an empty Overview', async (_name, hosted, site) => {
    const Place = place(hosted, site);
    render(<Place><LocalDashboardPage pageName="overview" /></Place>);
    await waitFor(() => expect(screen.getAllByText('No runs yet').length).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole('group', { name: 'Get started' })).toBeNull();
    expect(toSite()).toHaveLength(0);
  });

  it('O4: while the runs are still being read, the Overview does not say the account has none', async () => {
    let arrive: (rows: unknown[]) => void = () => {};
    const late = new Promise<unknown[]>((resolve) => { arrive = resolve; });
    harness.answer = (topic) => (topic === DECISIONS ? late : Promise.resolve([]));
    const Place = place(true, SITE);
    render(<Place><LocalDashboardPage pageName="overview" /></Place>);
    // every other read has answered, empty; the runs have not answered yet
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(screen.queryByRole('group', { name: 'Get started' })).toBeNull();
    expect(document.body.textContent).not.toContain('No runs on this account yet.');
    arrive([decisionRow('run-1')]);
    await waitFor(() => expect(document.body.textContent).toContain('1 runs'));
    expect(screen.queryByRole('group', { name: 'Get started' })).toBeNull();
  });

  it('O4 control: once the runs answer that there are none, the offer shows', async () => {
    let arrive: (rows: unknown[]) => void = () => {};
    const late = new Promise<unknown[]>((resolve) => { arrive = resolve; });
    harness.answer = (topic) => (topic === DECISIONS ? late : Promise.resolve([]));
    const Place = place(true, SITE);
    render(<Place><LocalDashboardPage pageName="overview" /></Place>);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(screen.queryByRole('group', { name: 'Get started' })).toBeNull();
    arrive([]);
    expect(await screen.findByRole('group', { name: 'Get started' })).toBeTruthy();
  });
});

describe('OMN-28324 AC9: every link to a web app page comes from the one table', () => {
  it('T2: a path changed in the table changes the menu row, the Settings link and the empty Overview offer alike', async () => {
    const row = ACCOUNT_PAGES['provider-keys'] as { path: string };
    const before = row.path;
    row.path = '/app/moved-provider-keys';
    try {
      const want = `${SITE}/app/moved-provider-keys`;
      const Place = place(true, SITE);
      const manifest = { manifestVersion: '1.0', generatedAt: '2026-12-25T00:00:00Z', components: {} };
      const menu = render(<Place><Providers><RegistryProvider manifest={manifest}><Sidebar /></RegistryProvider></Providers></Place>);
      const keys = await screen.findByRole('navigation', { name: 'Keys' });
      expect(within(keys).getByRole('link', { name: ACCOUNT_PAGES['provider-keys'].label }).getAttribute('href')).toBe(want);
      menu.unmount();

      window.history.replaceState(null, '', '/settings#providers');
      const settings = render(<Place><SettingsPage navigationCache={{ context: null, snapshots: new Map() }} /></Place>);
      const section = document.getElementById('settings-model-providers')!;
      expect((await within(section).findByRole('link', { name: ACCOUNT_PAGES['provider-keys'].label })).getAttribute('href')).toBe(want);
      settings.unmount();

      window.history.replaceState(null, '', '/');
      render(<Place><LocalDashboardPage pageName="overview" /></Place>);
      const offers = await screen.findByRole('group', { name: 'Get started' });
      expect(within(offers).getByRole('link', { name: ACCOUNT_PAGES['provider-keys'].offer }).getAttribute('href')).toBe(want);
    } finally {
      row.path = before;
    }
  });
});
