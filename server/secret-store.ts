/**
 * OMN-25104 — settings-store (Infisical) reader for `store:<NAME>` secret refs.
 *
 * The store address and the machine identity are injected from the bootstrap
 * environment (OMNIDASH_SECRET_STORE_*); nothing about the store is hard-coded
 * here. Refs are read once at startup (`primeStoreSecrets`) so the synchronous
 * `resolveSecretRef` can serve them; a ref that was not read throws.
 */

export interface SecretStoreBootstrap {
  addr: string;
  projectId: string;
  environment: string;
  secretPath: string;
  clientId: string;
  clientSecret: string;
}

const BOOTSTRAP_ENV = {
  addr: 'OMNIDASH_SECRET_STORE_ADDR',
  projectId: 'OMNIDASH_SECRET_STORE_PROJECT_ID',
  environment: 'OMNIDASH_SECRET_STORE_ENVIRONMENT',
  secretPath: 'OMNIDASH_SECRET_STORE_PATH',
  clientId: 'OMNIDASH_SECRET_STORE_CLIENT_ID',
  clientSecret: 'OMNIDASH_SECRET_STORE_CLIENT_SECRET',
} as const;

const IDENTITY_FIELDS = new Set<keyof SecretStoreBootstrap>(['addr', 'projectId', 'clientId', 'clientSecret']);
const PREFIX_SUFFIX: Record<string, string> = {
  addr: 'ADDR',
  projectId: 'PROJECT_ID',
  clientId: 'CLIENT_ID',
  clientSecret: 'CLIENT_SECRET',
};

/**
 * Address, project and machine identity come from OMNIDASH_SECRET_STORE_*; when
 * OMNIDASH_SECRET_STORE_IDENTITY_PREFIX names an env group that already exists on
 * the host (for example ONEX_API_INFISICAL), those four are read from
 * <PREFIX>_ADDR, _PROJECT_ID, _CLIENT_ID, _CLIENT_SECRET so no identity is copied.
 */
export function loadSecretStoreBootstrap(
  env: Record<string, string | undefined> = process.env,
): SecretStoreBootstrap {
  const prefix = env.OMNIDASH_SECRET_STORE_IDENTITY_PREFIX?.trim();
  const out = {} as Record<keyof SecretStoreBootstrap, string>;
  for (const [field, defaultName] of Object.entries(BOOTSTRAP_ENV)) {
    const key = field as keyof SecretStoreBootstrap;
    const name = prefix && IDENTITY_FIELDS.has(key) ? `${prefix}_${PREFIX_SUFFIX[field]}` : defaultName;
    const value = env[name];
    if (!value || value.trim() === '') {
      throw new Error(`secret store bootstrap is missing ${name}`);
    }
    out[key] = value.trim();
  }
  out.addr = out.addr.replace(/\/$/, '');
  return out;
}

function field(body: unknown, ...path: string[]): string | undefined {
  let cur: unknown = body;
  for (const key of path) {
    if (typeof cur !== 'object' || cur === null) return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return typeof cur === 'string' ? cur : undefined;
}

const cache = new Map<string, string>();

export function resetStoreSecretCache(): void {
  cache.clear();
}

export function storeRefName(ref: string): string | null {
  return ref.startsWith('store:') && ref.length > 'store:'.length ? ref.slice('store:'.length) : null;
}

export function readPrimedStoreSecret(ref: string): string {
  const name = storeRefName(ref);
  if (!name) throw new Error(`Malformed store secret ref: ${ref}`);
  const value = cache.get(name);
  if (value === undefined) {
    throw new Error(`Secret ref ${ref} has not been read from the store (primeStoreSecrets must run first)`);
  }
  return value;
}

/** Read every `store:` ref in `refs` from the store. Never logs a value. */
export async function primeStoreSecrets(
  refs: string[],
  bootstrap: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const names = refs.map(storeRefName).filter((n): n is string => n !== null);
  if (names.length === 0) return;
  const b = loadSecretStoreBootstrap(bootstrap);
  const login = await fetchImpl(`${b.addr}/api/v1/auth/universal-auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId: b.clientId, clientSecret: b.clientSecret }),
  });
  if (!login.ok) throw new Error(`secret store login failed: HTTP ${login.status}`);
  const token = field(await login.json(), 'accessToken');
  if (!token) throw new Error('secret store login returned no access token');
  for (const name of names) {
    const qs = new URLSearchParams({
      workspaceId: b.projectId,
      environment: b.environment,
      secretPath: b.secretPath,
    });
    const res = await fetchImpl(`${b.addr}/api/v3/secrets/raw/${encodeURIComponent(name)}?${qs}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(`secret store read of ${name} failed: HTTP ${res.status}`);
    const value = field(await res.json(), 'secret', 'secretValue');
    if (!value || value.trim() === '') throw new Error(`secret store holds no value for ${name}`);
    cache.set(name, value);
  }
}
