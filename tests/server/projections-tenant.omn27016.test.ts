// @vitest-environment node
/**
 * OMN-27016 A9: the hosted dashboard's exposure catalogue names the signed-in tenant.
 *
 * The browser sends a tenant-scoped projection read only when it knows the
 * tenant: a build-time tenant, or the `tenant` that `GET /projections` declares
 * (src/data-source/projection-tenant.ts resolveTenantFor, OMN-20728). The hosted
 * build has no build-time tenant, and before this change the server forwarded
 * the projection API's catalogue unchanged, so it declared none. Every
 * tenant-scoped panel on dev.dash.omninode.ai therefore showed "Tenant not
 * configured" to a signed-in customer (omniweb run 49280961749, 2026-12-14),
 * even though the server reads were already scoped to that customer (A1).
 *
 * WHAT IS REAL HERE. As in tenant-scoped-bridge.omn27016.test.ts: the server's
 * own authMiddleware verifies RS256 tokens with real jose against a local
 * issuer, and the projection API is a local HTTP server that records every
 * request and serves a catalogue. Nothing in the read path is mocked.
 *
 * Failure modes this file is written against:
 * - the catalogue reaches a signed-in customer with no tenant (the bug);
 * - a tenant the upstream catalogue declares wins over the signed-in one;
 * - a tenant named in the request's query or headers wins;
 * - the topics list is altered on the way through;
 * - two customers' catalogues cross (the tenant is taken from shared state);
 * - the browser-session path is not treated like the token path;
 * - a signed-out or tenant-less request still reaches the projection API, or
 *   is answered with a catalogue that declares no tenant.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import express from 'express';
import rateLimit from 'express-rate-limit';
import request from 'supertest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SignJWT, exportJWK, generateKeyPair, type JWK } from 'jose';

const CLIENT_ID = 'omnidash';

/** What the projection API publishes at GET /projections (one scoped, one unscoped exposure). */
const TOPICS = [
  {
    topic: 'onex.snapshot.projection.delegation.decisions.v1',
    tenant_scoped: true,
    tenant_column: 'tenant_id',
  },
  {
    topic: 'onex.snapshot.projection.registration.v1',
    tenant_scoped: false,
    tenant_column: null,
  },
];

let issuerServer: http.Server;
let issuerUrl: string;
let privateKey: CryptoKey;
let publicJwk: JWK;

let projectionApi: http.Server;
let received: URL[];
let upstreamTenant: string | undefined;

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
  upstreamTenant = undefined;
  projectionApi = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://projection-api');
    received.push(url);
    res.setHeader('content-type', 'application/json');
    if (url.pathname === '/projections') {
      const body: Record<string, unknown> = { topics: TOPICS };
      if (upstreamTenant !== undefined) body.tenant = upstreamTenant;
      res.end(JSON.stringify(body));
      return;
    }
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

/** The server's own order: session, the failed-auth rate limit, the auth boundary, then the routes. */
async function buildApp(session?: Record<string, unknown>) {
  vi.resetModules();
  const { authMiddleware } = await import('../../server/auth-middleware.js');
  const routes = (await import('../../server/routes.js')).default;
  const app = express();
  app.use(express.json());
  app.use(rateLimit({ windowMs: 60_000, limit: 1_000, skipSuccessfulRequests: true }));
  if (session) {
    app.use((req, _res, next) => {
      (req as unknown as { session?: Record<string, unknown> }).session = session;
      next();
    });
  }
  app.use(authMiddleware);
  app.use(routes);
  return app;
}

/** The routes alone, as if mounted without the auth boundary: no signed-in tenant. */
async function buildUnguardedApp() {
  vi.resetModules();
  const routes = (await import('../../server/routes.js')).default;
  const app = express();
  app.use(routes);
  return app;
}

describe('OMN-27016 A9: GET /projections declares the signed-in tenant', () => {
  it('a signed-in customer gets the catalogue with their own tenant', async () => {
    const app = await buildApp();
    const res = await request(app)
      .get('/projections')
      .set('Authorization', `Bearer ${await token({ tenant_id: 'tenant-a' })}`);
    expect(res.status).toBe(200);
    expect(res.body.tenant).toBe('tenant-a');
    expect(received.map((u) => u.pathname)).toEqual(['/projections']);
  });

  it('the topics list is forwarded unchanged', async () => {
    const app = await buildApp();
    const res = await request(app)
      .get('/projections')
      .set('Authorization', `Bearer ${await token({ tenant_id: 'tenant-a' })}`);
    expect(res.status).toBe(200);
    expect(res.body.topics).toEqual(TOPICS);
  });

  it('a tenant the upstream catalogue declares never replaces the signed-in tenant', async () => {
    upstreamTenant = 'house-tenant';
    const app = await buildApp();
    const res = await request(app)
      .get('/projections')
      .set('Authorization', `Bearer ${await token({ tenant_id: 'tenant-a' })}`);
    expect(res.status).toBe(200);
    expect(res.body.tenant).toBe('tenant-a');
  });

  it('a tenant named in the query or a header never replaces the signed-in tenant', async () => {
    const app = await buildApp();
    const res = await request(app)
      .get('/projections?tenant=tenant-b')
      .set('Authorization', `Bearer ${await token({ tenant_id: 'tenant-a' })}`)
      .set('X-Tenant-Id', 'tenant-b')
      .set('X-Tenant', 'tenant-b');
    expect(res.status).toBe(200);
    expect(res.body.tenant).toBe('tenant-a');
    expect(received.flatMap((u) => u.searchParams.getAll('tenant'))).not.toContain('tenant-b');
  });

  it("two customers' catalogues each declare their own tenant", async () => {
    const app = await buildApp();
    const [a, b] = await Promise.all([
      request(app).get('/projections').set('Authorization', `Bearer ${await token({ tenant_id: 'tenant-a' })}`),
      request(app).get('/projections').set('Authorization', `Bearer ${await token({ tenant_id: 'tenant-b' })}`),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(a.body.tenant).toBe('tenant-a');
    expect(b.body.tenant).toBe('tenant-b');
  });

  it('a browser session gets the session tenant', async () => {
    const access = await token({ tenant_id: 'tenant-s' });
    const app = await buildApp({ 'keycloak-token': JSON.stringify({ access_token: access }) });
    const res = await request(app).get('/projections');
    expect(res.status).toBe(200);
    expect(res.body.tenant).toBe('tenant-s');
  });

  it('a signed-out request gets 401 and never reaches the projection API', async () => {
    const app = await buildApp();
    const res = await request(app).get('/projections');
    expect(res.status).toBe(401);
    expect(received).toHaveLength(0);
  });

  it('a token without tenant_id gets 403 and never reaches the projection API', async () => {
    const app = await buildApp();
    const res = await request(app)
      .get('/projections')
      .set('Authorization', `Bearer ${await token({ tenant_slug: 'acme' })}`);
    expect(res.status).toBe(403);
    expect(received).toHaveLength(0);
  });

  it('with no signed-in tenant the catalogue is refused, not served without a tenant', async () => {
    upstreamTenant = 'house-tenant';
    const app = await buildUnguardedApp();
    const res = await request(app).get('/projections');
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.body?.tenant).toBeUndefined();
    expect(received).toHaveLength(0);
  });
});
