// @vitest-environment node
/**
 * OMN-27474 r7 AC34/AC35: the hosted Settings sections Access and System status, as the dashboard server answers them.
 *
 * dev.dash Settings showed two sections where the local dashboard shows four (read 2026-12-23 13:00Z): AC6 had left out
 * Access and System status because the local ones describe this machine. Revision 7 gives the hosted dashboard cloud
 * versions: Access from the signed-in user's own sign-in token, System status from the server's own health reads of the
 * two cloud services it reads.
 *
 * Failure modes, each with a test below:
 *   A1  the access answer carries the token, a part of it, or a claim it does not show (the user id)
 *   A2  the name, company or session end comes from the wrong claim, or a missing claim breaks the answer
 *   A3  no usable token (none, malformed, expired, no expiry) still answers an account
 *   S1  a service that answers is not running, or one that fails or throws is not "not answering"
 *   S2  a service that never answers holds the answer past the time limit
 *   S3  the status answer carries an internal address or the service's own error text
 *   S4  a service with no configured address is called anyway, or reads as running
 *   W1  the two routes are not wired, so the page would read the HTML fallback
 */
import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { cloudAccess, readCloudSystemStatus } from '../../src/handlers/cloud-settings.js';

const enc = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const token = (claims: Record<string, unknown>) => `${enc({ alg: 'RS256', typ: 'JWT' })}.${enc(claims)}.c2lnbmF0dXJlLWJ5dGVz`;
const NOW = Date.parse('2026-12-23T14:00:00Z');
const EXP = Math.floor(Date.parse('2026-12-23T14:05:00Z') / 1000);
const CLAIMS = {
  sub: 'user-id-0001', name: 'Example User', email: 'user@example.test', preferred_username: 'example-user',
  tenant_id: 'tenant-id-0001', tenant_slug: 'example-co', exp: EXP,
};
const SESSION_ENDS = new Date('2026-12-23T22:00:00Z');

describe('OMN-27474 r7 AC34: the hosted Access answer', () => {
  it('A1/A2: names the user, the company, the protection and the session end, and nothing of the token', () => {
    const jwt = token(CLAIMS);
    const out = cloudAccess({ accessToken: jwt, tenantClaim: 'tenant_id', sessionEndsAt: SESSION_ENDS, now: NOW });
    expect(out).toEqual({ status: 200, body: {
      signed_in_as: 'Example User', email: 'user@example.test', company: 'example-co', protection: 'OmniNode sign-in',
      session_ends_at: '2026-12-23T22:00:00.000Z',
    } });
    const text = JSON.stringify(out);
    for (const part of [jwt, ...jwt.split('.'), 'user-id-0001', 'RS256']) expect(text).not.toContain(part);
  });

  it('A2: falls back to the email, then the tenant id from the configured claim, then the token expiry', () => {
    const rest = Object.fromEntries(Object.entries(CLAIMS).filter(([key]) => key !== 'name' && key !== 'tenant_slug'));
    const out = cloudAccess({ accessToken: token({ ...rest, org_id: 'org-0002' }), tenantClaim: 'org_id', sessionEndsAt: null, now: NOW });
    expect(out).toEqual({ status: 200, body: {
      signed_in_as: 'user@example.test', email: 'user@example.test', company: 'org-0002', protection: 'OmniNode sign-in',
      session_ends_at: new Date(EXP * 1000).toISOString(),
    } });
    const bare = cloudAccess({ accessToken: token({ exp: EXP }), tenantClaim: 'tenant_id', sessionEndsAt: null, now: NOW });
    expect(bare).toEqual({ status: 200, body: {
      signed_in_as: null, email: null, company: null, protection: 'OmniNode sign-in', session_ends_at: new Date(EXP * 1000).toISOString(),
    } });
  });

  it('A3: no token, a malformed one, an expired one or one with no expiry is one plain refusal', () => {
    const refused = { status: 401, body: { error: 'not_signed_in' } };
    for (const accessToken of [null, '', 'not-a-token', 'a.%%%.c', token({ ...CLAIMS, exp: EXP - 3600 }), token({ ...CLAIMS, exp: undefined })]) {
      expect(cloudAccess({ accessToken, tenantClaim: 'tenant_id', sessionEndsAt: SESSION_ENDS, now: NOW })).toEqual(refused);
    }
  });
});

