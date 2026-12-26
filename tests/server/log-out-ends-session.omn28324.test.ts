// @vitest-environment node
/**
 * OMN-28324 AC8: a log out on the web app ends the hosted dashboard too.
 *
 * The hosted dashboard keeps its own session, so it has to learn from the sign-in server that a session has ended. This drives the real server (server/index.ts)
 * over HTTP, with a real authorization-code sign-in against a sign-in server in this process.
 *
 * Failure modes this file catches:
 *   D1  a page is served after the session ended at the sign-in server;
 *   D2  a data read is answered after the session ended, or its refusal carries something of the account;
 *   D3  a live session is refused or made to sign in again;
 *   D4  a sign-in server that refuses even a fresh or a just refreshed session puts the browser in a loop;
 *   D5  a sign-in server that is silent, failing or answering something else hangs the read or signs people out;
 *   D6  the token is put in an address or the log, or follows a redirect;
 *   D7  every read of a page asks the sign-in server, so one open dashboard floods it;
 *   D8  with no web app address set, or on a local dashboard, the sign-in server is asked at all;
 *   D9  after signing in again the earlier account is still shown, or one person's answer decides for another;
 *   D10 a live person whose access token has run out and been refreshed is signed out;
 *   D11 a slow refusal of an old token wipes a newer sign-in made meanwhile, or answers with an address taken from
 *       the request, which could name another site.
 */
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

type Mode = 'bySession' | 'refuseAll' | 'silent' | 'serverError' | 'forbidden' | 'redirectAway';
const REALM = '/realms/sign-in-e2e';

/** A sign-in server that keeps one browser session: ending it refuses its tokens before they expire. */
class SignInServer {
  issuer = '';
  mode: Mode = 'bySession';
  alive = true;
  account = 'user-1';
  /** How long ago its tokens say they were issued: a person who has been signed in for a while, unless a test says otherwise. */
  issuedAgo = 60;
  /** How long an access token lasts from now, in seconds. */
  accessLife = 300;
  refreshes = 0;
  /** Hold the next refusal back this long, once. */
  nextRefusalDelay = 0;
  asked: { url: string; bearer: string }[] = [];
  signInPages = 0;
  redirected = 0;
  private session = randomUUID();
  private codes = new Map<string, { session: string; account: string }>();
  private tokens = new Map<string, string>();
  private refreshable = new Map<string, { session: string; account: string }>();
  private server!: Server;

  private live = new Set<string>();

  end() { this.alive = false; this.live.clear(); }
  /** End every session but the latest. */
  endEarlier() { this.live = new Set([this.session]); }
  /** The next sign-in is this account's, in a session of its own; `alsoLive` leaves earlier sessions open. */
  signInAs(account: string, { alsoLive = false } = {}) {
    if (!alsoLive) this.live.clear();
    this.account = account; this.alive = true; this.session = randomUUID(); this.live.add(this.session);
  }
  reset() { this.mode = 'bySession'; this.issuedAgo = 60; this.accessLife = 300; this.refreshes = 0; this.nextRefusalDelay = 0; this.asked = []; this.signInPages = 0; this.redirected = 0; this.signInAs('user-1'); }

