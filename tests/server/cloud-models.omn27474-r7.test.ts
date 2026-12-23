// @vitest-environment node
/**
 * OMN-27474 r7 AC32/AC36: the cloud provider list names the ten providers onex offers, set up or not, and says plainly
 * that the cloud does not record key tests yet.
 *
 * dev.dash Settings listed one provider where the local dashboard lists ten (read 2026-12-23 13:00Z), and a set-up cloud
 * provider's Last test read "Not tested", although the cloud records no key tests: the OmniNode API's saved-key rows
 * carry api_key_ref, name, provider, created_at, revoked_at and models, and no test (omnimarket
 * node_inference_credentials, read 2026-12-23 13:45Z).
 *
 * Failure modes, each with a test below:
 *   P1  fewer than ten rows, or not in onex's order, or the provider with a live key reads not set up
 *   P2  a provider that is not set up names a terminal command (cloud users add keys in the app) or says nothing
 *   P3  Local Provider or OpenAI-compatible, which the cloud cannot use yet, points to the app's key page
 *   P4  a key, a key ref or a fingerprint reaches any row
 *   P5  a set-up row reads as untested instead of saying the cloud records no tests; a row not set up carries the note
 *   P6  a provider with a live key that is not one of the ten is dropped
 */
import { describe, expect, it } from 'vitest';
import { readCloudModelProviders } from '../../src/handlers/cloud-models.js';

const BASE = 'https://api.example.test';
const TOKEN = 'header.payload.signature';
const TEN = ['gemini', 'openrouter', 'openai', 'reflection', 'anthropic', 'glm', 'opencode', 'opencode-go', 'local', 'openai_compatible'];
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

const live = {
  api_key_ref: 'ref-live-1', name: 'OpenRouter key', provider: 'openrouter', created_at: '2026-12-18T06:51:51Z',
  revoked_at: null, models: ['example-vendor/model-alpha', 'example-vendor/model-beta:free'],
  fingerprint: '22f4419a', key_value: 'sk-or-v1-PLACEHOLDER',
};
const withdrawn = { ...live, provider: 'gemini', api_key_ref: 'ref-gone', revoked_at: '2026-12-17T00:00:00Z' };

type Row = { provider: string; set_up: boolean; models: string[]; setup_note: string | null; test_note: string | null; last_test: unknown };
async function rowsFor(keys: unknown[]): Promise<Row[]> {
  const out = await readCloudModelProviders({ accessToken: TOKEN, baseUrl: BASE, fetchImpl: async () => json(keys), timeoutMs: 5000 });
  expect(out.status).toBe(200);
  return (out.body as { providers: Row[] }).providers;
}

describe('OMN-27474 r7 AC32/AC36: the cloud lists the ten providers onex offers', () => {
  it('P1: ten rows in onex order, set up only where the tenant holds a live key', async () => {
    const rows = await rowsFor([withdrawn, live]);
    expect(rows.map(row => row.provider)).toEqual(TEN);
    expect(rows.filter(row => row.set_up).map(row => row.provider)).toEqual(['openrouter']);
    expect(rows.find(row => row.provider === 'openrouter')!.models).toEqual(live.models);
    expect(rows.filter(row => !row.set_up).every(row => row.models.length === 0)).toBe(true);
  });

  it('P1: a tenant with no saved key still sees all ten, none set up', async () => {
    const rows = await rowsFor([]);
    expect(rows.map(row => row.provider)).toEqual(TEN);
    expect(rows.some(row => row.set_up)).toBe(false);
  });

  it('P2/P3: a provider not set up says where its key is added, in one plain sentence; the two local-only say so', async () => {
    const rows = await rowsFor([live]);
    expect(rows.filter(entry => !entry.set_up)).toHaveLength(9);
    for (const row of rows.filter(entry => !entry.set_up)) {
      expect(row.setup_note).not.toBeNull();
      expect(row.setup_note).not.toMatch(/onex models add/);
      if (row.provider === 'local' || row.provider === 'openai_compatible') {
        expect(row.setup_note).toBe('Used from onex on your own computer; the cloud does not use it yet.');
      } else {
        expect(row.setup_note).toBe('Add its key on the Provider API Keys page in the OmniNode app.');
      }
    }
  });

  it('P4: no key, key ref or fingerprint reaches any row', async () => {
    const text = JSON.stringify(await rowsFor([withdrawn, live]));
    for (const hidden of ['PLACEHOLDER', 'sk-or', 'ref-live-1', 'ref-gone', '22f4419a', 'OpenRouter key']) expect(text).not.toContain(hidden);
  });

  it('P5: a set-up row says the cloud does not record key tests yet; a row not set up carries no test note', async () => {
    const rows = await rowsFor([live]);
    const openrouter = rows.find(row => row.provider === 'openrouter')!;
    expect(openrouter.last_test).toBeNull();
    expect(openrouter.test_note).toBe('The cloud does not record key tests yet');
    expect(openrouter.setup_note).toBeNull();
    expect(rows.filter(row => !row.set_up).every(row => row.test_note === null)).toBe(true);
  });

  it('P6: a provider with a live key that is not one of the ten keeps its row, after the ten', async () => {
    const rows = await rowsFor([live, { ...live, provider: 'example-provider', api_key_ref: 'ref-other' }]);
    expect(rows.map(row => row.provider)).toEqual([...TEN, 'example-provider']);
    expect(rows.at(-1)!.set_up).toBe(true);
  });
});
