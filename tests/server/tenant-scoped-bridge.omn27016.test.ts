// @vitest-environment node
/**
 * OMN-27016 A1: OmniDash reads the projection API for the signed-in tenant only.
 *
 * In http mode OmniDash's server reads the projection API on the customer's
 * behalf. The projection API filters each tenant-scoped exposure by a `tenant`
 * query parameter and refuses a read without one (omnimarket
 * src/omnimarket/projection/api_server.py:22-29). Before this change the bridge
 * sent no tenant at all (server/routes.ts readViaHttp), so a tenant-scoped
 * topic could never be read for the customer who signed in.
 *
 * WHAT IS REAL HERE. The auth boundary is the server's own authMiddleware,
 * verifying RS256 tokens with real jose against a local issuer that serves its
 * JWKS; the projection API is a local HTTP server that records every request
 * the bridge makes. Nothing in the read path is mocked.
 *
 * It lives under tests/ so the shared evidence check (omnibase_core
 * receipt-gate.yml) counts it as a test change (OMN-27016 spec revision 4).
 *
 * Failure modes this file is written against:
 * - the bridge reads without a tenant (the bug);
 * - a caller names another tenant in the query or a header and it wins;
 * - the caller's tenant is sent beside the signed-in one (two values);
 * - a signed-out or tenant-less request still reaches the projection API;
 * - two customers' reads cross (the tenant is taken from shared state);
 * - a read with no signed-in tenant falls back to an unscoped read;
 * - the browser-session path is not scoped like the token path.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import express from 'express';
import rateLimit from 'express-rate-limit';
import request from 'supertest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SignJWT, exportJWK, generateKeyPair, type JWK } from 'jose';

const TOPIC = 'delegation.savings.v1';
const CLIENT_ID = 'omnidash';

let issuerServer: http.Server;
let issuerUrl: string;
let privateKey: CryptoKey;
let publicJwk: JWK;

let projectionApi: http.Server;
let received: URL[];

beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  privateKey = pair.privateKey as CryptoKey;
  publicJwk = { ...(await exportJWK(pair.publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' };
  issuerServer = http.createServer((req, res) => {
    if (req.url?.endsWith('/protocol/openid-connect/certs')) {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ keys: [publicJwk] }));
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((resolve) => issuerServer.listen(0, '127.0.0.1', () => resolve()));
  issuerUrl = `http://127.0.0.1:${(issuerServer.address() as AddressInfo).port}/realms/omninode`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => issuerServer.close(() => resolve()));
});

beforeEach(async () => {
  received = [];
  projectionApi = http.createServer((req, res) => {
    received.push(new URL(req.url ?? '/', 'http://projection-api'));
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ rows: [] }));
  });
  await new Promise<void>((resolve) => projectionApi.listen(0, '127.0.0.1', () => resolve()));
  process.env.OMNIDASH_DATA_SOURCE = 'http';
  process.env.OMNIDASH_BRIDGE_URL = `http://127.0.0.1:${(projectionApi.address() as AddressInfo).port}`;
  process.env.KEYCLOAK_ISSUER = issuerUrl;
  process.env.KEYCLOAK_CLIENT_ID = CLIENT_ID;
  delete process.env.OMNIDASH_ANALYTICS_DB_URL;
});

afterEach(async () => {
  delete process.env.OMNIDASH_DATA_SOURCE;
  delete process.env.OMNIDASH_BRIDGE_URL;
  delete process.env.KEYCLOAK_ISSUER;
  delete process.env.KEYCLOAK_CLIENT_ID;
  await new Promise<void>((resolve) => projectionApi.close(() => resolve()));
});

async function token(claims: Record<string, unknown>): Promise<string> {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
    .setIssuer(issuerUrl)
    .setAudience(CLIENT_ID)
    .setSubject('user-1')
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(privateKey);
}

/**
 * The server's own order: session, the failed-auth rate limit, the auth boundary,
 * then the routes (server/index.ts).
 */
async function buildApp(session?: Record<string, unknown>) {
  vi.resetModules();
  const { authMiddleware } = await import('../../server/auth-middleware.js');
  const routes = (await import('../../server/routes.js')).default;
  const app = express();
  app.use(express.json());
  app.use(rateLimit({ windowMs: 60_000, limit: 1_000, skipSuccessfulRequests: true }));
  if (session) {
    app.use((req, _res, next) => {
      // What keycloak-connect stores for a signed-in browser (server/keycloak.ts tenantFromSession).
      (req as unknown as { session?: Record<string, unknown> }).session = session;
      next();
    });
  }
  app.use(authMiddleware);
  app.use(routes);
  return app;
}

