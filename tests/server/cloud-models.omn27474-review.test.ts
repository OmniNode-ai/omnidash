// @vitest-environment node
/**
 * OMN-27474 r6 AC24, review fixes (independent review of omnidash#574, 2026-12-18).
 *
 * Failure modes, each with a test below:
 *   R1  the API sends its headers, then stalls the body: GET /models never answers (the time limit covered the
 *       headers only), breaking "an API failure is one plain refusal code"
 *   R2  a timed-out request is never cancelled, so its connection stays open
 *   R3  an expired session grant is used as the user's token
 *   R4  a malformed grant (bad JSON, no exp, not a JWT, no access_token) is used, or throws
 *   R5  a request carrying both a valid session grant and a Bearer header forwards the header instead of the session
 *   R6  no valid session and no Bearer header gives a token
 */
import { describe, expect, it } from 'vitest';
import type { Request } from 'express';
import { accessTokenFromRequest, readCloudModelProviders } from '../../src/handlers/cloud-models.js';

const BASE = 'https://api.example.test';

function jwt(payload: Record<string, unknown>): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'none' })}.${part(payload)}.signature`;
}

function req(grant: unknown, bearer?: string): Request {
  const session = grant === undefined ? {} : { 'keycloak-token': typeof grant === 'string' ? grant : JSON.stringify(grant) };
  return { session, headers: bearer === undefined ? {} : { authorization: `Bearer ${bearer}` } } as unknown as Request;
}

const future = Math.floor(Date.now() / 1000) + 3600;
const past = Math.floor(Date.now() / 1000) - 60;

describe('OMN-27474 r6 AC24 review fixes: the time limit covers the whole read', () => {
  it('R1: headers then a stalled body is one plain 502 within the time limit', async () => {
    const stalled = () => Promise.resolve(new Response(new ReadableStream({ start() { /* never enqueues or closes */ } }), {
      status: 200, headers: { 'content-type': 'application/json' },
    }));
    const started = Date.now();
    const out = await readCloudModelProviders({ accessToken: 'token', baseUrl: BASE, fetchImpl: stalled, timeoutMs: 50 });
    expect(out).toEqual({ status: 502, body: { error: 'providers_unreadable' } });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('R2: a request that times out is cancelled through its signal', async () => {
    let signal: AbortSignal | undefined;
    const hang = (_url: string, init: RequestInit) => {
      signal = init.signal ?? undefined;
      return new Promise<Response>(() => { /* never answers */ });
    };
    const out = await readCloudModelProviders({ accessToken: 'token', baseUrl: BASE, fetchImpl: hang, timeoutMs: 50 });
    expect(out.status).toBe(502);
    expect(signal).toBeDefined();
    expect(signal!.aborted).toBe(true);
  });
});

describe('OMN-27474 r6 AC24 review fixes: which token is forwarded', () => {
  it('R3: an expired session grant is no token, and a Bearer header then stands in', () => {
    const expired = jwt({ exp: past });
    expect(accessTokenFromRequest(req({ access_token: expired }))).toBeNull();
    expect(accessTokenFromRequest(req({ access_token: expired }, 'caller-token'))).toBe('caller-token');
  });

  it('R4: a malformed grant is no token and never throws', () => {
    for (const grant of ['{not json', { access_token: jwt({}) }, { access_token: 'not-a-jwt' }, { access_token: 42 }, {}, null]) {
      expect(() => accessTokenFromRequest(req(grant))).not.toThrow();
      expect(accessTokenFromRequest(req(grant))).toBeNull();
    }
  });

  it('R5: a valid session grant is used ahead of a Bearer header', () => {
    const live = jwt({ exp: future });
    expect(accessTokenFromRequest(req({ access_token: live }))).toBe(live);
    expect(accessTokenFromRequest(req({ access_token: live }, 'caller-token'))).toBe(live);
  });

  it('R6: no session and no Bearer header (or an empty one) is no token', () => {
    expect(accessTokenFromRequest(req(undefined))).toBeNull();
    expect(accessTokenFromRequest(req(undefined, ''))).toBeNull();
    expect(accessTokenFromRequest(req(undefined, '   '))).toBeNull();
  });
});
