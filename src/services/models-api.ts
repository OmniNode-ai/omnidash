/**
 * OMN-20816: client seam for the local dashboard's read-only model provider list.
 *
 * `onex dashboard` serves `GET /models` beside the projection reads, on the same origin and behind the same start
 * token: the status `onex models list` prints, with no key in it. This module owns that path literal and only reads
 * it. Keys change in the terminal (`onex models add|remove`), never through the dashboard (operator ruling on the
 * ticket, 2026-10-21T10:24:32Z), so there is no write here.
 */
import { fetchWithTimeout } from '@/data-source/fetch-with-timeout';
import { resolveCommandBaseUrl } from '@/data-source/projection-base-url';

export type ModelProviderId = 'gemini' | 'openrouter' | 'openai' | 'ollama';

export interface ModelTest {
  provider: string;
  status: 'passed' | 'failed' | 'not_set_up';
  tested_at?: string | null;
  backend_id?: string | null;
  model?: string | null;
  endpoint?: string | null;
  reason?: string | null;
}

export interface ModelProviderRow {
  /** One of the four the server lists (OMN-20816 decision b); the page also renders a name it does not know. */
  provider: ModelProviderId | (string & {});
  set_up: boolean;
  last_test: ModelTest | null;
  models: string[];
  /** Whether routing tries this provider first, and the model it starts with, when the server serves them. */
  tried_first?: boolean | null;
  first_model?: string | null;
  /** OMN-27474 r7 AC32: the server's own sentence for how a provider that is not set up gets set up (the hosted dashboard). */
  setup_note?: string | null;
  /** OMN-27474 r7 AC36: the server's own sentence for why a set-up provider shows no test (the hosted dashboard). */
  test_note?: string | null;
}

/** A refusal or failure, carrying the server's own text. */
export class ModelKeysError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ModelKeysError';
  }
}

const MODELS_PATH = '/models';

function base(): string {
  const resolved = resolveCommandBaseUrl();
  if (resolved === null) {
    throw new ModelKeysError(0, 'file_mode', 'Model providers are listed on the live local dashboard (onex dashboard), not in file mode.');
  }
  return resolved;
}

async function read(res: Response): Promise<unknown> {
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const fields = body !== null && typeof body === 'object' ? (body as Record<string, unknown>) : {};
    const code = typeof fields.error === 'string' ? fields.error : 'http_error';
    // OMN-27629 (ruling 12-06): the response's `detail` can carry the provider's own text, which the page never shows.
    // Every refusal is onex's one plain line; the status code is kept on the error.
    throw new ModelKeysError(res.status, code, `The dashboard answered HTTP ${res.status}.`);
  }
  return body;
}

const TEST_STATUSES: ReadonlySet<string> = new Set(['passed', 'failed', 'not_set_up']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const optionalText = (value: unknown): boolean => value === undefined || value === null || typeof value === 'string';

/** The first field of a served provider row that does not hold what the page reads, or null (OMN-24616 AC5). */
function malformedField(row: unknown): string | null {
  if (!isRecord(row)) return 'row';
  if (typeof row.provider !== 'string' || row.provider === '') return 'provider';
  if (typeof row.set_up !== 'boolean') return 'set_up';
  if (!Array.isArray(row.models) || !row.models.every(model => typeof model === 'string')) return 'models';
  if (!(row.tried_first === undefined || row.tried_first === null || typeof row.tried_first === 'boolean')) return 'tried_first';
  if (!optionalText(row.first_model)) return 'first_model';
  if (!optionalText(row.setup_note)) return 'setup_note';
  if (!optionalText(row.test_note)) return 'test_note';
  const test = row.last_test;
  if (test === null || test === undefined) return null;
  if (!isRecord(test)) return 'last_test';
  if (typeof test.status !== 'string' || !TEST_STATUSES.has(test.status)) return 'last_test.status';
  if (!optionalText(test.tested_at)) return 'last_test.tested_at';
  for (const field of ['backend_id', 'model', 'endpoint', 'reason'] as const) {
    if (!optionalText(test[field])) return `last_test.${field}`;
  }
  return null;
}

export async function listModelKeys(): Promise<ModelProviderRow[]> {
  const res = await fetchWithTimeout(`${base()}${MODELS_PATH}`);
  const body = await read(res);
  // OMN-21166 revision 3: an answer with no providers list (a page served in its place) is not "no providers".
  if (!isRecord(body) || !Array.isArray(body.providers)) throw new ModelKeysError(res.status, 'bad_response', 'The dashboard did not list model providers.');
  // OMN-24616 AC5: every row is checked, so a malformed one is refused by name instead of rendered as a status.
  body.providers.forEach((row, index) => {
    const field = malformedField(row);
    if (field !== null) {
      throw new ModelKeysError(res.status, 'bad_response', `The dashboard listed provider ${index + 1} with a malformed ${field}.`);
    }
  });
  return body.providers as ModelProviderRow[];
}

/*
 * OMN-27474 r7 AC34/AC35: the hosted Settings Access and System status answers, which server/routes.ts serves from
 * src/handlers/cloud-settings.ts. They sit here beside GET /models, the hosted Settings' other read, so this module
 * owns those two path literals too and only reads them.
 */
export const HOSTED_ACCESS_ENDPOINT = '/api/hosted/access';
export const HOSTED_SYSTEM_STATUS_ENDPOINT = '/api/hosted/system-status';

/** A served answer, signed out (401), or failed: any other status, a network failure or a body that is not JSON. */
export type HostedSettingsRead = { status: 'served'; body: unknown } | { status: 'signed_out' } | { status: 'failed' };

async function readHosted(url: string): Promise<HostedSettingsRead> {
  try {
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (res.status === 401) return { status: 'signed_out' };
    if (!res.ok) return { status: 'failed' };
    return { status: 'served', body: await res.json() };
  } catch {
    return { status: 'failed' };
  }
}

export const readHostedAccess = (): Promise<HostedSettingsRead> => readHosted(HOSTED_ACCESS_ENDPOINT);
export const readHostedSystemStatus = (): Promise<HostedSettingsRead> => readHosted(HOSTED_SYSTEM_STATUS_ENDPOINT);
