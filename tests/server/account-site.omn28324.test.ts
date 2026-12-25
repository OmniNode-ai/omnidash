// @vitest-environment node
/**
 * OMN-28324 AC2: the web app address the hosted dashboard's menu links to, as the dashboard server answers it.
 *
 * The hosted dashboard and the web app (sign-in, keys, account) are two sites that show one menu. The dashboard's
 * key rows and its account menu open pages on the web app, so the server names that site once, from one setting, and
 * the page builds every link from it.
 *
 * Failure modes, each with a test below:
 *   S1  a plain https address is not served, or is served with its path, query or fragment still on it
 *   S2  an http address, or one carrying a user name or password, is served and the menu links to it
 *   S3  an unset, empty or malformed setting throws, or is served as a link to nowhere
 *   S4  the local dashboard serves an address, so `onex dashboard` on a laptop shows cloud links
 *   E1  the account answer leaves out the email, or takes it from another claim
 *   W1  the settings route does not serve the address, so the page never draws a link
 *   W2  the route serves an address the rule refuses (http), or serves one on the local dashboard
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { accountSiteOrigin, servedAccountSite } from '../../src/handlers/account-site.js';
import { cloudAccess } from '../../src/handlers/cloud-settings.js';

describe('OMN-28324 AC2: the web app address the dashboard server serves', () => {
  it('S1: a plain https address is served as its origin, without path, query or fragment', () => {
    expect(accountSiteOrigin('https://app.example.test')).toBe('https://app.example.test');
    expect(accountSiteOrigin('  https://app.example.test/app/api-keys?x=1#top  ')).toBe('https://app.example.test');
    expect(accountSiteOrigin('https://app.example.test:8443/')).toBe('https://app.example.test:8443');
  });

  it.each([
    ['http', 'http://app.example.test'],
    ['a user name', 'https://someone@app.example.test'],
    ['a user name and password', 'https://someone:secret@app.example.test'],
    ['a javascript address', 'javascript:alert(1)'],
    ['a protocol-relative address', '//app.example.test'],
  ])('S2: %s is not served', (_name, raw) => {
    expect(accountSiteOrigin(raw)).toBeNull();
  });

  it.each([[undefined], [null], [''], ['   '], ['app.example.test'], ['not an address']])('S3: %j is no address and does not throw', (raw) => {
    expect(accountSiteOrigin(raw)).toBeNull();
  });

  it('S4: only the hosted dashboard serves an address', () => {
    expect(servedAccountSite(true, 'https://app.example.test')).toBe('https://app.example.test');
    expect(servedAccountSite(false, 'https://app.example.test')).toBeNull();
    expect(servedAccountSite(true, 'http://app.example.test')).toBeNull();
    expect(servedAccountSite(true, undefined)).toBeNull();
  });
});

const enc = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const token = (claims: Record<string, unknown>) => `${enc({ alg: 'RS256', typ: 'JWT' })}.${enc(claims)}.c2lnbmF0dXJlLWJ5dGVz`;
const NOW = Date.parse('2026-12-25T10:00:00Z');
const EXP = Math.floor(Date.parse('2026-12-25T10:05:00Z') / 1000);

describe('OMN-28324: the account button reads the same two lines on both sites', () => {
  it('E1: the account answer carries the email from the email claim, and none when the token has none', () => {
    const withEmail = cloudAccess({ accessToken: token({ name: 'Example User', email: ' user@example.test ', preferred_username: 'example-user', exp: EXP }),
      tenantClaim: 'tenant_id', sessionEndsAt: null, now: NOW });
    expect(withEmail.status).toBe(200);
    expect(withEmail.status === 200 && withEmail.body.email).toBe('user@example.test');

    const without = cloudAccess({ accessToken: token({ name: 'Example User', preferred_username: 'example-user', exp: EXP }),
      tenantClaim: 'tenant_id', sessionEndsAt: null, now: NOW });
    expect(without.status === 200 && without.body.email).toBeNull();
  });
});

async function buildApp() {
  vi.resetModules();
  const routes = (await import('../../server/routes.js')).default;
  const app = express();
  app.use(express.json());
  app.use(routes);
  return app;
}

describe('OMN-28324 AC2: GET /api/settings/dashboard serves the web app address', () => {
  afterEach(() => {
    delete process.env.OMNIDASH_TENANT_AUTH_MODE;
    delete process.env.OMNIDASH_OIDC_ISSUER_URL;
    delete process.env.OMNIDASH_BASE_URL;
    delete process.env.OMNIWEB_BASE_URL;
  });
  const hosted = () => {
    process.env.OMNIDASH_TENANT_AUTH_MODE = 'required';
    process.env.OMNIDASH_OIDC_ISSUER_URL = 'http://127.0.0.1:9/realms/omninode';
  };

  it('W1: the hosted dashboard serves the setting as an origin', async () => {
    hosted();
    process.env.OMNIWEB_BASE_URL = 'https://app.example.test/app?x=1';
    const res = await request(await buildApp()).get('/api/settings/dashboard');
    expect(res.status).toBe(200);
    expect(res.body.hosted).toBe(true);
    expect(res.body.account_site).toBe('https://app.example.test');
  });

  it('W1: a dashboard that is hosted by its deployed address alone serves it too', async () => {
    process.env.OMNIDASH_TENANT_AUTH_MODE = 'disabled';
    process.env.OMNIDASH_BASE_URL = 'https://dash.example.test';
    process.env.OMNIWEB_BASE_URL = 'https://app.example.test';
    const res = await request(await buildApp()).get('/api/settings/dashboard');
    expect(res.body).toMatchObject({ hosted: true, account_site: 'https://app.example.test' });
  });

  it('W2: an http setting is served as none', async () => {
    hosted();
    process.env.OMNIWEB_BASE_URL = 'http://app.example.test';
    const res = await request(await buildApp()).get('/api/settings/dashboard');
    expect(res.body).toMatchObject({ hosted: true, account_site: null });
  });

  it('W2: the local dashboard serves none, whatever the setting holds', async () => {
    process.env.OMNIDASH_TENANT_AUTH_MODE = 'disabled';
    process.env.OMNIWEB_BASE_URL = 'https://app.example.test';
    const res = await request(await buildApp()).get('/api/settings/dashboard');
    expect(res.body).toMatchObject({ hosted: false, account_site: null });
  });
});
