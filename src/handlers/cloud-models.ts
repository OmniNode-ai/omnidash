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

export interface CloudModelProviderRow {
  provider: string;
  set_up: boolean;
  models: string[];
  last_test: null;
  tried_first: null;
  first_model: string | null;
  /** OMN-27474 r7 AC32: how a provider that is not set up gets set up, in the cloud's words; null once set up. */
  setup_note: string | null;
  /** OMN-27474 r7 AC36: why a set-up provider shows no test, since the cloud records none; null when not set up. */
  test_note: string | null;
}

/**
 * OMN-27474 r7 AC32: the ten providers onex offers, in onex's order: omnimarket's DECLARED_PROVIDERS (OMN-23413), the
 * same ten on the onex CLI and TUI, the cloud and the dashboard (operator ruling 2026-12-17). The local dashboard
 * lists the same ten from `onex dashboard` (read 2026-12-23 13:50Z).
 */
export const CLOUD_PROVIDER_ORDER: readonly string[] = [
  'gemini', 'openrouter', 'openai', 'reflection', 'anthropic', 'glm', 'opencode', 'opencode-go', 'local', 'openai_compatible',
];

/** The two the cloud cannot use yet (2026-12-17 decision, OMN-27599): they are used from onex on the user's own computer. */
export const LOCAL_ONLY_PROVIDERS: ReadonlySet<string> = new Set(['local', 'openai_compatible']);

export const ADD_KEY_NOTE = 'Add its key on the Provider API Keys page in the OmniNode app.';
export const LOCAL_ONLY_NOTE = 'Used from onex on your own computer; the cloud does not use it yet.';
/** The OmniNode API's saved-key rows carry no test (omnimarket node_inference_credentials, read 2026-12-23 13:45Z). */
export const NO_CLOUD_TEST_NOTE = 'The cloud does not record key tests yet';

export type CloudModelsAnswer =
  | { status: 200; body: { providers: CloudModelProviderRow[] } }
  | { status: 401; body: { error: 'not_signed_in' } }
  | { status: 502; body: { error: 'providers_unreadable' } }
  | { status: 503; body: { error: 'models_not_configured' } };

export interface CloudModelsInput {
  accessToken: string | null;
  baseUrl: string | undefined;
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
  /** The whole-read time limit, from contract.yaml's timeouts section (OMN-28030). */
  timeoutMs: number;
}

export const CREDENTIALS_PATH = '/v1/tenants/me/inference-credentials';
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

/**
 * OMN-27474 r7 AC32: the ten providers in onex's order, each set up when the tenant holds a live key for it, then any
 * other provider the tenant holds a live key for. The newest live key of a provider is the one onex uses.
 */
export function providerRows(keys: readonly unknown[]): CloudModelProviderRow[] {
  const newest = new Map<string, Record<string, unknown>>();
  for (const key of keys) {
    if (!isRecord(key)) continue;
    if (typeof key.provider !== 'string' || key.provider.trim() === '') continue;
    if (key.revoked_at !== null && key.revoked_at !== undefined && key.revoked_at !== '') continue;
    const held = newest.get(key.provider);
    if (held === undefined || createdAt(key) > createdAt(held)) newest.set(key.provider, key);
  }
  const row = (provider: string): CloudModelProviderRow => {
    const key = newest.get(provider);
    if (key === undefined) {
      return {
        provider, set_up: false, models: [], last_test: null, tried_first: null, first_model: null,
        setup_note: LOCAL_ONLY_PROVIDERS.has(provider) ? LOCAL_ONLY_NOTE : ADD_KEY_NOTE, test_note: null,
      };
    }
    const models = textModels(key.models);
    return {
      provider, set_up: true, models, last_test: null, tried_first: null, first_model: models[0] ?? null,
      setup_note: null, test_note: NO_CLOUD_TEST_NOTE,
    };
  };
  const others = [...newest.keys()].filter((provider) => !CLOUD_PROVIDER_ORDER.includes(provider));
  return [...CLOUD_PROVIDER_ORDER, ...others].map(row);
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
    }, input.timeoutMs);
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
