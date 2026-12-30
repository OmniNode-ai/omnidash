// OMN-28734 AC2, AC8: light is what a person sees unless they chose dark, from the first painted frame, and on the hosted
// dev dashboard the choice is also left in a cookie for the account pages under the same menu.
//
// The production build is served, by this file, at the hosted addresses: its stylesheet blocks the first paint, as on a
// deployed dashboard, while the dev server adds the styles by script. Nothing here contacts a deployed environment.
//
// Failure modes, listed before the code:
//   T1  no choice, or light chosen: the page is dark until the app starts (index.html set dark, always);
//   T2  dark chosen: the page is light until the app starts;
//   T3  a saved value that is neither word, or a browser that refuses storage, gives a dark page or stops the page;
//   T4  a choice made before the cookie existed is never put in it, so the account pages stay light;
//   T5  the switch changes the page and not the cookie, or the cookie and not the next load;
//   T6  the cookie is written on production, on staging or on a local dashboard;
//   T7  the cookie holds anything but one of the two words, or is not sent to the sibling address, or goes over http;
//   T8  a tab left open on the old theme writes the old theme back over a newer choice.
//   T9  the browser throws on the write of the cookie, as in a sandboxed frame, and the dashboard stays blank.
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type BrowserContext, type Page } from 'playwright/test';
import { build } from 'vite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, 'node_modules/.cache/omn28734-theme');
const DEV = 'https://dev.dash.omninode.ai';
const LIGHT = 'rgb(255, 255, 255)';
const DARK = 'rgb(10, 10, 10)';
const CHOICE = 'omnidash.theme.v1';
const COOKIE = 'omnidash-dev-theme';
const TYPES: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png',
};

test.describe.configure({ mode: 'default', timeout: 120_000 });
test.beforeAll(async () => {
  test.setTimeout(600_000);
  await build({ root: ROOT, mode: 'production', logLevel: 'silent', build: { outDir: OUT, emptyOutDir: true } });
});

/** The build at `origin`, answered here. `holdMs` keeps the app's script back, as a slow connection does. */
async function serve(context: BrowserContext, origin: string, holdMs = 0) {
  await context.route(`${origin}/**`, async route => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/api/settings/dashboard') return route.fulfill({ json: { hosted: true, account_site: null } });
    if (/^\/(api|projections?)(\/|$)/.test(pathname)) return route.fulfill({ status: 404, json: { detail: 'not found' } });
    const file = path.join(OUT, pathname);
    const served = pathname !== '/' && existsSync(file) && statSync(file).isFile() ? file : path.join(OUT, 'index.html');
    if (holdMs > 0 && served.endsWith('.js')) await new Promise(done => setTimeout(done, holdMs));
    return route.fulfill({ body: readFileSync(served), contentType: TYPES[path.extname(served)] ?? 'application/octet-stream' });
  });
}

