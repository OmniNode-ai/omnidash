// @vitest-environment node
/**
 * OMN-27474 r6 AC24: the hosted dashboard answers GET /models the way `onex dashboard` does locally.
 *
 * On dev.dash, GET /models fell through to the page HTML, so Settings said the providers "could not be read" (read
 * 2026-12-18 ~15:45Z). The cloud keeps each saved key's provider and its ordered models in the OmniNode API
 * (GET /v1/tenants/me/inference-credentials, the list the app's Provider API Keys page reads), and the dashboard's own
 * sign-in client carries that API's audience (omninode_infra k8s/onex-dev/jobs/desired-clients.json). So the server
 * forwards the signed-in user's own token and serves the local row shape: { providers: [{ provider, set_up, models,
 * last_test, tried_first, first_model }] }.
 *
 * Failure modes, each with a test below:
 *   M1  a key, a key prefix, a key ref or a fingerprint reaches the answer (only the row fields may; r7 AC32 adds
 *       setup_note and test_note, and lists the ten providers: tests/server/cloud-models.omn27474-r7.test.ts)
 *   M2  a withdrawn key (revoked_at set) is listed as set up
 *   M3  two live keys for one provider give two rows, or the older key's models
 *   M4  no signed-in token: the API is called anyway, or the answer is not one plain refusal
 *   M5  no API address configured: the API is called anyway
 *   M6  the API fails, hangs, or answers something that is not a list: the API's own text reaches the page
 *   M7  malformed models (null, not a list, non-text entries) break the row instead of reading as no models
 *   M8  the route is not wired, so GET /models still answers the page HTML
 */
import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { readCloudModelProviders } from '../../src/handlers/cloud-models.js';

const BASE = 'https://api.example.test';
const TEST_TIMEOUT_MS = 5000;
const TOKEN = 'header.payload.signature';
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const live = {
  api_key_ref: 'ref-live-1', name: 'OpenRouter key', provider: 'openrouter', created_at: '2026-12-18T06:51:51Z',
  revoked_at: null, models: ['example-vendor/model-alpha', 'example-vendor/model-beta:free'], version: 3,
  fingerprint: '22f4419a', key_value: 'sk-or-v1-PLACEHOLDER', key_prefix: 'sk-or-v1',
};

describe('OMN-27474 r6 AC24: cloud GET /models', () => {
  it('M1: serves only the row fields, forwarding the user token to the inference-credentials list', async () => {
    const fetchImpl = vi.fn(async () => json([live]));
    const out = await readCloudModelProviders({ accessToken: TOKEN, baseUrl: `${BASE}/`, fetchImpl, timeoutMs: TEST_TIMEOUT_MS });
    expect(out.status).toBe(200);
    const served = (out.body as { providers: Array<Record<string, unknown>> }).providers;
    expect(served).toHaveLength(10);
    expect(served.find(row => row.provider === 'openrouter')).toEqual({
      provider: 'openrouter', set_up: true, models: live.models, last_test: null, tried_first: null,
      first_model: 'example-vendor/model-alpha', setup_note: null, test_note: 'The cloud does not record key tests yet',
    });
    const text = JSON.stringify(out.body);
    for (const hidden of ['PLACEHOLDER', 'sk-or', 'ref-live-1', '22f4419a']) expect(text).not.toContain(hidden);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${BASE}/v1/tenants/me/inference-credentials`);
    expect(new Headers(init.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
  });

  it('M2/M3: a withdrawn key is left out, and one provider with two live keys gives one row from the newest key', async () => {
    const older = { ...live, api_key_ref: 'ref-old', created_at: '2026-12-16T15:04:12Z', models: ['example-vendor/model-gamma:free'] };
    const withdrawn = { ...live, provider: 'gemini', api_key_ref: 'ref-gone', revoked_at: '2026-12-17T00:00:00Z' };
    const out = await readCloudModelProviders({ accessToken: TOKEN, baseUrl: BASE, fetchImpl: async () => json([older, withdrawn, live]), timeoutMs: TEST_TIMEOUT_MS });
    const rows = (out.body as { providers: Array<{ provider: string; set_up: boolean; models: string[] }> }).providers;
    expect(rows.filter(r => r.set_up).map(r => r.provider)).toEqual(['openrouter']);
    expect(rows.find(r => r.provider === 'openrouter')!.models).toEqual(live.models);
  });

  it('M4/M5: no token or no API address answers one plain refusal and never calls the API', async () => {
    const fetchImpl = vi.fn(async () => json([live]));
    const noToken = await readCloudModelProviders({ accessToken: null, baseUrl: BASE, fetchImpl, timeoutMs: TEST_TIMEOUT_MS });
    const noBase = await readCloudModelProviders({ accessToken: TOKEN, baseUrl: '  ', fetchImpl, timeoutMs: TEST_TIMEOUT_MS });
    expect(noToken).toEqual({ status: 401, body: { error: 'not_signed_in' } });
    expect(noBase).toEqual({ status: 503, body: { error: 'models_not_configured' } });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('M6: an API failure, a hang, a thrown error or a non-list answer is one plain 502 with none of its text', async () => {
    const answers: Array<() => Promise<Response>> = [
      async () => json({ detail: 'upstream said sk-or-v1-PLACEHOLDER' }, 500),
      async () => { throw new Error('connect ECONNREFUSED 10.0.0.1'); },
      async () => json({ items: [live] }),
      async () => new Response('<!doctype html><title>x</title>', { status: 200, headers: { 'content-type': 'text/html' } }),
      () => new Promise<Response>(() => { /* never answers */ }),
    ];
    for (const answer of answers) {
      const out = await readCloudModelProviders({ accessToken: TOKEN, baseUrl: BASE, fetchImpl: answer, timeoutMs: 50 });
      expect(out).toEqual({ status: 502, body: { error: 'providers_unreadable' } });
    }
  });

  it('M7: malformed models read as no models, never a crash or a non-text entry', async () => {
    for (const models of [null, undefined, 'model-alpha', [1, null, 'kept/model']]) {
      const out = await readCloudModelProviders({ accessToken: TOKEN, baseUrl: BASE, fetchImpl: async () => json([{ ...live, models }]), timeoutMs: TEST_TIMEOUT_MS });
      const row = (out.body as { providers: Array<{ provider: string; models: unknown; first_model: unknown }> }).providers
        .find(entry => entry.provider === 'openrouter')!;
      expect(row.models).toEqual(Array.isArray(models) ? ['kept/model'] : []);
      expect(row.first_model).toBe(Array.isArray(models) ? 'kept/model' : null);
    }
  });

  it('M8: GET /models is a JSON route on the server, not the page fallback', async () => {
    vi.resetModules();
    const routes = (await import('../../server/routes.js')).default;
    const app = express();
    app.use(routes);
    app.use((_req, res) => res.status(200).type('html').send('<!doctype html>'));
    const res = await request(app).get('/models');
    expect(res.headers['content-type']).toMatch(/json/);
    expect(res.body).toEqual({ error: 'not_signed_in' });
    expect(res.status).toBe(401);
  });
});
