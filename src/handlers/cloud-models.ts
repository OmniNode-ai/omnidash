/**
 * OMN-27474 r6 AC24: GET /models on the hosted dashboard, in the shape `onex dashboard` serves locally.
 *
 * The local server lists the providers `onex models list` prints. In the cloud the same facts live in the OmniNode
 * API: GET /v1/tenants/me/inference-credentials lists the signed-in company's saved keys, each with its provider and
 * its models in the order onex tries them (the list the app's Provider API Keys page reads). The dashboard's sign-in
 * client carries that API's audience, so this server forwards the signed-in user's own token and never holds a
 * credential of its own.
 *
 * Only six fields leave this module per provider: provider, set_up, models, last_test, tried_first, first_model.
 * No key, key prefix, key ref or fingerprint is copied, and the API's own error text never reaches the page: every
 * failure is one plain code the page turns into its one sentence.
 */
import type { Request } from 'express';
import { CLOUD_MODELS_TIMEOUT_MS_DEFAULT } from '../config/generated/data-source-defaults';

export interface CloudModelProviderRow {
  provider: string;
  set_up: boolean;
  models: string[];
  last_test: null;
  tried_first: null;
  first_model: string | null;
}

export type CloudModelsAnswer =
  | { status: 200; body: { providers: CloudModelProviderRow[] } }
  | { status: 401; body: { error: 'not_signed_in' } }
  | { status: 502; body: { error: 'providers_unreadable' } }
  | { status: 503; body: { error: 'models_not_configured' } };

export interface CloudModelsInput {
  accessToken: string | null;
  baseUrl: string | undefined;
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
  timeoutMs?: number;
}

export const CREDENTIALS_PATH = '/v1/tenants/me/inference-credentials';
const DEFAULT_TIMEOUT_MS = CLOUD_MODELS_TIMEOUT_MS_DEFAULT;
const UNREADABLE: CloudModelsAnswer = { status: 502, body: { error: 'providers_unreadable' } };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function textModels(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((model): model is string => typeof model === 'string' && model.trim() !== '');
}

function createdAt(row: Record<string, unknown>): number {
  const at = typeof row.created_at === 'string' ? Date.parse(row.created_at) : Number.NaN;
  return Number.isFinite(at) ? at : Number.NEGATIVE_INFINITY;
}

/** One row per provider with a live key; the newest live key of a provider is the one onex uses. */
export function providerRows(keys: readonly unknown[]): CloudModelProviderRow[] {
  const newest = new Map<string, Record<string, unknown>>();
  for (const key of keys) {
    if (!isRecord(key)) continue;
    if (typeof key.provider !== 'string' || key.provider.trim() === '') continue;
    if (key.revoked_at !== null && key.revoked_at !== undefined && key.revoked_at !== '') continue;
    const held = newest.get(key.provider);
    if (held === undefined || createdAt(key) > createdAt(held)) newest.set(key.provider, key);
  }
  return [...newest.entries()].map(([provider, key]) => {
    const models = textModels(key.models);
    return { provider, set_up: true, models, last_test: null, tried_first: null, first_model: models[0] ?? null };
  });
}

export async function readCloudModelProviders(input: CloudModelsInput): Promise<CloudModelsAnswer> {
  if (!input.accessToken) return { status: 401, body: { error: 'not_signed_in' } };
  const base = input.baseUrl?.trim().replace(/\/+$/, '');
  if (!base) return { status: 503, body: { error: 'models_not_configured' } };
  const fetchImpl = input.fetchImpl ?? ((url: string, init: RequestInit) => fetch(url, init));
  // The time limit covers the whole read, headers and body, and a timed-out request is cancelled (review of #574).
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<CloudModelsAnswer>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(UNREADABLE);
    }, input.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  });
  const read = (async (): Promise<CloudModelsAnswer> => {
    const answer = await fetchImpl(`${base}${CREDENTIALS_PATH}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${input.accessToken}`, Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!answer.ok) return UNREADABLE;
    const body: unknown = await answer.json();
    if (!Array.isArray(body)) return UNREADABLE;
    return { status: 200, body: { providers: providerRows(body) } };
  })().catch((): CloudModelsAnswer => UNREADABLE);
  try {
    return await Promise.race([read, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * The signed-in user's own access token: the session's stored grant (the browser), else the request's Bearer token
 * (an API client). An expired or malformed session token is no token.
 */
export function accessTokenFromRequest(req: Request): string | null {
  const session = (req as Request & { session?: Record<string, unknown> }).session;
  const raw = session?.['keycloak-token'];
  if (typeof raw === 'string') {
    try {
      const grant: unknown = JSON.parse(raw);
      const jwt = isRecord(grant) ? grant.access_token : undefined;
      if (typeof jwt === 'string' && jwt && !expired(jwt)) return jwt;
    } catch {
      // a malformed grant is no token
    }
  }
  const header = req.headers.authorization;
  if (typeof header === 'string' && header.startsWith('Bearer ')) {
    const token = header.slice('Bearer '.length).trim();
    return token || null;
  }
  return null;
}

function expired(jwt: string): boolean {
  try {
    const payload: unknown = JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString('utf8'));
    const exp = isRecord(payload) ? payload.exp : undefined;
    return typeof exp !== 'number' || exp * 1000 < Date.now();
  } catch {
    return true;
  }
}