/** Record the page colour of every frame, from the first one that has the stylesheet, and the colour the app settles on. */
async function framesOf(page: Page, address: string): Promise<string[]> {
  await page.addInitScript(() => {
    const seen: string[] = [];
    Object.assign(window, { pageColours: seen });
    const look = () => {
      const colour = document.body && document.styleSheets.length > 0 ? getComputedStyle(document.body).backgroundColor : '';
      if (colour !== '' && colour !== 'rgba(0, 0, 0, 0)' && seen.at(-1) !== colour) seen.push(colour);
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  await page.goto(address);
  await expect(page.getByRole('button', { name: 'Toggle theme' })).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(300);
  return page.evaluate(() => (window as unknown as { pageColours: string[] }).pageColours);
}

const choose = (context: BrowserContext, value: string) =>
  context.addInitScript(([key, chosen]) => { if (localStorage.getItem(key!) === null) localStorage.setItem(key!, chosen!); }, [CHOICE, value]);
const shared = async (context: BrowserContext) => (await context.cookies()).filter(cookie => cookie.name === COOKIE);

for (const [name, value, colour] of [
  ['no choice', null, LIGHT],
  ['light chosen', 'light', LIGHT],
  ['dark chosen', 'dark', DARK],
  ['an unknown saved value', 'midnight', LIGHT],
] as const) {
  test(`AC8 T1 T2 T3 ${name}: every frame from the first paint is the chosen theme`, async ({ page, context }) => {
    await serve(context, DEV, 400);
    if (value !== null) await choose(context, value);
    expect(await framesOf(page, `${DEV}/overview`)).toEqual([colour]);
  });
}

test('AC8 T3 a browser that refuses to read the saved choice shows the light page', async ({ page, context }) => {
  await serve(context, DEV, 400);
  await context.addInitScript(key => {
    const read = Storage.prototype.getItem;
    Storage.prototype.getItem = function (name: string) {
      if (name === key) throw new DOMException('refused', 'SecurityError');
      return read.call(this, name);
    };
  }, CHOICE);
  expect(await framesOf(page, `${DEV}/overview`)).toEqual([LIGHT]);
});

test('T4 T7 a choice made earlier is in the cookie after one load, for the sibling addresses, as one word', async ({ page, context }) => {
  await serve(context, DEV);
  await choose(context, 'dark');
  await framesOf(page, `${DEV}/overview`);
  const cookies = await shared(context);
  expect(cookies).toHaveLength(1);
  expect(cookies[0]).toMatchObject({ value: 'dark', domain: '.omninode.ai', path: '/', secure: true, sameSite: 'Lax' });
  expect(cookies[0]!.expires, 'kept after the browser closes').toBeGreaterThan(Date.now() / 1000 + 86_400);
});

test('T5 T8 the switch changes the page, the cookie and the next load, and an old tab does not undo it', async ({ page, context }) => {
  await serve(context, DEV);
  const old = await context.newPage();
  await framesOf(old, `${DEV}/overview`);
  await framesOf(page, `${DEV}/overview`);
  expect((await shared(context)).map(cookie => cookie.value)).toEqual(['light']);
  await page.getByRole('button', { name: 'Toggle theme' }).click();
  await expect(page.locator('body')).toHaveCSS('background-color', DARK);
  expect((await shared(context)).map(cookie => cookie.value)).toEqual(['dark']);
  // The other tab is used, not switched: it moves to another page of the dashboard, and the newer choice stays.
  await old.bringToFront();
  await old.getByRole('link', { name: 'Runs', exact: true }).click();
  await expect(old).toHaveURL(`${DEV}/runs`);
  expect((await shared(context)).map(cookie => cookie.value)).toEqual(['dark']);
  expect(await framesOf(old, `${DEV}/runs`), 'its next load shows the newer choice').toEqual([DARK]);
});

test('T9 a browser that throws on the write of the cookie still draws the page, and the switch still changes it', async ({ page, context }) => {
  await serve(context, DEV);
  await context.addInitScript(() => {
    Object.assign(window, { cookieWrites: 0 });
    Object.defineProperty(Document.prototype, 'cookie', {
      configurable: true,
      get: () => '',
      set: () => {
        (window as unknown as { cookieWrites: number }).cookieWrites += 1;
        throw new DOMException('refused', 'SecurityError');
      },
    });
  });
  expect(await framesOf(page, `${DEV}/overview`)).toEqual([LIGHT]);
  await page.getByRole('button', { name: 'Toggle theme' }).click();
  await expect(page.locator('body')).toHaveCSS('background-color', DARK);
  expect(await page.evaluate(() => (window as unknown as { cookieWrites: number }).cookieWrites), 'the write was tried and refused').toBeGreaterThan(1);
  expect(await shared(context)).toEqual([]);
  expect(await framesOf(page, `${DEV}/overview`), 'its next load shows the choice').toEqual([DARK]);
});

for (const origin of ['https://dash.omninode.ai', 'https://staging.dash.omninode.ai', 'http://localhost:5199']) {
  test(`T6 ${new URL(origin).hostname}: the choice stays in this browser's own storage and no cookie is written`, async ({ page, context }) => {
    await serve(context, origin);
    await choose(context, 'dark');
    await framesOf(page, `${origin}/overview`);
    await page.getByRole('button', { name: 'Toggle theme' }).click();
    await expect(page.locator('body')).toHaveCSS('background-color', LIGHT);
    expect(await page.evaluate(key => localStorage.getItem(key), CHOICE)).toBe('light');
    expect(await context.cookies()).toEqual([]);
    expect(await page.evaluate(() => document.cookie)).toBe('');
  });
}
