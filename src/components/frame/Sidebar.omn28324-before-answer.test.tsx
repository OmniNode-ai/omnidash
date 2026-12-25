// @vitest-environment jsdom
/**
 * OMN-28324 (design contract, "Hosted before the settings answer, the dashboard rows only"; TI10: the hosted controls
 * must not appear in local mode).
 *
 * Until the server answers, the page guesses hosted or local from its host name: anything that is not loopback reads
 * as hosted. A local dashboard opened by a LAN or tailnet name therefore looks hosted until the answer arrives, and for
 * good when the read fails. The dashboard rows may follow that guess. The account button, Log out, the Keys rows and
 * the links to the web app may not: they are drawn only once the server has said this dashboard is hosted.
 *
 * Failure modes, each with a test below (the host name here always reads as hosted):
 *   A1  before the server answers, the account button, Log out or a key row is already shown
 *   A2  the settings read fails, and they are shown for good
 *   A3  the server answers "local", and they stay
 *   A4  (control) the server answers "hosted", and they never appear
 *   A5  a page's link to the web app is drawn before the server has said this dashboard is hosted
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

vi.mock('@/components/frame/environment-label', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/frame/environment-label')>()),
  environmentLabel: () => 'DEV',
}));

import { Providers } from '@/providers/Providers';
import { RegistryProvider } from '@/registry/RegistryProvider';
import { AccountSiteReaderContext, HostedReaderContext, hostedGuess, type HostedReader } from '@/hooks/useHostedDashboard';
import { AccountReaderContext } from './AccountMenu';
import { AccountPageLinks } from '@/components/frame/AccountPageLinks';
import { Sidebar } from './Sidebar';
import { useFrameStore } from '@/store/store';
import type { RegistryManifest } from '@/registry/types';

const manifest: RegistryManifest = { manifestVersion: '1.0', generatedAt: '2026-12-25T00:00:00Z', components: {} };
const SITE = 'https://app.example.test';
const never: HostedReader = () => new Promise<boolean>(() => {});
const fails: HostedReader = () => Promise.reject(new Error('dashboard settings read failed (HTTP 500)'));

// The worst case for every test: the web app address and the account are readable at once.
function place(hosted: HostedReader) {
  return function Place({ children }: { children: ReactNode }) {
    return (
      <Providers>
        <RegistryProvider manifest={manifest}>
          <HostedReaderContext.Provider value={hosted}>
            <AccountSiteReaderContext.Provider value={async () => SITE}>
              <AccountReaderContext.Provider value={async () => ({ name: 'Example User', email: 'user@example.test' })}>{children}</AccountReaderContext.Provider>
            </AccountSiteReaderContext.Provider>
          </HostedReaderContext.Provider>
        </RegistryProvider>
      </Providers>
    );
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 80));
const cloudParts = () => ({
  keys: screen.queryByRole('navigation', { name: 'Keys' }),
  account: screen.queryByRole('button', { name: /^Account menu/ }),
  links: document.querySelectorAll(`a[href^="${SITE}"]`).length,
  logOut: document.querySelector('form[action="/logout"]'),
});
const NONE = { keys: null, account: null, links: 0, logOut: null };

describe('OMN-28324: the account button and key rows wait for the server to say this dashboard is hosted', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
    useFrameStore.setState({ dashboards: [], activeDashboardId: null, activeDashboard: null, sidebarCollapsed: false,
      showDeveloperTools: false, activePage: 'local-overview' });
  });

  it('the host name in these tests reads as hosted', () => {
    expect(hostedGuess()).toBe(true);
  });

  it('A1: before the server answers, the menu shows the dashboard rows only', async () => {
    render(<Sidebar />, { wrapper: place(never) });
    // the guess is in effect: the rows are the hosted ones
    await waitFor(() => expect(screen.getByRole('navigation', { name: 'Dashboard' })).toBeTruthy());
    await settle();
    expect(cloudParts()).toEqual(NONE);
  });

  it('A2: when the settings read fails, the menu still shows the dashboard rows only', async () => {
    render(<Sidebar />, { wrapper: place(fails) });
    await waitFor(() => expect(screen.getByRole('navigation', { name: 'Dashboard' })).toBeTruthy());
    await settle();
    expect(cloudParts()).toEqual(NONE);
  });

  it('A3: when the server answers local, nothing of the cloud is shown', async () => {
    render(<Sidebar />, { wrapper: place(async () => false) });
    await waitFor(() => expect(screen.getByRole('navigation', { name: 'Local' })).toBeTruthy());
    await settle();
    expect(cloudParts()).toEqual(NONE);
  });

  it('A4 (control): when the server answers hosted, the account button and the key rows appear', async () => {
    render(<Sidebar />, { wrapper: place(async () => true) });
    expect(await screen.findByRole('button', { name: /^Account menu/ })).toBeTruthy();
    expect(await screen.findByRole('navigation', { name: 'Keys' })).toBeTruthy();
    expect(cloudParts().links).toBe(2);
  });

  it('A5: a page link to the web app is drawn only once the server has said hosted', async () => {
    const waiting = render(<AccountPageLinks lead="Manage your account on" pages={['account']} />, { wrapper: place(never) });
    await settle();
    expect(document.body.textContent).not.toContain('Manage your account on');
    expect(cloudParts().links).toBe(0);
    waiting.unmount();

    const failed = render(<AccountPageLinks lead="Manage your account on" pages={['account']} />, { wrapper: place(fails) });
    await settle();
    expect(document.body.textContent).not.toContain('Manage your account on');
    failed.unmount();

    render(<AccountPageLinks lead="Manage your account on" pages={['account']} />, { wrapper: place(async () => true) });
    expect((await screen.findByRole('link', { name: 'Account' })).getAttribute('href')).toBe(`${SITE}/app/profile`);
  });
});
