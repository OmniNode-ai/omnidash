// @vitest-environment node
/**
 * OMN-27474 AC5: a per-run read on cloud OmniDash returns only that run.
 *
 * Workflow reads a run's steps and its decision row for that run alone: the browser asks
 * GET /projection/:topic?correlation_id=<run> (src/layout/local-page-loader.ts readPerRun and
 * readRunDecision). In http mode the server reads the projection API on the browser's behalf
 * (server/routes.ts readProjectionViaHttp), and before this change it forwarded only the paging
 * values (since, limit, order, order_by) and the tenant. The run id never reached the projection
 * API, which filters by it (omnimarket projection/read_page.py), so on dev.dash.omninode.ai on
 * 2026-12-17 a read for one run returned all 19 runs and Workflow said the prompt belonged to
 * another run.
 *
 * WHAT IS REAL HERE. As in projection-paging-since.omn25103.test.ts: the server's own
 * authMiddleware with real RS256 tokens against a local issuer, and a local HTTP stand-in for the
 * projection API that filters by correlation_id and records every request. Nothing in the read
 * path is mocked.
 *
 * Failure modes this file is written against:
 * - the bridge drops correlation_id, so a one-run read returns every run (the bug);
 * - a caller-named tenant rides along with correlation_id and replaces the signed-in one;
 * - correlation_id is sent when the caller asked for none, narrowing a list read;
 * - forwarding correlation_id opens the door to other keys the read does not filter by;
 * - the paging values stop being forwarded beside correlation_id.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import express from 'express';
import rateLimit from 'express-rate-limit';
import request from 'supertest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SignJWT, exportJWK, generateKeyPair, type JWK } from 'jose';

const TOPIC = 'onex.snapshot.projection.delegation.run-trace.v1';
const CLIENT_ID = 'omnidash';

// 19 runs, as on dev.dash.omninode.ai for tenant b5143306 on 2026-12-17, two steps each.
const RUN_IDS = Array.from({ length: 19 }, (_, index) => `run-${String(index + 1).padStart(2, '0')}`);
const ALL_ROWS = RUN_IDS.flatMap((correlation_id) => [1, 2].map((step_sequence) => ({ correlation_id, step_sequence })));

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
    // The projection API filters by correlation_id when it is given (omnimarket projection/read_page.py).
    const wanted = url.searchParams.get('correlation_id');
    const rows = wanted === null ? ALL_ROWS : ALL_ROWS.filter((row) => row.correlation_id === wanted);
    res.end(JSON.stringify({ topic: TOPIC, rows, truncated: false }));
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

describe('OMN-27474 AC5: the bridge forwards the run id of a per-run read', () => {
  it('projection_run_filter: a read for one run reaches the projection API with its correlation_id and returns only that run', async () => {
    const app = await buildApp();
    const res = await request(app)
      .get(`/projection/${TOPIC}?correlation_id=run-07`)
      .set('Authorization', await bearer('tenant-a'));
    expect(res.status).toBe(200);
    expect(received).toHaveLength(1);
    expect(received[0].searchParams.get('correlation_id')).toBe('run-07');
    expect(res.body.rows).toHaveLength(2);
    expect(new Set(res.body.rows.map((row: { correlation_id: string }) => row.correlation_id))).toEqual(new Set(['run-07']));
  });

  it('projection_run_filter_tenant: a caller-named tenant beside correlation_id never replaces the signed-in one', async () => {
    const app = await buildApp();
    const res = await request(app)
      .get(`/projection/${TOPIC}?correlation_id=run-07&tenant=tenant-b&TENANT=tenant-c`)
      .set('Authorization', await bearer('tenant-a'));
    expect(res.status).toBe(200);
    expect(received).toHaveLength(1);
    expect(received[0].searchParams.getAll('tenant')).toEqual(['tenant-a']);
    expect(received[0].searchParams.getAll('TENANT')).toEqual([]);
  });

  it('projection_run_filter_absent: a list read with no run id sends none and returns every run', async () => {
    const app = await buildApp();
    const res = await request(app).get(`/projection/${TOPIC}`).set('Authorization', await bearer('tenant-a'));
    expect(res.status).toBe(200);
    expect(received).toHaveLength(1);
    expect(received[0].searchParams.has('correlation_id')).toBe(false);
    expect(res.body.rows).toHaveLength(ALL_ROWS.length);
  });

  it('projection_run_filter_only: correlation_id and the paging values are forwarded, nothing else', async () => {
    const app = await buildApp();
    const res = await request(app)
      .get(`/projection/${TOPIC}?correlation_id=run-07&limit=50&order_by=step_sequence&session_id=s1&raw=1`)
      .set('Authorization', await bearer('tenant-a'));
    expect(res.status).toBe(200);
    expect(received).toHaveLength(1);
    expect([...received[0].searchParams.keys()].sort()).toEqual(['correlation_id', 'limit', 'order_by', 'tenant']);
  });
});