const DATA = 'http://projection-api.internal.example:3002';
const API = 'https://api.internal.example/';
const ok = () => new Response('{"status":"ok"}', { status: 200, headers: { 'content-type': 'application/json' } });

describe('OMN-27474 r7 AC35: the hosted System status answer', () => {
  it('S1: two services that answer are running, each read at /health, with the time they were checked', async () => {
    const fetchImpl = vi.fn(async () => ok());
    const out = await readCloudSystemStatus({ dashboardDataUrl: DATA, apiBaseUrl: API, fetchImpl, timeoutMs: 1000, now: () => new Date(NOW) });
    expect(out).toEqual({ services: [
      { name: 'Dashboard data', state: 'running', checked_at: '2026-12-23T14:00:00.000Z' },
      { name: 'OmniNode API', state: 'running', checked_at: '2026-12-23T14:00:00.000Z' },
    ] });
    expect(fetchImpl.mock.calls.map(call => (call as unknown as [string])[0]).sort())
      .toEqual([`${DATA}/health`, 'https://api.internal.example/health']);
  });

  it('S1/S3: a failed, refused or thrown read is not answering, and no address or error text reaches the answer', async () => {
    const failures: Array<() => Promise<Response>> = [
      async () => new Response('upstream projection-api.internal.example down: ECONNRESET', { status: 503 }),
      async () => { throw new Error('connect ECONNREFUSED dashboard-data.internal.example:3002'); },
      async () => new Response('', { status: 404 }),
    ];
    for (const failure of failures) {
      const out = await readCloudSystemStatus({ dashboardDataUrl: DATA, apiBaseUrl: API, fetchImpl: failure, timeoutMs: 1000, now: () => new Date(NOW) });
      expect(out.services.map(service => service.state)).toEqual(['not_answering', 'not_answering']);
      const text = JSON.stringify(out);
      for (const hidden of ['internal.example', 'ECONN', '3002', 'down']) expect(text).not.toContain(hidden);
    }
  });

  it('S2: a service that never answers is not answering once the time limit passes, and the other is still read', async () => {
    const fetchImpl = async (url: string) => (url.startsWith(DATA) ? new Promise<Response>(() => { /* never answers */ }) : ok());
    const started = Date.now();
    const out = await readCloudSystemStatus({ dashboardDataUrl: DATA, apiBaseUrl: API, fetchImpl, timeoutMs: 50, now: () => new Date(NOW) });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(out.services.map(service => [service.name, service.state])).toEqual([['Dashboard data', 'not_answering'], ['OmniNode API', 'running']]);
  });

  it('S4: a service with no configured address is not answering and is never called', async () => {
    const fetchImpl = vi.fn(async () => ok());
    for (const missing of [null, undefined, '', '   ']) {
      const out = await readCloudSystemStatus({ dashboardDataUrl: missing, apiBaseUrl: missing, fetchImpl, timeoutMs: 1000, now: () => new Date(NOW) });
      expect(out.services.map(service => service.state)).toEqual(['not_answering', 'not_answering']);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('OMN-27474 r7 W1: the hosted Settings routes are JSON routes on the server', () => {
  it('answers both, ahead of the page fallback', async () => {
    vi.resetModules();
    delete process.env.ONEX_API_BASE_URL;
    const routes = (await import('../../server/routes.js')).default;
    const app = express();
    app.use(routes);
    app.use((_req, res) => res.status(200).type('html').send('<!doctype html>'));
    const access = await request(app).get('/api/hosted/access');
    expect(access.status).toBe(401);
    expect(access.body).toEqual({ error: 'not_signed_in' });
    const status = await request(app).get('/api/hosted/system-status');
    expect(status.status).toBe(200);
    expect(status.headers['content-type']).toMatch(/json/);
    expect((status.body as { services: Array<{ name: string }> }).services.map(service => service.name)).toEqual(['Dashboard data', 'OmniNode API']);
  });
});