  async start() {
    const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
    const jwk = { ...(await exportJWK(publicKey)), kid: 'k', alg: 'RS256', use: 'sig' };
    const sign = (claims: Record<string, unknown>, audience: string, life = 300) => new SignJWT({ ...claims, jti: randomUUID() })
      .setProtectedHeader({ alg: 'RS256', kid: 'k' }).setIssuedAt(Math.floor(Date.now() / 1000) - this.issuedAgo).setIssuer(this.issuer).setAudience(audience)
      .setExpirationTime(Math.floor(Date.now() / 1000) + life).sign(privateKey);
    this.server = createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      let body = '';
      for await (const chunk of req) body += String(chunk);
      const json = (status: number, value: unknown) => void res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
      const at = `${REALM}/protocol/openid-connect`;
      if (url.pathname === `${at}/certs`) return json(200, { keys: [jwk] });
      if (url.pathname === `${at}/auth`) {
        this.signInPages += 1;
        if (!this.alive) return void res.writeHead(200, { 'content-type': 'text/html' }).end('<h1>Sign in to your account</h1>');
        const code = randomUUID();
        this.codes.set(code, { session: this.session, account: this.account });
        const back = new URL(url.searchParams.get('redirect_uri') ?? '');
        back.searchParams.set('code', code);
        back.searchParams.set('state', url.searchParams.get('state') ?? '');
        return void res.writeHead(302, { location: back.href }).end();
      }
      if (url.pathname === `${at}/token`) {
        const asked = new URLSearchParams(body);
        const refreshing = asked.get('grant_type') === 'refresh_token';
        if (refreshing) this.refreshes += 1;
        const issued = refreshing ? (this.alive ? this.refreshable.get(asked.get('refresh_token') ?? '') : undefined) : this.codes.get(asked.get('code') ?? '');
        if (!issued) return json(400, { error: 'invalid_grant' });
        const claims = { sub: issued.account, email: `${issued.account}@example.test`, tenant_id: `tenant-of-${issued.account}`, sid: issued.session };
        const access = await sign({ ...claims, typ: 'Bearer' }, 'onex-api', this.accessLife);
        const refresh = await sign({ ...claims, typ: 'Refresh' }, this.issuer);
        this.tokens.set(access, issued.session);
        this.refreshable.set(refresh, issued);
        return json(200, {
          access_token: access, id_token: await sign({ ...claims, typ: 'ID' }, 'omnidash'),
          refresh_token: refresh, token_type: 'Bearer', expires_in: this.accessLife,
        });
      }
      if (url.pathname === `${at}/userinfo`) {
        const bearer = (req.headers.authorization ?? '').replace(/^Bearer /, '');
        this.asked.push({ url: req.url ?? '', bearer });
        if (this.mode === 'silent') return;
        if (this.mode === 'serverError') return json(503, {});
        if (this.mode === 'forbidden') return json(403, {});
        if (this.mode === 'redirectAway') return void res.writeHead(302, { location: '/elsewhere' }).end();
        if (this.mode === 'bySession' && this.alive && this.live.has(this.tokens.get(bearer) ?? '')) return json(200, { sub: this.account });
        const delay = this.nextRefusalDelay;
        this.nextRefusalDelay = 0;
        if (delay) await new Promise((done) => setTimeout(done, delay));
        return json(401, {});
      }
      if (url.pathname === '/elsewhere') this.redirected += 1;
      return json(404, {});
    });
    await new Promise<void>((done) => this.server.listen(0, '127.0.0.1', done));
    this.issuer = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}${REALM}`;
  }

  async stop() {
    this.server.closeAllConnections();
    await new Promise((done) => this.server.close(done));
  }
}

/** Just enough browser: one cookie jar per host, redirects followed as a page navigation. */
class Browser {
  private jars = new Map<string, Map<string, string>>();

  async request(address: string, headers: Record<string, string> = {}) {
    const { host } = new URL(address);
    const jar = this.jars.get(host) ?? new Map<string, string>();
    this.jars.set(host, jar);
    const response = await fetch(address, { redirect: 'manual', headers: { ...headers, cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } });
    for (const line of response.headers.getSetCookie()) {
      const [pair = ''] = line.split(';');
      jar.set(pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1));
    }
    return { status: response.status, location: response.headers.get('location'), body: await response.text(), address };
  }

  /** Open a page as a person does; stops after `limit` redirects, which is what a loop looks like. */
  async open(address: string, limit = 12) {
    let at = address;
    for (let hops = 0; ; hops += 1) {
      const got = await this.request(at, { accept: 'text/html', 'sec-fetch-dest': 'document' });
      if (!got.location || got.status < 300 || got.status > 399) return { ...got, hops, looped: false };
      if (hops >= limit) return { ...got, hops, looped: true };
      at = new URL(got.location, at).href;
    }
  }

  read(address: string) { return this.request(address, { accept: 'application/json', 'sec-fetch-dest': 'empty' }); }
}

const signIn = new SignInServer();
let dash: Server;
let base = '';
const logged: string[] = [];

async function serve(webApp: string, address = 'https://dash.example.test') {
  vi.resetModules();
  vi.stubEnv('KEYCLOAK_ISSUER', signIn.issuer);
  vi.stubEnv('KEYCLOAK_CLIENT_ID', 'omnidash');
  vi.stubEnv('KEYCLOAK_CLIENT_SECRET', randomUUID());
  vi.stubEnv('SESSION_STORE_URL', '');
  vi.stubEnv('OMNIDASH_BASE_URL', address);
  vi.stubEnv('OMNIWEB_BASE_URL', webApp);
  const { app } = (await import('../../server/index.js')) as { app: import('express').Express };
  dash = createServer(app);
  await new Promise<void>((done) => dash.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(dash.address() as AddressInfo).port}`;
}
async function close() {
  dash.closeAllConnections();
  await new Promise((done) => dash.close(done));
  vi.unstubAllEnvs();
}
const ACCESS = '/api/hosted/access';

