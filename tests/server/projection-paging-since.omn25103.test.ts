// @vitest-environment node
/**
 * OMN-25103 AC2: on cloud OmniDash the Running figure walks every served page.
 *
 * The browser counts the Running figure over every page of
 * floor-integration-rows.v1: it reads page 1, then asks for the next page with
 * `?since=<next_cursor>` (src/layout/local-page-loader.ts walkCountRows, #553).
 * In http mode the browser reads OmniDash's own GET /projection/:topic, which
 * reads the projection API on its behalf. The projection API pages by `since`,
 * `limit`, `order` and `order_by` (omnimarket src/omnimarket/projection/api_server.py
 * projection_query). Before this change the server dropped the whole query and
 * sent only the signed-in tenant (server/routes.ts readProjectionViaHttp), so
 * every "next page" read got page 1 again, the walk stopped, and the figure
 * read Not measured on dev.dash.omninode.ai whenever the list had two pages.
 *
 * WHAT IS REAL HERE. The auth boundary is the server's own authMiddleware with
 * real RS256 tokens against a local issuer; the projection API is a local HTTP
 * server that pages a fixed list by `since` and records every request. Nothing
 * in the read path is mocked.
 *
 * Failure modes this file is written against:
 * - the bridge drops `since`, so the second page is page 1 again (the bug);
 * - the bridge drops `limit`, `order` or `order_by`;
 * - the bridge forwards a query key the projection read does not page by;
 * - a forwarded query lets a caller-named tenant replace the signed-in one;
 * - a walk over two pages through the bridge does not reach the second page.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import express from 'express';
import rateLimit from 'express-rate-limit';
import request from 'supertest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SignJWT, exportJWK, generateKeyPair, type JWK } from 'jose';

const TOPIC = 'onex.snapshot.projection.floor-integration-rows.v1';
const CLIENT_ID = 'omnidash';

const PAGE_1 = {
  topic: TOPIC,
  rows: [
    { pr_key: 'omnimarket#1', state: 'running' },
    { pr_key: 'omnimarket#2', state: 'not_running' },
  ],
  truncated: true,
  next_cursor: 'cursor-2',
};
const PAGE_2 = {
  topic: TOPIC,
  rows: [{ pr_key: 'omnimarket#3', state: 'running' }],
  truncated: false,
};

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
    const url = new URL(req.url ?? '/', 'http://projection-api');
    received.push(url);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(url.searchParams.get('since') === 'cursor-2' ? PAGE_2 : PAGE_1));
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

async function bearer(tenant: string): Promise<string> {
  const jwt = await new SignJWT({ tenant_id: tenant })
    .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
    .setIssuer(issuerUrl)
    .setAudience(CLIENT_ID)
    .setSubject('user-1')
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(privateKey);
  return `Bearer ${jwt}`;
}

/** The server's own order: the failed-auth rate limit, the auth boundary, then the routes (server/index.ts). */
async function buildApp() {
  vi.resetModules();
  const { authMiddleware } = await import('../../server/auth-middleware.js');
  const routes = (await import('../../server/routes.js')).default;
  const app = express();
  app.use(express.json());
  app.use(rateLimit({ windowMs: 60_000, limit: 1_000, skipSuccessfulRequests: true }));
  app.use(authMiddleware);
  app.use(routes);
  return app;
}

describe('OMN-25103 AC2: the bridge forwards the projection paging values', () => {
  it('projection_paging_since: a next-page read reaches the projection API with its since cursor', async () => {
    const app = await buildApp();
    const res = await request(app)
      .get(`/projection/${TOPIC}?since=cursor-2`)
      .set('Authorization', await bearer('tenant-a'));
    expect(res.status).toBe(200);
    expect(received).toHaveLength(1);
    expect(received[0].searchParams.get('since')).toBe('cursor-2');
    expect(res.body).toEqual(PAGE_2);
  });

  it('projection_paging_values: limit, order and order_by reach the projection API', async () => {
    const app = await buildApp();
    const res = await request(app)
      .get(`/projection/${TOPIC}?limit=500&order=asc&order_by=updated_at`)
      .set('Authorization', await bearer('tenant-a'));
    expect(res.status).toBe(200);
    expect(received).toHaveLength(1);
    expect(received[0].searchParams.get('limit')).toBe('500');
    expect(received[0].searchParams.get('order')).toBe('asc');
    expect(received[0].searchParams.get('order_by')).toBe('updated_at');
  });

  it('projection_paging_only: a key the projection read does not page by is not forwarded', async () => {
    const app = await buildApp();
    const res = await request(app)
      .get(`/projection/${TOPIC}?since=cursor-2&table=delegation_routing&raw=1`)
      .set('Authorization', await bearer('tenant-a'));
    expect(res.status).toBe(200);
    expect(received).toHaveLength(1);
    expect([...received[0].searchParams.keys()].sort()).toEqual(['since', 'tenant']);
  });

  it('projection_paging_tenant: a forwarded query never replaces the signed-in tenant', async () => {
    const app = await buildApp();
    const res = await request(app)
      .get(`/projection/${TOPIC}?since=cursor-2&tenant=tenant-b&TENANT=tenant-c`)
      .set('Authorization', await bearer('tenant-a'));
    expect(res.status).toBe(200);
    expect(received).toHaveLength(1);
    expect(received[0].searchParams.getAll('tenant')).toEqual(['tenant-a']);
    expect(received[0].searchParams.getAll('TENANT')).toEqual([]);
  });

  it('projection_paging_walk: walking by next_cursor through the bridge reaches every page', async () => {
    const app = await buildApp();
    const auth = await bearer('tenant-a');
    const rows: Array<{ pr_key: string; state: string }> = [];
    let path = `/projection/${TOPIC}`;
    for (let page = 0; page < 5; page += 1) {
      const res = await request(app).get(path).set('Authorization', auth);
      expect(res.status).toBe(200);
      rows.push(...res.body.rows);
      if (res.body.truncated !== true) break;
      path = `/projection/${TOPIC}?since=${encodeURIComponent(res.body.next_cursor)}`;
    }
    expect(rows.map((row) => row.pr_key)).toEqual(['omnimarket#1', 'omnimarket#2', 'omnimarket#3']);
    expect(rows.filter((row) => row.state === 'running')).toHaveLength(2);
  });
});
