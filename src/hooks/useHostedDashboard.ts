// OMN-27474 AC6: whether this page is the hosted dashboard (a customer's account, dev.dash.omninode.ai and its siblings)
// or the local one `onex dashboard` serves. The server knows: it signs customers in only when hosted (tenant mode
// required), and says so on /api/settings/dashboard. The hosted dashboard hides the sections nothing writes in the
// cloud (system status, alerts, local identity and dashboard access, usage by model and day, run steps) and drops the
// words that only fit one machine. The local dashboard is unchanged. Revision 7 (AC34/AC35) gives hosted Settings its
// own Access and System status sections, read from the cloud (src/pages/hosted-settings.tsx).
import { createContext, useContext, useEffect, useState } from 'react';
import { environmentLabel } from '@/components/frame/environment-label';
import { DASHBOARD_SETTINGS_ENDPOINT } from '@/services/feature-flag-service';

export type HostedReader = () => Promise<boolean>;
/** OMN-28324 AC2: the web app's address (sign-in, keys, account), or null when the server served none. */
export type AccountSiteReader = () => Promise<string | null>;

interface DashboardPlace {
  hosted: boolean;
  accountSite: string | null;
}

let pending: Promise<DashboardPlace> | null = null;

/** The server's answer, read once per page load; a failed read is tried again next time it is asked. */
function readDashboardPlace(): Promise<DashboardPlace> {
  if (pending === null) {
    const read = fetch(DASHBOARD_SETTINGS_ENDPOINT).then(async (res) => {
      if (!res.ok) throw new Error(`dashboard settings read failed (HTTP ${res.status})`);
      const body: unknown = await res.json();
      const value = typeof body === 'object' && body !== null && 'hosted' in body ? body.hosted : undefined;
      if (typeof value !== 'boolean') throw new Error('dashboard settings carry no hosted');
      const site = typeof body === 'object' && body !== null && 'account_site' in body ? body.account_site : null;
      return { hosted: value, accountSite: typeof site === 'string' && site !== '' ? site : null };
    });
    read.catch(() => { if (pending === read) pending = null; });
    pending = read;
  }
  return pending;
}

export const readHostedSetting: HostedReader = () => readDashboardPlace().then((place) => place.hosted);

/** The same one read: the web app address is served on the hosted dashboard only. */
export const readAccountSite: AccountSiteReader = () => readDashboardPlace().then((place) => place.accountSite);

/** Until the server answers: local on a loopback host, hosted anywhere else (prod has no environment label). */
export function hostedGuess(host: string = typeof window === 'undefined' ? 'localhost' : window.location.hostname): boolean {
  return environmentLabel(host) !== 'Local';
}

/** Tests and other hosts supply their own reader. */
export const HostedReaderContext = createContext<HostedReader>(readHostedSetting);

/** True on the hosted dashboard. Starts from the host name and settles on the server's answer. */
export function useHostedDashboard(): boolean {
  const reader = useContext(HostedReaderContext);
  const [hosted, setHosted] = useState(() => hostedGuess());
  useEffect(() => {
    let live = true;
    reader().then((value) => { if (live) setHosted(value); }, () => { /* unreadable: keep the guess */ });
    return () => { live = false; };
  }, [reader]);
  return hosted;
}

/**
 * OMN-28324 (TI10): true only once the server has answered that this dashboard is hosted. It never guesses: before the
 * answer, and when the read fails, it is false. The account button, Log out, the Keys rows and the links to the web app
 * use this one, because a local dashboard opened by a LAN or tailnet name reads as hosted to the host-name guess above
 * until the server says otherwise, and for good when the read fails.
 */
export function useHostedConfirmed(): boolean {
  const reader = useContext(HostedReaderContext);
  const [confirmed, setConfirmed] = useState(false);
  useEffect(() => {
    let live = true;
    reader().then((value) => { if (live) setConfirmed(value === true); }, () => { /* unreadable: not confirmed */ });
    return () => { live = false; };
  }, [reader]);
  return confirmed;
}

/** Tests and other hosts supply their own reader. */
export const AccountSiteReaderContext = createContext<AccountSiteReader>(readAccountSite);

/**
 * OMN-28324 AC2: the web app's address for the menu's links to keys and the account page. Null until the server
 * answers, when it served none, and when the read fails: a link is never guessed from the page's own host name.
 */
export function useAccountSite(): string | null {
  const reader = useContext(AccountSiteReaderContext);
  const [site, setSite] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    reader().then((value) => { if (live) setSite(value); }, () => { /* unreadable: no links */ });
    return () => { live = false; };
  }, [reader]);
  return site;
}

/** The page components nothing writes in the cloud: no hosted writer serves their projections (omninode_infra
 *  k8s/onex-dev deploys no node_projection_local_environment or _local_alerts, and identity and access describe this
 *  machine). Usage by model and day is no longer here (2026-12-21): the tenant-projection writer runs
 *  node_projection_usage_by_model_day, fed by the cloud orchestrator's usage calls (omnimarket #8237). */
export const HOSTED_HIDDEN_COMPONENTS: ReadonlySet<string> = new Set([
  'status-alerts',
  'api-keys-local-identity',
  'api-keys-access',
]);

/** The page as the hosted dashboard shows it: the hidden components left out. The local page is returned as loaded. */
export function hostedPage<T extends { components: ReadonlyArray<{ component_id: string }> }>(page: T | null, hosted: boolean): T | null {
  if (!hosted || page === null) return page;
  return { ...page, components: page.components.filter((component) => !HOSTED_HIDDEN_COMPONENTS.has(component.component_id)) };
}