beforeAll(() => signIn.start());
afterAll(() => signIn.stop());
beforeEach(() => {
  signIn.reset();
  logged.length = 0;
  for (const method of ['log', 'warn', 'error'] as const) vi.spyOn(console, method).mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(' ')));
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

/** Sign in for real and check the account is readable. */
async function signedIn(): Promise<Browser> {
  const browser = new Browser();
  const page = await browser.open(`${base}/overview`);
  expect(page.looped, 'the sign-in finished').toBe(false);
  expect(new URL(page.address).origin, 'and came back to the dashboard').toBe(base);
  const read = await browser.read(`${base}${ACCESS}`);
  expect(read.status, 'positive control: a live session reads its own account (D3)').toBe(200);
  expect(read.body).toContain('user-1@example.test');
  return browser;
}

describe('hosted, with the web app address set', () => {
  beforeAll(() => serve('https://app.example.test'));
  afterAll(close);

  it('serves a live session with one sign-in, and sends the token in a header only', async () => {
    const browser = await signedIn();
    await browser.open(`${base}/runs`);
    expect(signIn.signInPages, 'one sign-in (D3)').toBe(1);
    expect(signIn.asked.length, 'positive control: the sign-in server was asked').toBeGreaterThan(0);
    for (const { url, bearer } of signIn.asked) {
      expect(url, 'nothing in the address (D6)').toBe(`${REALM}/protocol/openid-connect/userinfo`);
      expect(bearer.split('.'), 'the token came in the header').toHaveLength(3);
      expect(logged.join('\n'), 'and is in no log line (D6)').not.toContain(bearer);
    }
  });

  it('asks for a sign-in on the next page once the session has ended elsewhere', async () => {
    const browser = await signedIn();
    signIn.end();
    const page = await browser.open(`${base}/overview`);
    expect(page.body, 'the sign-in form, not the dashboard (D1)').toContain('Sign in to your account');
    const read = await browser.read(`${base}${ACCESS}`);
    expect(read.status, 'and the data is refused (D2)').toBe(401);
    expect(read.body).not.toContain('user-1');
  });

  it('refuses data to a page left open within a few seconds of the session ending', async () => {
    const browser = await signedIn();
    signIn.end();
    await expect.poll(async () => (await browser.read(`${base}${ACCESS}`)).status, { message: 'refused (D2)', timeout: 9_000, interval: 500 }).toBe(401);
  }, 15_000);

  it('shows the new account after signing in again as somebody else', async () => {
    const browser = await signedIn();
    signIn.end();
    await browser.open(`${base}/overview`);
    signIn.signInAs('user-2');
    await browser.open(`${base}/overview`);
    const read = await browser.read(`${base}${ACCESS}`);
    expect(read.body, 'the new account (D9)').toContain('user-2@example.test');
    expect(read.body, 'and not the earlier one (D9)').not.toContain('user-1');
  });

  it('does not loop when the sign-in server refuses every session', async () => {
    signIn.mode = 'refuseAll';
    signIn.issuedAgo = 0;
    const page = await new Browser().open(`${base}/overview`);
    expect(page.looped, 'the browser stopped (D4)').toBe(false);
    expect(signIn.signInPages, 'after one sign-in (D4)').toBe(1);
    expect(page.status, 'on a page that says so').toBe(401);
    expect(page.body, 'with a way to try again').toContain('href="/"');
  });

  it('does not loop when the sign-in server refuses a token it has just refreshed', async () => {
    signIn.accessLife = 3;
    const browser = await signedIn();
    signIn.accessLife = 300;
    await new Promise((done) => setTimeout(done, 3_500));
    signIn.mode = 'refuseAll';
    signIn.issuedAgo = 0;
    const page = await browser.open(`${base}/overview`);
    expect(signIn.refreshes, 'positive control: the token was refreshed').toBeGreaterThan(0);
    expect(page.looped, 'the browser stopped (D4)').toBe(false);
    expect(page.body, 'on the page that says so (D4)').toContain('You are signed out');
  }, 15_000);

  it.each(['silent', 'serverError', 'forbidden', 'redirectAway'] as const)('keeps the session, promptly, when the sign-in server is %s', async (mode) => {
    const browser = await signedIn();
    signIn.mode = mode;
    const started = Date.now();
    const page = await browser.open(`${base}/overview`);
    expect(Date.now() - started, 'promptly (D5)').toBeLessThan(5_000);
    expect(new URL(page.address).origin, 'still on the dashboard (D5)').toBe(base);
    expect((await browser.read(`${base}${ACCESS}`)).status, 'and still signed in (D5)').toBe(200);
    expect(signIn.signInPages, 'with no further sign-in (D5)').toBe(1);
    expect(signIn.redirected, 'the token followed no redirect (D6)').toBe(0);
    expect(logged.join('\n'), 'and the log says it could not be confirmed').toContain('could not confirm the session');
    for (const { bearer } of signIn.asked) expect(logged.join('\n'), 'without the token (D6)').not.toContain(bearer);
  }, 15_000);

  it('keeps a live person signed in when their access token runs out and is refreshed', async () => {
    signIn.accessLife = 3;
    const browser = await signedIn();
    signIn.accessLife = 300;
    await new Promise((done) => setTimeout(done, 3_500));
    const page = await browser.open(`${base}/overview`);
    expect(new URL(page.address).origin, 'the page is served (D10)').toBe(base);
    expect((await browser.read(`${base}${ACCESS}`)).status, 'and the data (D10)').toBe(200);
    expect(signIn.refreshes, 'positive control: the token was refreshed').toBeGreaterThan(0);
    expect(signIn.signInPages, 'with no further sign-in (D10)').toBe(1);
  }, 15_000);

  it('does not let a slow refusal of an old token wipe a newer sign-in', async () => {
    const browser = await signedIn();
    signIn.end();
    signIn.nextRefusalDelay = 1_500;
    const slow = browser.request(`${base}//other.example/runs`, { accept: 'text/html', 'sec-fetch-dest': 'document' });
    await expect.poll(() => signIn.nextRefusalDelay, { message: 'positive control: the slow refusal is under way' }).toBe(0);
    signIn.signInAs('user-1');
    await browser.open(`${base}/overview`);
    expect((await browser.read(`${base}${ACCESS}`)).status, 'positive control: signed in again').toBe(200);
    const late = await slow;
    expect((await browser.read(`${base}${ACCESS}`)).status, 'still signed in after the late refusal (D11)').toBe(200);
    expect(late.location, 'the slow page goes to the sign-in server and nowhere else (D11)').toContain(`${signIn.issuer}/protocol/openid-connect/auth`);
  }, 15_000);

  it('does not let one person\'s answer decide for another', async () => {
    const first = await signedIn();
    signIn.signInAs('user-2', { alsoLive: true });
    const second = new Browser();
    await second.open(`${base}/overview`);
    signIn.endEarlier();
    await new Promise((done) => setTimeout(done, 5_200)); // past the time one answer is shared
    expect((await second.read(`${base}${ACCESS}`)).body, 'positive control: the second person is served').toContain('user-2@example.test');
    expect((await first.read(`${base}${ACCESS}`)).status, 'and the first, whose session ended, is not (D9)').toBe(401);
    expect((await second.read(`${base}${ACCESS}`)).status, 'nor does that sign the second out (D9)').toBe(200);
  }, 15_000);

  it('asks once for a page full of reads, not once for each', async () => {
    const browser = await signedIn();
    await browser.open(`${base}/overview`);
    signIn.asked = [];
    await Promise.all(Array.from({ length: 30 }, () => browser.read(`${base}${ACCESS}`)));
    expect(signIn.asked.length, 'at most one question for thirty reads (D7)').toBeLessThanOrEqual(1);
  });
});

describe('with no web app address set', () => {
  beforeAll(() => serve(''));
  afterAll(close);

  it('changes nothing and never asks the sign-in server', async () => {
    const browser = await signedIn();
    signIn.end();
    expect((await browser.read(`${base}${ACCESS}`)).status, 'served as before (D8)').toBe(200);
    expect(signIn.asked, 'and nobody was asked (D8)').toHaveLength(0);
  });
});

describe('a local dashboard, with a web app address set', () => {
  beforeAll(() => serve('https://app.example.test', 'http://127.0.0.1:3000'));
  afterAll(close);

  it('never asks the sign-in server', async () => {
    const browser = new Browser();
    await browser.open(`${base}/overview`);
    await browser.read(`${base}${ACCESS}`);
    expect(signIn.signInPages, 'positive control: this browser did sign in').toBe(1);
    expect(signIn.asked, 'nobody was asked (D8)').toHaveLength(0);
  });
});
