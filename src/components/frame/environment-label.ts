// OMN-27629 item 1: which environment this page is served from, worked out from the page's own host name.
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const HOSTED: Record<string, 'DEV' | 'STAGING'> = {
  'dev.dash.omninode.ai': 'DEV',
  'staging.dash.omninode.ai': 'STAGING',
};

/** 'Local' on this machine, DEV or STAGING on those hosted dashboards, null on prod and on any host not known. */
export function environmentLabel(host: string): 'Local' | 'DEV' | 'STAGING' | null {
  const name = host.trim().toLowerCase().replace(/:\d+$/, '');
  if (LOCAL_HOSTS.has(name)) return 'Local';
  return HOSTED[name] ?? null;
}
