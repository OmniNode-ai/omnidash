/**
 * OMN-28324 AC2: the web app the hosted dashboard's menu links to.
 *
 * The hosted dashboard (dev.dash.omninode.ai and its siblings) and the web app that holds sign-in, keys and the account
 * page are two sites that show one menu. The dashboard server names the web app once, from the OMNIWEB_BASE_URL
 * setting its cloud overlay sets, and serves it on /api/settings/dashboard, the answer the page already reads. Only a
 * plain https address is served, as its origin: a link built from it can never carry a user name, a password, a
 * path or a query somebody put in the setting. The local dashboard serves none. Never throws.
 */

/** The setting as an https origin, or null when it is unset, malformed, not https, or carries credentials. */
export function accountSiteOrigin(raw: string | null | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** What /api/settings/dashboard serves as `account_site`: the web app's origin on the hosted dashboard, else null. */
export function servedAccountSite(hosted: boolean, raw: string | null | undefined): string | null {
  return hosted ? accountSiteOrigin(raw) : null;
}
