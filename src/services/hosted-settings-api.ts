/**
 * OMN-27474 r7 AC34/AC35: client seam for the hosted Settings answers that server/routes.ts serves from
 * src/handlers/cloud-settings.ts. This module owns the two path literals and only reads them.
 */
export const HOSTED_ACCESS_ENDPOINT = '/api/hosted/access';
export const HOSTED_SYSTEM_STATUS_ENDPOINT = '/api/hosted/system-status';

/** A served answer, signed out (401), or failed: any other status, a network failure or a body that is not JSON. */
export type HostedSettingsRead = { status: 'served'; body: unknown } | { status: 'signed_out' } | { status: 'failed' };

async function read(url: string): Promise<HostedSettingsRead> {
  try {
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (res.status === 401) return { status: 'signed_out' };
    if (!res.ok) return { status: 'failed' };
    return { status: 'served', body: await res.json() };
  } catch {
    return { status: 'failed' };
  }
}

export const readHostedAccess = (): Promise<HostedSettingsRead> => read(HOSTED_ACCESS_ENDPOINT);
export const readHostedSystemStatus = (): Promise<HostedSettingsRead> => read(HOSTED_SYSTEM_STATUS_ENDPOINT);
