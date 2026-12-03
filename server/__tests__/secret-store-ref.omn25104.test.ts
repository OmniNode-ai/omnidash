/**
 * OMN-25104 — a `store:` secret reference resolves the Keycloak client secret
 * from the settings store (Infisical). Store address and identity come from the
 * bootstrap environment, never from code. Exemplar: data-source-contract.test.ts
 * (the `env:` scheme through loadDataSourceConfig).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  loadRuntimeContract,
  loadDataSourceConfig,
  resolveSecretRef,
  loadKeycloakClientSecret,
  loadKeycloakClientId,
} from '../data-source-contract.js';
import {
  loadSecretStoreBootstrap,
  primeStoreSecrets,
  resetStoreSecretCache,
} from '../../src/handlers/secret-store.js';

const BOOT = {
  OMNIDASH_SECRET_STORE_ADDR: 'http://store.test:8080',
  OMNIDASH_SECRET_STORE_PROJECT_ID: 'proj-1',
  OMNIDASH_SECRET_STORE_ENVIRONMENT: 'dev',
  OMNIDASH_SECRET_STORE_PATH: '/shared/env/',
  OMNIDASH_SECRET_STORE_CLIENT_ID: 'ident-id',
  OMNIDASH_SECRET_STORE_CLIENT_SECRET: 'ident-secret',
};

function fakeFetch(calls: Array<{ url: string; init?: RequestInit }>) {
  return (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith('/api/v1/auth/universal-auth/login')) {
      return new Response(JSON.stringify({ accessToken: 'tok-1' }), { status: 200 });
    }
    return new Response(JSON.stringify({ secret: { secretValue: 'the-client-secret' } }), {
      status: 200,
    });
  }) as unknown as typeof fetch;
}

describe('store: secret reference', () => {
  afterEach(() => {
    resetStoreSecretCache();
    delete process.env.KEYCLOAK_CLIENT_SECRET;
    delete process.env.KEYCLOAK_CLIENT_ID;
  });

  it('bootstrap is read from the environment and refuses a missing field', () => {
    expect(loadSecretStoreBootstrap(BOOT).addr).toBe('http://store.test:8080');
    const { OMNIDASH_SECRET_STORE_ADDR: _drop, ...partial } = BOOT;
    expect(() => loadSecretStoreBootstrap(partial)).toThrow(/OMNIDASH_SECRET_STORE_ADDR/);
  });

  it('an identity prefix reads the store address and identity from an existing env group, nothing copied', () => {
    const env = {
      OMNIDASH_SECRET_STORE_IDENTITY_PREFIX: 'ONEX_API_INFISICAL',
      ONEX_API_INFISICAL_ADDR: 'http://grp.test:8880/',
      ONEX_API_INFISICAL_PROJECT_ID: 'proj-g',
      ONEX_API_INFISICAL_CLIENT_ID: 'gid',
      ONEX_API_INFISICAL_CLIENT_SECRET: 'gsecret',
      OMNIDASH_SECRET_STORE_ENVIRONMENT: 'dev',
      OMNIDASH_SECRET_STORE_PATH: '/shared/env/',
    };
    const b = loadSecretStoreBootstrap(env);
    expect([b.addr, b.projectId, b.clientId, b.environment]).toEqual([
      'http://grp.test:8880', 'proj-g', 'gid', 'dev',
    ]);
  });

  it('primes a store ref through the store with the injected identity, then resolves it', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    await primeStoreSecrets(['store:KEYCLOAK_CLIENT_SECRET'], BOOT, fakeFetch(calls));
    expect(calls[0].url).toBe('http://store.test:8080/api/v1/auth/universal-auth/login');
    expect(calls[1].url).toContain('/api/v3/secrets/raw/KEYCLOAK_CLIENT_SECRET');
    expect(calls[1].url).toContain('workspaceId=proj-1');
    expect(calls[1].url).toContain('environment=dev');
    expect((calls[1].init?.headers as Record<string, string>).Authorization).toBe('Bearer tok-1');
    expect(resolveSecretRef('store:KEYCLOAK_CLIENT_SECRET')).toBe('the-client-secret');
  });

  it('an unprimed store ref fails loudly, never resolves to empty', () => {
    expect(() => resolveSecretRef('store:KEYCLOAK_CLIENT_SECRET')).toThrow(/not been read from the store/);
  });

  it('a store failure fails loudly and names the status, not the value', async () => {
    const bad = (async () => new Response('no', { status: 401 })) as unknown as typeof fetch;
    await expect(primeStoreSecrets(['store:X'], BOOT, bad)).rejects.toThrow(/401/);
  });

  it('env: scheme still works and unknown schemes still throw', () => {
    process.env.OMN25104_T = 'v';
    expect(resolveSecretRef('env:OMN25104_T')).toBe('v');
    delete process.env.OMN25104_T;
    expect(() => resolveSecretRef('vault:x')).toThrow(/Unsupported/);
  });

  describe('Keycloak client secret through the contract', () => {
    let dir = '';
    afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = ''; });

    it('auth.keycloak_client_secret_ref in an overlay selects the store value over the env copy', async () => {
      dir = mkdtempSync(join(tmpdir(), 'omn25104-'));
      const base = join(dir, 'contract.yaml');
      const overlay = join(dir, 'contract.local.yaml');
      writeFileSync(base, 'auth:\n  tenant_mode: "disabled"\n');
      writeFileSync(overlay, 'auth:\n  keycloak_client_secret_ref: "store:KEYCLOAK_CLIENT_SECRET"\n');
      process.env.KEYCLOAK_CLIENT_SECRET = 'stale-env-copy';
      const contract = loadRuntimeContract(base, overlay);
      expect(contract.auth.keycloak_client_secret_ref).toBe('store:KEYCLOAK_CLIENT_SECRET');
      await primeStoreSecrets([contract.auth.keycloak_client_secret_ref], BOOT, fakeFetch([]));
      expect(loadKeycloakClientSecret(contract)).toBe('the-client-secret');
      expect(loadDataSourceConfig(base, overlay).mode).toBeTruthy();
    });

    it('auth.keycloak_client_id_ref selects the client id from the store; with none the env value, then omnidash', async () => {
      dir = mkdtempSync(join(tmpdir(), 'omn25104-'));
      const base = join(dir, 'contract.yaml');
      const overlay = join(dir, 'contract.local.yaml');
      writeFileSync(base, 'auth:\n  tenant_mode: "disabled"\n');
      writeFileSync(overlay, 'auth:\n  keycloak_client_id_ref: "store:OMNIDASH_CLIENT_ID"\n');
      process.env.KEYCLOAK_CLIENT_ID = 'onex-api';
      const contract = loadRuntimeContract(base, overlay);
      expect(contract.auth.keycloak_client_id_ref).toBe('store:OMNIDASH_CLIENT_ID');
      await primeStoreSecrets([contract.auth.keycloak_client_id_ref], BOOT, fakeFetch([]));
      expect(loadKeycloakClientId(contract)).toBe('the-client-secret');
      const none = loadRuntimeContract(base, '/nonexistent');
      expect(loadKeycloakClientId(none)).toBe('onex-api');
      delete process.env.KEYCLOAK_CLIENT_ID;
      expect(loadKeycloakClientId(none)).toBe('omnidash');
    });

    it('with no ref declared the legacy env copy is used', () => {
      process.env.KEYCLOAK_CLIENT_SECRET = 'legacy';
      const contract = loadRuntimeContract(join(process.cwd(), 'contract.yaml'), '/nonexistent');
      expect(contract.auth.keycloak_client_secret_ref).toBe('');
      expect(loadKeycloakClientSecret(contract)).toBe('legacy');
    });
  });
});
