/**
 * OMN-27474 r7 AC34/AC35: the hosted dashboard's Settings sections Access and System status.
 *
 * dev.dash Settings showed two sections where the local dashboard shows four (read 2026-12-23 13:00Z): AC6 had left out
 * Access and System status because the local ones describe this machine. These are their cloud versions. Access is read
 * from the signed-in user's own sign-in token; System status is this server's own read-only health reads of the two
 * cloud services it reads, Dashboard data (the projection API) and the OmniNode API, each under a short time limit.
 * Neither answer carries a token or any part of one, an internal address, or a service's own error text.
 */
import type { Request } from 'express';
import { accessTokenFromRequest } from './cloud-models.js';

/** How the hosted dashboard is protected: every page needs an OmniNode sign-in. */
export const SIGN_IN_PROTECTION = 'OmniNode sign-in';

/** The read-only health path both services answer (omninode_infra k8s/onex-dev probes onex-api and projection-api there). */
export const HEALTH_PATH = '/health';

export interface CloudAccess {
  /** The signed-in user's name, else their email, else their user name, from the token's claims. */
  signed_in_as: string | null;
  /** The signed-in user's email, from the token's email claim: the account button's second line (OMN-28324). */
  email: string | null;
  /** The company: the tenant's name or slug, else its id. */
  company: string | null;
  protection: string;
  /** When this dashboard session ends: the session cookie's expiry, else the token's. */
  session_ends_at: string | null;
}

export type CloudAccessAnswer =
  | { status: 200; body: CloudAccess }
  | { status: 401; body: { error: 'not_signed_in' } };

const NOT_SIGNED_IN: CloudAccessAnswer = { status: 401, body: { error: 'not_signed_in' } };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function claimText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/**
 * The token's claims. The server holds the token its own sign-in client was issued (server/keycloak.ts), so it reads
 * them without verifying, as tenantFromSession does; an unreadable token has none.
 */
function tokenClaims(jwt: string): Record<string, unknown> | null {
  try {
    const payload: unknown = JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString('utf8'));
    return isRecord(payload) ? payload : null;
  } catch {
    return null;
  }
}

export interface CloudAccessInput {
  accessToken: string | null;
  /** The claim that names the tenant (contract auth.tenant_claim). */
  tenantClaim: string;
  /** The session cookie's expiry, when the request has a session. */
  sessionEndsAt: Date | null;
  now?: number;
}

export function cloudAccess(input: CloudAccessInput): CloudAccessAnswer {
  if (!input.accessToken) return NOT_SIGNED_IN;
  const claims = tokenClaims(input.accessToken);
  if (claims === null) return NOT_SIGNED_IN;
  // An expired token, or one with no numeric expiry, is no sign-in (server/keycloak.ts reads it the same way).
  const exp = claims.exp;
  if (typeof exp !== 'number' || !Number.isFinite(exp) || exp * 1000 <= (input.now ?? Date.now())) return NOT_SIGNED_IN;
  const session = input.sessionEndsAt !== null && Number.isFinite(input.sessionEndsAt.getTime()) ? input.sessionEndsAt : null;
  return {
    status: 200,
    body: {
      signed_in_as: claimText(claims.name) ?? claimText(claims.email) ?? claimText(claims.preferred_username),
      email: claimText(claims.email),
      company: claimText(claims.tenant_name) ?? claimText(claims.tenant_slug) ?? claimText(claims[input.tenantClaim]),
      protection: SIGN_IN_PROTECTION,
      session_ends_at: (session ?? new Date(exp * 1000)).toISOString(),
    },
  };
}

/** The Access answer for one request: its own token (session grant, else Bearer) and its session cookie's expiry. */
export function cloudAccessFromRequest(req: Request, tenantClaim: string): CloudAccessAnswer {
  const session = (req as Request & { session?: { cookie?: { expires?: unknown } } }).session;
  const expires = session?.cookie?.expires;
  return cloudAccess({ accessToken: accessTokenFromRequest(req), tenantClaim, sessionEndsAt: expires instanceof Date ? expires : null });
}

export type CloudServiceState = 'running' | 'not_answering';

export interface CloudServiceStatus {
  name: 'Dashboard data' | 'OmniNode API';
  state: CloudServiceState;
  checked_at: string;
}

export interface CloudSystemStatus {
  services: CloudServiceStatus[];
}

type FetchImpl = (url: string, init: RequestInit) => Promise<Response>;

export interface CloudSystemStatusInput {
  /** The projection API this server reads Dashboard data from (data_source.url in http mode), or none. */
  dashboardDataUrl: string | null | undefined;
  /** The OmniNode API (ONEX_API_BASE_URL), or none. */
  apiBaseUrl: string | null | undefined;
  fetchImpl?: FetchImpl;
  /** The limit for each read: the hosted reads of cloud services (contract timeouts.cloud_models_timeout_ms). */
  timeoutMs: number;
  now?: () => Date;
}

/** Whether a service answers its health read in time. A service with no address configured is not called. */
async function answers(base: string | null | undefined, fetchImpl: FetchImpl, timeoutMs: number): Promise<boolean> {
  const root = base?.trim().replace(/\/+$/, '');
  if (!root) return false;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(false);
    }, timeoutMs);
  });
  const read = (async () => {
    const res = await fetchImpl(`${root}${HEALTH_PATH}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    // Only the status counts; the body, which can name internals, is let go unread.
    await res.body?.cancel().catch(() => undefined);
    return res.ok;
  })().catch(() => false);
  try {
    return await Promise.race([read, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function readCloudSystemStatus(input: CloudSystemStatusInput): Promise<CloudSystemStatus> {
  const fetchImpl = input.fetchImpl ?? ((url: string, init: RequestInit) => fetch(url, init));
  const [data, api] = await Promise.all([
    answers(input.dashboardDataUrl, fetchImpl, input.timeoutMs),
    answers(input.apiBaseUrl, fetchImpl, input.timeoutMs),
  ]);
  const checkedAt = (input.now?.() ?? new Date()).toISOString();
  const state = (up: boolean): CloudServiceState => (up ? 'running' : 'not_answering');
  return {
    services: [
      { name: 'Dashboard data', state: state(data), checked_at: checkedAt },
      { name: 'OmniNode API', state: state(api), checked_at: checkedAt },
    ],
  };
}
