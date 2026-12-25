/**
 * OMN-28324 AC1, AC2, AC9: the web app's pages the hosted dashboard links to, in one table.
 *
 * The dashboard and the web app show one menu, and the web app owns sign-in, keys and the account page. Every link
 * from the dashboard to one of those pages (the menu's Keys rows, the account menu, Settings, the empty states) takes
 * its name and its path from here, so a page is spelled once. `label` is the web app's own page name; `offer` is the
 * same page named as a next step, where the dashboard suggests one.
 */
export const ACCOUNT_PAGES = {
  'omninode-keys': { label: 'OmniNode API Keys', path: '/app/api-keys', offer: 'Manage OmniNode keys' },
  'provider-keys': { label: 'Provider API Keys', path: '/app/inference-credentials', offer: 'Add a provider key' },
  account: { label: 'Account', path: '/app/profile', offer: 'Open your account' },
} as const;

export type AccountPage = keyof typeof ACCOUNT_PAGES;

/**
 * The address of one web app page, or null when the dashboard was served no usable web app address. The address is
 * checked here as well as on the server (plain https, no credentials) and only its origin is kept, so a link can
 * lead nowhere but that page on the web app.
 */
export function accountPageHref(site: string | null | undefined, page: AccountPage): string | null {
  if (typeof site !== 'string' || site.trim() === '') return null;
  try {
    const base = new URL(site.trim());
    if (base.protocol !== 'https:' || base.username !== '' || base.password !== '') return null;
    return new URL(ACCOUNT_PAGES[page].path, base.origin).href;
  } catch {
    return null;
  }
}
