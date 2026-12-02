// OMN-25104 AC12 (spec revision 9). Failure modes, listed before the code:
//   T1  a button, link or summary answers to less than 24 by 24 px of pointer area;
//   T2  a grown area covers its neighbour, so a click lands on the wrong control;
//   T3  table rows grow by more than 2 px;
//   T4  the reader misses a control, or cannot see a small one, so a pass is blind.
// The area is read by hit-testing a 24 px (23.8 px) square centred on the control, so what counts is what a pointer reaches.
import { expect, test, type Page } from 'playwright/test';
import { writeFileSync } from 'node:fs';
import { prefix, serveCharts } from './omn21166-chart-fixtures';
import { serveEvidence } from './omn21166-evidence-fixtures';
import { withRev7, withTrace } from './omn21166-redesign-fixtures';

test.use({ reducedMotion: 'reduce' });

type Small = { name: string; w: number; h: number; miss: string[] };
async function census(page: Page): Promise<{ read: number; small: Small[] }> {
  return page.evaluate(() => {
    const own = (el: Element, hit: Element | null) => !!hit && (hit === el || el.contains(hit) || hit.closest('button, a[href], summary') === el);
    const clippedAway = (el: Element) => {
      for (let up = el.parentElement; up; up = up.parentElement) {
        const c = getComputedStyle(up); const r = up.getBoundingClientRect();
        if (c.overflow !== 'visible' && (r.width <= 1 || r.height <= 1) && c.display !== 'contents') return true;
        if (c.clipPath === 'inset(50%)' || c.clip === 'rect(0px, 0px, 0px, 0px)') return true;
      }
      return false;
    };
    const list = [...document.querySelectorAll<HTMLElement>('main button, main a[href], main summary')].filter(el => {
      const r = el.getBoundingClientRect(); const c = getComputedStyle(el);
      return el.getClientRects().length > 0 && c.visibility !== 'hidden' && !(el as HTMLButtonElement).disabled && r.width > 2 && r.height > 2
        && !el.closest('.local-visually-hidden') && !el.closest('[inert]') && !clippedAway(el);
    });
    const small: Small[] = [];
    for (const el of list) {
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' as ScrollBehavior });
      const rects = [...el.getClientRects()];
      const r = rects.sort((a, b) => b.width * b.height - a.width * a.height)[0]!;
      const [x, y] = [r.left + r.width / 2, r.top + r.height / 2];
      const miss: string[] = [];
      for (const [name, dx, dy] of [['centre', 0, 0], ['up', 0, -11.9], ['down', 0, 11.9], ['left', -11.9, 0], ['right', 11.9, 0]] as const) {
        const [px, py] = [x + dx, y + dy];
        if (px < 0 || px > innerWidth - 1) { miss.push(`${name}:offscreen`); continue; }
        const hit = document.elementFromPoint(px, py);
        if (!own(el, hit)) {
          const other = hit?.closest('button, a[href], summary');
          miss.push(other ? `${name}:covered by ${(other.getAttribute('aria-label') ?? other.textContent ?? '').trim().slice(0, 30)}` : name);
        }
      }
      if (miss.length) small.push({ name: `${el.tagName.toLowerCase()}.${el.className} ${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 40)}`, w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10, miss });
    }
    return { read: list.length, small };
  }) as Promise<{ read: number; small: Small[] }>;
}

const PAGES = [
  ['overview', '/overview', 5], ['runs', '/runs', 10], ['workflow', '/workflow?correlation_id=an-1', 3],
  ['usage', '/usage', 5], ['settings', '/settings', 2], ['evidence', '/delegation-evidence', 5],
] as const;

async function show(page: Page, name: string, url: string, width: number) {
  await page.setViewportSize({ width, height: 900 });
  if (name === 'evidence') await serveEvidence(page);
  else if (name === 'workflow') {
    // A recorded answer and prompt, so the Rendered and Raw switch and a code block's Copy are on the page.
    const ANSWERS = `${prefix}delegation.correlation-trace.v1`;
    await serveCharts(page, { ...withTrace, [ANSWERS]: [] });
    await page.route('**/projection/**', route => {
      if (decodeURIComponent(new URL(route.request().url()).pathname.split('/').at(-1)!) !== ANSWERS) return route.fallback();
      const rows = [{ correlation_id: 'an-1', response_text: 'An **answer**.\n\n```js\nrun()\n```', prompt_text: 'a prompt', data_source: 'real' }];
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ rows, row_count: 1, data_freshness: 'fresh' }) });
    });
  } else await serveCharts(page, withRev7);
  await page.goto(url);
  await expect(page.locator('main[aria-busy="true"]')).toHaveCount(0);
  await expect(page.locator('main h1')).toBeVisible();
  await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0);
  if (name === 'workflow') await expect(page.getByRole('button', { name: 'Rendered', exact: true }).first()).toBeVisible();
}

for (const width of [1440, 400]) {
  for (const [name, url, least] of PAGES) {
    test(`AC12 T1 T2 every control on ${name} has 24 px of pointer area at ${width}px`, async ({ page }, info) => {
      await show(page, name, url, width);
      const found = await census(page);
      const rows = await page.locator('main tbody tr').evaluateAll(list => list.map(r => Math.round(r.getBoundingClientRect().height * 10) / 10));
      writeFileSync(info.outputPath('census.json'), JSON.stringify({ name, width, ...found, rows }, null, 1));
      expect(found.read, 'T4 control: controls were read').toBeGreaterThanOrEqual(least);
      expect(found.small).toEqual([]);
      // T4: a planted 20 px button must be seen.
      await page.evaluate(() => { const b = document.createElement('button'); b.textContent = 'x'; b.setAttribute('aria-label', 'planted');
        b.style.cssText = 'all:unset;position:relative;display:block;width:20px;height:20px;margin:40px'; document.querySelector('main')!.append(b); });
      expect((await census(page)).small.map(s => s.name).join()).toContain('planted');
    });
  }
}
