// @vitest-environment node
/**
 * OMN-27016 A5: in http mode OmniDash never opens a database connection.
 *
 * dash.omninode.ai must read the cloud projection API only, with no direct
 * database reads (Jonah, 2026-12-07). The server builds a Postgres reader only in
 * postgres mode (server/routes.ts pgReader) and an onboarding pool only when
 * onboarding is enabled; nothing else in the server constructs a pg Pool or
 * Client. This file holds that in place: it boots the real server module in http
 * mode with a database URL that resolves, sends the dashboard's reads through
 * it, and fails on any pg construction or connect.
 *
 * THE INSTRUMENT IS PROVED FIRST. The positive control boots the same server in
 * postgres mode with the same URL and must see a Pool built; without it, a zero
 * below could only mean the pg spy never sees anything.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SignJWT, exportJWK, generateKeyPair, type JWK } from 'jose';

const pgCalls = vi.hoisted(() => ({ pools: 0, clients: 0, connects: 0 }));

vi.mock('pg', () => {
  class Pool {
    constructor() {
      pgCalls.pools += 1;
    }
    connect() {
      pgCalls.connects += 1;
      return Promise.reject(new Error('A5: a database connection was attempted'));
    }
    query() {
      pgCalls.connects += 1;
      return Promise.reject(new Error('A5: a database query was attempted'));
    }
    end() {
      return Promise.resolve();
    }
    on() {
      return this;
    }
  }
  class Client extends Pool {
    constructor() {
      super();
      pgCalls.pools -= 1;
      pgCalls.clients += 1;
    }
  }
  return { default: { Pool, Client }, Pool, Client };
});

// The deployed contract declares no database URL in http mode; this models the
// case A5 is about: one IS declared and resolves, and http mode must still not use it.
const DB_URL = 'postgresql://dashboard:secret@db.invalid:5432/omnidash_analytics';
vi.mock('../data-source-contract.js', async (importActual) => {
  const actual = await importActual<typeof import('../data-source-contract.js')>();
  return {
    ...actual,
    loadDataSourceConfig: (...args: Parameters<typeof actual.loadDataSourceConfig>) => ({
      ...actual.loadDataSourceConfig(...args),
      postgresDatabaseUrlSecretRef: 'env:OMNIDASH_ANALYTICS_DB_URL',
      postgresDatabaseUrl: DB_URL,
    }),
  };
});

const CLIENT_ID = 'omnidash';
let issuerServer: http.Server;
let issuerUrl: string;
let privateKey: CryptoKey;
let publicJwk: JWK;
let projectionApi: http.Server;

beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  privateKey = pair.privateKey as CryptoKey;
  publicJwk = { ...(await exportJWK(pair.publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' };
  issuerServer = http.createServer((_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ keys: [publicJwk] }));
  });
  await new Promise<void>((resolve) => issuerServer.listen(0, '127.0.0.1', () => resolve()));
  issuerUrl = `http://127.0.0.1:${(issuerServer.address() as AddressInfo).port}/realms/omninode`;
  projectionApi = http.createServer((_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ rows: [] }));
  });
  await new Promise<void>((resolve) => projectionApi.listen(0, '127.0.0.1', () => resolve()));
});

afterAll(async () => {
  await new Promise<void>((resolve) => issuerServer.close(() => resolve()));
  await new Promise<void>((resolve) => projectionApi.close(() => resolve()));
});

beforeEach(() => {
  pgCalls.pools = 0;
  pgCalls.clients = 0;
  pgCalls.connects = 0;
  process.env.DATABASE_URL = DB_URL;
  process.env.OMNIDASH_ANALYTICS_DB_URL = DB_URL;
  process.env.OMNIDASH_BRIDGE_URL = `http://127.0.0.1:${(projectionApi.address() as AddressInfo).port}`;
  process.env.KEYCLOAK_ISSUER = issuerUrl;
  process.env.KEYCLOAK_CLIENT_ID = CLIENT_ID;
});

afterEach(() => {
  for (const name of [
    'DATABASE_URL',
    'OMNIDASH_ANALYTICS_DB_URL',
    'OMNIDASH_BRIDGE_URL',
    'OMNIDASH_DATA_SOURCE',
    'KEYCLOAK_ISSUER',
    'KEYCLOAK_CLIENT_ID',
  ]) {
    delete process.env[name];
  }
});

async function bootServer(mode: 'http' | 'postgres') {
  process.env.OMNIDASH_DATA_SOURCE = mode;
  vi.resetModules();
  return (await import('../index.js')).app;
}

async function bearer(): Promise<string> {
  const jwt = await new SignJWT({ tenant_id: 'tenant-a' })
    .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
    .setIssuer(issuerUrl)
    .setAudience(CLIENT_ID)
    .setSubject('user-1')
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(privateKey);
  return `Bearer ${jwt}`;
}

describe('OMN-27016 A5: http mode opens no database connection', () => {
  it('positive control: the same boot in postgres mode builds a pool, so the spy sees pg', async () => {
    await bootServer('postgres');
    expect(pgCalls.pools).toBeGreaterThan(0);
  });

  it('booting the server in http mode builds no pool and no client', async () => {
    await bootServer('http');
    expect(pgCalls).toEqual({ pools: 0, clients: 0, connects: 0 });
  });

  it("the dashboard's reads in http mode open no database connection", async () => {
    const app = await bootServer('http');
    const auth = await bearer();
    const reads = [
      '/projection/delegation.savings.v1',
      '/api/swarm-runs',
      '/api/projections/log-entries',
      '/api/projections/traces',
      '/projections',
    ];
    for (const path of reads) {
      const res = await request(app).get(path).set('Authorization', auth).set('Accept', 'application/json');
      expect(res.status, `${path} answered ${res.status}`).toBe(200);
    }
    expect(pgCalls).toEqual({ pools: 0, clients: 0, connects: 0 });
  });
});
