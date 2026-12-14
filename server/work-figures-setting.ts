/**
 * OMN-26044 — the Running and Done figures show or hide by ONE store setting.
 *
 * The setting lives in the settings store (Infisical), is read live on every request (a change takes effect
 * without a release or a restart) and is read through an injected reader, so the decision is testable without a
 * store. Default: off for a customer account on the hosted dashboard, on for the local dashboard. A setting that is
 * unreadable, missing or unparseable is that default, never an error.
 */
import { loadSecretStoreBootstrap } from '../src/handlers/secret-store.js';

export const WORK_FIGURES_SETTING = 'OMNIDASH_SHOW_WORK_FIGURES';

export type SettingReader = (name: string) => Promise<string | null>;

const ON = new Set(['true', '1', 'on', 'yes']);
const OFF = new Set(['false', '0', 'off', 'no']);

export function parseToggle(value: string | null): boolean | null {
  if (value === null) return null;
  const word = value.trim().toLowerCase();
  if (ON.has(word)) return true;
  if (OFF.has(word)) return false;
  return null;
}

export async function resolveWorkFiguresVisible(hosted: boolean, read: SettingReader): Promise<boolean> {
  try {
    const set = parseToggle(await read(WORK_FIGURES_SETTING));
    if (set !== null) return set;
  } catch {
    // unreadable: the default below
  }
  return !hosted;
}

function field(body: unknown, ...path: string[]): string | undefined {
  let cur: unknown = body;
  for (const key of path) {
    if (typeof cur !== 'object' || cur === null) return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return typeof cur === 'string' ? cur : undefined;
}

/** One live read of a store setting; null on any failure. Nothing is cached. */
export async function readStoreSetting(
  name: string,
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  try {
    const b = loadSecretStoreBootstrap(env);
    const login = await fetchImpl(`${b.addr}/api/v1/auth/universal-auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: b.clientId, clientSecret: b.clientSecret }),
    });
    if (!login.ok) return null;
    const token = field(await login.json(), 'accessToken');
    if (!token) return null;
    const qs = new URLSearchParams({ workspaceId: b.projectId, environment: b.environment, secretPath: b.secretPath });
    const res = await fetchImpl(`${b.addr}/api/v3/secrets/raw/${encodeURIComponent(name)}?${qs}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return null;
    const value = field(await res.json(), 'secret', 'secretValue');
    return value && value.trim() !== '' ? value : null;
  } catch {
    return null;
  }
}
