// OMN-27474 AC6: whether this page is the hosted dashboard (a customer's account, dev.dash.omninode.ai and its siblings)
// or the local one `onex dashboard` serves. The server knows: it signs customers in only when hosted (tenant mode
// required), and says so on /api/settings/dashboard. The hosted dashboard hides the sections that describe one
// machine (system status, alerts, local identity and dashboard access) and drops the words that only fit one machine;
// it shows run steps and usage by model and day, which the cloud records (AC26). The local dashboard is unchanged.
import { createContext, useContext, useEffect, useState } from 'react';
import { environmentLabel } from '@/components/frame/environment-label';
import { DASHBOARD_SETTINGS_ENDPOINT } from '@/services/feature-flag-service';

export type HostedReader = () => Promise<boolean>;

let pending: Promise<boolean> | null = null;

/** The server's answer, read once per page load; a failed read is tried again next time it is asked. */
export const readHostedSetting: HostedReader = () => {
  if (pending === null) {
    const read = fetch(DASHBOARD_SETTINGS_ENDPOINT).then(async (res) => {
      if (!res.ok) throw new Error(`dashboard settings read failed (HTTP ${res.status})`);
      const body: unknown = await res.json();
      const value = typeof body === 'object' && body !== null && 'hosted' in body ? body.hosted : undefined;
      if (typeof value !== 'boolean') throw new Error('dashboard settings carry no hosted');
      return value;
    });
    read.catch(() => { if (pending === read) pending = null; });
    pending = read;
  }
  return pending;
};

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

/** The page components nothing writes in the cloud: no hosted writer serves their projections (omninode_infra
 *  k8s/onex-dev deploys no node_projection_local_environment or _local_alerts, and identity and access describe this
 *  machine). Usage by model and day is no longer here (2026-12-21): the tenant-projection writer runs
 *  node_projection_usage_by_model_day, fed by the cloud orchestrator's usage calls (omnimarket #8237). */
export const HOSTED_HIDDEN_COMPONENTS: ReadonlySet<string> = new Set([
  'status-alerts',
  'api-keys-local-identity',
  'api-keys-access',
]);

/** The Settings sections that describe this machine: Access (local identity, dashboard access) and System status. */
export const HOSTED_HIDDEN_SETTINGS: ReadonlySet<string> = new Set(['access', 'system']);

/** The page as the hosted dashboard shows it: the hidden components left out. The local page is returned as loaded. */
export function hostedPage<T extends { components: ReadonlyArray<{ component_id: string }> }>(page: T | null, hosted: boolean): T | null {
  if (!hosted || page === null) return page;
  return { ...page, components: page.components.filter((component) => !HOSTED_HIDDEN_COMPONENTS.has(component.component_id)) };
}