/** The routes alone, as if mounted without the auth boundary. */
async function buildUnguardedApp() {
  vi.resetModules();
  const routes = (await import('../../server/routes.js')).default;
  const app = express();
  app.use(routes);
  return app;
}

function tenantsSent(url: URL): string[] {
  return url.searchParams.getAll('tenant');
}

describe('OMN-27016 A1: the bridge reads the projection API for the signed-in tenant only', () => {
  it('a projection read carries the tenant from the verified token', async () => {
    const app = await buildApp();
    const res = await request(app)
      .get(`/projection/${TOPIC}`)
      .set('Authorization', `Bearer ${await token({ tenant_id: 'tenant-a' })}`);
    expect(res.status).toBe(200);
    expect(received).toHaveLength(1);
    expect(received[0].pathname).toBe(`/projection/${TOPIC}`);
    expect(tenantsSent(received[0])).toEqual(['tenant-a']);
  });

  it('a tenant named in the query or a header never replaces the signed-in tenant', async () => {
    const app = await buildApp();
    const res = await request(app)
      .get(`/projection/${TOPIC}?tenant=tenant-b`)
      .set('Authorization', `Bearer ${await token({ tenant_id: 'tenant-a' })}`)
      .set('X-Tenant-Id', 'tenant-b')
      .set('X-Tenant', 'tenant-b');
    expect(res.status).toBe(200);
    expect(received).toHaveLength(1);
    expect(tenantsSent(received[0])).toEqual(['tenant-a']);
  });

  it('the log-entries and traces reads carry the signed-in tenant and keep their own filters', async () => {
    const app = await buildApp();
    const bearer = `Bearer ${await token({ tenant_id: 'tenant-a' })}`;
    await request(app)
      .get('/api/projections/log-entries?level=error&tenant=tenant-b')
      .set('Authorization', bearer);
    await request(app)
      .get('/api/projections/traces?limit=5&tenant=tenant-b')
      .set('Authorization', bearer);
    expect(received.map((u) => u.pathname)).toEqual([
      '/api/projections/log-entries',
      '/api/projections/traces',
    ]);
    expect(tenantsSent(received[0])).toEqual(['tenant-a']);
    expect(received[0].searchParams.get('level')).toBe('error');
    expect(tenantsSent(received[1])).toEqual(['tenant-a']);
    expect(received[1].searchParams.get('limit')).toBe('5');
  });

  it("two customers' reads each carry their own tenant", async () => {
    const app = await buildApp();
    const [a, b] = await Promise.all([
      request(app).get(`/projection/${TOPIC}`).set('Authorization', `Bearer ${await token({ tenant_id: 'tenant-a' })}`),
      request(app).get(`/projection/${TOPIC}`).set('Authorization', `Bearer ${await token({ tenant_id: 'tenant-b' })}`),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(received.map((u) => tenantsSent(u)).sort()).toEqual([['tenant-a'], ['tenant-b']]);
  });

  it('a browser session read carries the session tenant', async () => {
    const access = await token({ tenant_id: 'tenant-s' });
    const app = await buildApp({ 'keycloak-token': JSON.stringify({ access_token: access }) });
    const res = await request(app).get(`/projection/${TOPIC}`);
    expect(res.status).toBe(200);
    expect(received).toHaveLength(1);
    expect(tenantsSent(received[0])).toEqual(['tenant-s']);
  });

  it('a signed-out read gets 401 and never reaches the projection API', async () => {
    const app = await buildApp();
    const res = await request(app).get(`/projection/${TOPIC}`);
    expect(res.status).toBe(401);
    expect(received).toHaveLength(0);
  });

  it('a token without tenant_id gets 403 and never reaches the projection API', async () => {
    const app = await buildApp();
    const res = await request(app)
      .get(`/projection/${TOPIC}`)
      .set('Authorization', `Bearer ${await token({ tenant_slug: 'acme' })}`);
    expect(res.status).toBe(403);
    expect(received).toHaveLength(0);
  });

  it('with no signed-in tenant the bridge refuses instead of reading unscoped', async () => {
    const app = await buildUnguardedApp();
    const reads = [
      await request(app).get(`/projection/${TOPIC}`),
      await request(app).get('/api/projections/log-entries'),
      await request(app).get('/api/projections/traces'),
    ];
    for (const res of reads) expect(res.status).toBeGreaterThanOrEqual(400);
    expect(received).toHaveLength(0);
  });

  it('the exposure catalogue is still read for a signed-in customer', async () => {
    const app = await buildApp();
    const res = await request(app)
      .get('/projections')
      .set('Authorization', `Bearer ${await token({ tenant_id: 'tenant-a' })}`);
    expect(res.status).toBe(200);
    expect(received.map((u) => u.pathname)).toEqual(['/projections']);
  });
});
