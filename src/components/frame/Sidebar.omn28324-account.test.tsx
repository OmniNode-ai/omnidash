/**
 * OMN-28324 AC1, AC2: the hosted dashboard's menu reaches the web app's key and account pages and signs out.
 *
 * The hosted dashboard and the web app are two sites that show one menu (operator decision 2026-12-25). The dashboard
 * gains a Keys group (OmniNode API Keys, Provider API Keys) drawn as ordinary rows, and an account button pinned at
 * the bottom that opens Account and Log out, the button the web app already has. The local dashboard gains nothing.
 *
 * Failure modes, each with a test below:
 *   K1  hosted with a web app address: a key row is missing, misnamed, out of order, or points anywhere but that
 *       page on the web app
 *   K2  a key row opens a new tab or carries an arrow, so it reads as leaving the product
 *   K3  the account button is missing, has no name a screen reader can say, or its menu lacks Account or Log out
 *   K4  Log out does not go through the dashboard's own sign-out address
 *   K5  the menu stays open after Escape, or opens before it is asked
 *   L1  the local dashboard shows a key row or the account button
 *   N1  hosted with no web app address: a key row or an Account entry links to nowhere, or Log out is gone too
 *   C1  collapsed: a key row or the account button loses its name
 *   T1  the menu spells a page's name or path itself, so the table and the menu can disagree
 *   W1  the hosted answer is slow (a loaded host, a slow network): the key rows never come, or the test's wait for
 *       them ends before they are drawn
 * Found by running the built menu against worst-case names and windows (2026-12-25):
 *   B1  a name that starts with an emoji gets half a character as its initial
 *   B2  an account with only an email shows that email twice
 *   B3  before the account is read, or when it cannot be read, the button shows the letter A and says Account twice
 *   B4  the keyboard opens the menu but cannot reach Account or Log out
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { Providers } from '@/providers/Providers';
import { RegistryProvider } from '@/registry/RegistryProvider';
import { AccountSiteReaderContext, HostedReaderContext } from '@/hooks/useHostedDashboard';
import { AccountReaderContext, LOG_OUT_PATH, type AccountReader } from './AccountMenu';
import { ACCOUNT_PAGES, accountPageHref } from '@/components/frame/account-pages';
import { Sidebar } from './Sidebar';
import { useFrameStore } from '@/store/store';
import { waitLongerOnSlowHosts } from '../../../tests/test-utils/slow-host-waits';
import type { RegistryManifest } from '@/registry/types';

waitLongerOnSlowHosts();

const manifest: RegistryManifest = { manifestVersion: '1.0', generatedAt: '2026-12-25T00:00:00Z', components: {} };
const SITE = 'https://app.example.test';
const PERSON = { name: 'Example User', email: 'user@example.test' };

interface Place { hosted: boolean; site: string | null; reader?: AccountReader; hostedAfterMs?: number }

function wrapper({ hosted, site, reader = async () => PERSON, hostedAfterMs = 0 }: Place) {
  const answerHosted = async () => {
    if (hostedAfterMs > 0) await new Promise((resolve) => setTimeout(resolve, hostedAfterMs));
    return hosted;
  };
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <Providers>
        <RegistryProvider manifest={manifest}>
          <HostedReaderContext.Provider value={answerHosted}>
            <AccountSiteReaderContext.Provider value={async () => site}>
              <AccountReaderContext.Provider value={reader}>{children}</AccountReaderContext.Provider>
            </AccountSiteReaderContext.Provider>
          </HostedReaderContext.Provider>
        </RegistryProvider>
      </Providers>
    );
  };
}

function show(place: Place, collapsed = false) {
  useFrameStore.setState({ sidebarCollapsed: collapsed });
  return render(<Sidebar />, { wrapper: wrapper(place) });
}

const accountButton = () => screen.findByRole('button', { name: /^Account menu/ });

describe('OMN-28324 AC1, AC2: keys, account and sign-out in the hosted dashboard menu', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
    useFrameStore.setState({ dashboards: [], activeDashboardId: null, activeDashboard: null, sidebarCollapsed: false,
      showDeveloperTools: false, activePage: 'local-overview' });
  });

  it('K1/K2/T1: hosted with an address shows the two key rows, in order, as ordinary rows to the web app', async () => {
    show({ hosted: true, site: SITE });
    const keys = await screen.findByRole('navigation', { name: 'Keys' });
    const rows = within(keys).getAllByRole('link');
    expect(rows.map((row) => row.getAttribute('aria-label'))).toEqual([ACCOUNT_PAGES['omninode-keys'].label, ACCOUNT_PAGES['provider-keys'].label]);
    expect(rows.map((row) => row.getAttribute('href'))).toEqual([accountPageHref(SITE, 'omninode-keys'), accountPageHref(SITE, 'provider-keys')]);
    expect(rows.map((row) => row.getAttribute('href'))).toEqual([`${SITE}/app/api-keys`, `${SITE}/app/inference-credentials`]);
    for (const row of rows) {
      expect(row.getAttribute('target')).toBeNull();
      expect(row.className).toContain('mvp-nav-item');
      expect(row.getAttribute('aria-current')).toBeNull();
      // one icon, the marker at the start: nothing at the end of the row says "this leaves the product"
      expect(row.querySelectorAll('svg')).toHaveLength(1);
      expect(row.querySelector('.dash-marker svg')).not.toBeNull();
    }
  });

  it('W1: a hosted answer that takes a second and a half still brings the key rows', async () => {
    show({ hosted: true, site: SITE, hostedAfterMs: 1500 });
    expect(screen.queryByRole('navigation', { name: 'Keys' })).toBeNull();
    const keys = await screen.findByRole('navigation', { name: 'Keys' });
    expect(within(keys).getAllByRole('link')).toHaveLength(2);
  });

  it('K3/K4: the account button names who is signed in and opens Account and Log out', async () => {
    show({ hosted: true, site: SITE });
    const button = await accountButton();
    await waitFor(() => expect(button.textContent).toContain(PERSON.name));
    expect(button.textContent).toContain(PERSON.email);
    expect(button.getAttribute('aria-haspopup')).toBe('menu');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('menu')).toBeNull();

    fireEvent.click(button);
    const menu = await screen.findByRole('menu');
    expect(button.getAttribute('aria-expanded')).toBe('true');
    const account = within(menu).getByRole('menuitem', { name: ACCOUNT_PAGES.account.label });
    expect(account.getAttribute('href')).toBe(`${SITE}/app/profile`);
    expect(account.getAttribute('target')).toBeNull();
    const logOut = within(menu).getByRole('menuitem', { name: 'Log out' });
    expect(logOut.tagName).toBe('BUTTON');
    expect(logOut.getAttribute('type')).toBe('submit');
    const form = logOut.closest('form');
    expect(form?.getAttribute('action')).toBe(LOG_OUT_PATH);
    expect(form?.getAttribute('method')).toBe('get');
    expect(LOG_OUT_PATH).toBe('/logout');
  });

  it('K5: Escape closes the account menu', async () => {
    show({ hosted: true, site: SITE });
    const button = await accountButton();
    fireEvent.click(button);
    await screen.findByRole('menu');
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(button);
  });

  // What a real click sends: the press first (the open menu reads it as a press outside itself and closes), then the
  // click, whose detail is 1. A finger also sends "left the button" between the two; the keyboard sends the click alone,
  // with detail 0.
  it.each([
    ['a mouse', false],
    ['a finger, which leaves the button before the click arrives', true],
  ])('K6: a second click on the account button with %s closes its menu', async (_name, leaves) => {
    show({ hosted: true, site: SITE });
    const button = await accountButton();
    const press = () => {
      fireEvent.pointerDown(button);
      fireEvent.pointerUp(button);
      if (leaves) fireEvent.pointerOut(button);
      fireEvent.click(button, { detail: 1 });
    };
    press();
    await screen.findByRole('menu');
    press();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(button.getAttribute('aria-expanded')).toBe('false');
    // and the next click opens it again
    press();
    expect(await screen.findByRole('menu')).toBeTruthy();
  });

  it('K6: after a press on the open button that ended elsewhere, the keyboard still opens the menu', async () => {
    show({ hosted: true, site: SITE });
    const button = await accountButton();
    fireEvent.click(button);
    await screen.findByRole('menu');
    // pressed on the button, released somewhere else: the menu closed and no click followed
    fireEvent.pointerDown(button);
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    // Enter on the button is a click with no press before it
    fireEvent.click(button, { detail: 0 });
    expect(await screen.findByRole('menu')).toBeTruthy();
    fireEvent.click(button, { detail: 0 });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  });

  it('K7: a press outside the account menu closes it', async () => {
    show({ hosted: true, site: SITE });
    fireEvent.click(await accountButton());
    await screen.findByRole('menu');
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  });

  it('L1: the local dashboard shows no key row and no account button', async () => {
    show({ hosted: false, site: SITE });
    await waitFor(() => expect(screen.getByRole('navigation', { name: 'Local' })).toBeTruthy());
    // the Local menu is there before the server answers: give both answers time to arrive before reading what is absent
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole('navigation', { name: 'Keys' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Account menu/ })).toBeNull();
    expect(document.querySelector(`a[href^="${SITE}"]`)).toBeNull();
  });

  it('N1: hosted with no address shows no key row and no Account entry, and still signs out', async () => {
    show({ hosted: true, site: null });
    const button = await accountButton();
    expect(screen.queryByRole('navigation', { name: 'Keys' })).toBeNull();
    fireEvent.click(button);
    const menu = await screen.findByRole('menu');
    expect(within(menu).queryByRole('menuitem', { name: ACCOUNT_PAGES.account.label })).toBeNull();
    expect(within(menu).getByRole('menuitem', { name: 'Log out' })).toBeTruthy();
    expect(document.querySelector('a[href=""], a[href="#"], a:not([href])')).toBeNull();
  });

  it('C1: collapsed, the key rows and the account button keep their names', async () => {
    show({ hosted: true, site: SITE }, true);
    const keys = await screen.findByRole('navigation', { name: 'Keys' });
    const rows = within(keys).getAllByRole('link');
    expect(rows.map((row) => row.getAttribute('title'))).toEqual([ACCOUNT_PAGES['omninode-keys'].label, ACCOUNT_PAGES['provider-keys'].label]);
    for (const row of rows) expect(row.querySelector('.dash-name')).toBeNull();
    const button = await accountButton();
    await waitFor(() => expect(button.getAttribute('aria-label')).toBe(`Account menu for ${PERSON.name}`));
    expect(button.textContent).not.toContain(PERSON.email);
  });
});

describe('OMN-28324 AC2: links to the web app are built in one place', () => {
  it.each([
    ['http', 'http://app.example.test'],
    ['credentials', 'https://someone:secret@app.example.test'],
    ['not an address', 'app.example.test'],
    ['none', null],
  ])('a web app address that is %s builds no link', (_name, site) => {
    expect(accountPageHref(site, 'omninode-keys')).toBeNull();
    expect(accountPageHref(site, 'account')).toBeNull();
  });

  it('a page link stays on the web app whatever the address carries', () => {
    expect(accountPageHref('https://app.example.test/elsewhere?next=https://evil.example', 'provider-keys')).toBe('https://app.example.test/app/inference-credentials');
  });
});

describe('OMN-28324 AC1: the account button with the names and states real accounts have', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
    useFrameStore.setState({ dashboards: [], activeDashboardId: null, activeDashboard: null, sidebarCollapsed: false,
      showDeveloperTools: false, activePage: 'local-overview' });
  });
  const MAIL = 'bartholomew.fitzgerald@northwind-industries-holdings.example.com';
  const times = (text: string | null | undefined, part: string) => (text ?? '').split(part).length - 1;

  it.each([
    ['\u{1F98A} Fox', '\u{1F98A}'],
    ['\u{1F469}\u{1F3FD}\u200D\u{1F4BB} Priya', '\u{1F469}\u{1F3FD}\u200D\u{1F4BB}'],
    ['dana', 'D'],
    ['\u00D3lafur Darri \u00D3lafsson', '\u00D3'],
    ['\u738B\u79C0\u82F1', '\u738B'],
  ])('B1: the initial of %s is its first whole character, upper case', async (name, initial) => {
    show({ hosted: true, site: SITE, reader: async () => ({ name, email: 'someone@example.test' }) });
    const button = await accountButton();
    await waitFor(() => expect(button.querySelector('.account-initial')?.textContent).toBe(initial));
  });

  it.each([
    ['its email as the name', { name: MAIL, email: MAIL }],
    ['no name', { name: null, email: MAIL }],
  ])('B2: an account with %s shows the email once, in the button and in the menu', async (_name, person) => {
    show({ hosted: true, site: SITE, reader: async () => person });
    const button = await accountButton();
    await waitFor(() => expect(button.textContent).toContain(MAIL));
    expect(times(button.textContent, MAIL)).toBe(1);
    fireEvent.click(button);
    const menu = await screen.findByRole('menu');
    expect(times(menu.textContent, MAIL)).toBe(1);
  });

  it.each<[string, AccountReader]>([
    ['is not read yet', () => new Promise<never>(() => {})],
    ['cannot be read', async () => { throw new Error('unreadable'); }],
    ['names nobody', async () => ({ name: null, email: null })],
  ])('B3: an account that %s shows an icon, no letter, and says Account once', async (_name, reader) => {
    show({ hosted: true, site: SITE, reader });
    const button = await screen.findByRole('button', { name: 'Account menu' });
    await new Promise((resolve) => setTimeout(resolve, 30));
    const initial = button.querySelector('.account-initial')!;
    expect(initial.querySelector('svg')).not.toBeNull();
    expect(initial.textContent).toBe('');
    fireEvent.click(button);
    const menu = await screen.findByRole('menu');
    expect(menu.querySelector('.account-menu-head')).toBeNull();
    expect(times(menu.textContent, 'Account')).toBe(1);
    expect(within(menu).getByRole('menuitem', { name: 'Log out' })).toBeTruthy();
  });

  it('B4: the keyboard reaches Account and Log out, and Tab closes the menu', async () => {
    show({ hosted: true, site: SITE });
    const button = await accountButton();
    fireEvent.click(button);
    const menu = await screen.findByRole('menu');
    const account = within(menu).getByRole('menuitem', { name: ACCOUNT_PAGES.account.label });
    const logOut = within(menu).getByRole('menuitem', { name: 'Log out' });
    await waitFor(() => expect(document.activeElement).toBe(account));
    const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });
    press('ArrowDown');
    expect(document.activeElement).toBe(logOut);
    press('ArrowDown');
    expect(document.activeElement).toBe(account);
    press('ArrowUp');
    expect(document.activeElement).toBe(logOut);
    press('Home');
    expect(document.activeElement).toBe(account);
    press('End');
    expect(document.activeElement).toBe(logOut);
    press('Tab');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(document.activeElement).toBe(button);
  });
});
