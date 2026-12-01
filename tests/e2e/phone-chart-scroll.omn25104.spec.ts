// OMN-25104 AC12 as amended by spec revision 10. Failure modes, listed before the code:
//   C1  a day of a day chart is under 24 px wide at 400 px;
//   C2  the plot scrolls but its day labels stay put;
//   C3  the chart opens on the oldest day;
//   C4  a refresh or a hover moves the scroll position;
//   C5  a day focused by keyboard, or scrolled to, stays out of view;
//   C6  the page itself scrolls sideways;
//   C7  a chart whose days already have 24 px changes: a scroller, a scrollbar's space, or other days;
//   C8  no chart is read, so a pass is blind.
//   C9  a label stands away from the point or bar of its day.
import { expect, test, type Page } from 'playwright/test';
import { writeFileSync } from 'node:fs';
import { chooseChartTab } from './chart-tabs';
import { serveCharts } from './omn21166-chart-fixtures';
import { serveEvidence } from './omn21166-evidence-fixtures';
import { withAllTime } from './omn21166-redesign-fixtures';

test.use({ reducedMotion: 'reduce' });
const GROUPS = 'main :is(.ins-hits, .ins-bars.gdb-plot:not(.gdb-plot--list), .daily-metering-bars)';
const PAGES = [['overview', '/overview'], ['runs', '/runs'], ['usage', '/usage'], ['evidence', '/delegation-evidence']] as const;

type Chart = { name: string; days: number; width: number; box: boolean; max: number; left: number; endDx: number | null; labels: boolean };
const charts = (page: Page): Promise<Chart[]> => page.evaluate(selector => [...document.querySelectorAll<HTMLElement>(selector)]
  .filter(g => g.getClientRects().length > 0 && g.children.length > 0).map(g => {
    const kids = [...g.children].map(k => k.getBoundingClientRect());
    const box = g.closest<HTMLElement>('.ds-chart-scroll');
    const scrolls = !!box && getComputedStyle(box).display !== 'contents' && box.scrollWidth > box.clientWidth + 1;
    const scope = box ?? g.closest('figure') ?? g.parentElement!;
    const axis = [...scope.querySelectorAll<HTMLElement>('.ds-day-axis-label')].filter(l => l.style.visibility !== 'hidden');
    const last = kids.at(-1)!;
    const frame = box?.getBoundingClientRect();
    return { name: g.getAttribute('aria-label') ?? g.parentElement?.querySelector('svg')?.getAttribute('aria-label') ?? g.className,
      days: kids.length, width: Math.round(Math.min(...kids.map(k => k.width)) * 10) / 10, box: scrolls,
      max: scrolls ? box!.scrollWidth - box!.clientWidth : 0, left: scrolls ? box!.scrollLeft : 0,
      endDx: frame && scrolls ? Math.round(frame.right - last.right) : null, labels: axis.length > 0 && !!box?.contains(axis[0]!) };
  }), GROUPS);

async function show(page: Page, name: string, url: string, width: number) {
  await page.setViewportSize({ width, height: 900 });
  if (name === 'evidence') await serveEvidence(page); else await serveCharts(page, withAllTime);
  await page.goto(url);
  await expect(page.locator('main[aria-busy="true"]')).toHaveCount(0);
  await expect(page.locator('main h1')).toBeVisible();
  await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0);
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
}

for (const [name, url] of PAGES) {
  test(`AC12 C1 C2 C3 C6 day charts on ${name} at 400px`, async ({ page }, info) => {
    await show(page, name, url, 400);
    const list = await charts(page);
    writeFileSync(info.outputPath('charts.json'), JSON.stringify({ name, list }, null, 1));
    if (name === 'overview') expect(list.length, 'C8').toBeGreaterThanOrEqual(2);
    for (const chart of list) {
      expect(chart.width, `C1 ${chart.name}`).toBeGreaterThanOrEqual(24);
      if (chart.box) {
        expect(chart.labels, `C2 ${chart.name}`).toBe(true);
        expect(chart.max - chart.left, `C3 ${chart.name}`).toBeLessThanOrEqual(1);
        expect(chart.endDx!, `C3 ${chart.name} last day in view`).toBeGreaterThanOrEqual(-1);
      }
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 'C6').toBeLessThanOrEqual(0);
  });
}

test('AC12 C1 C2 C3 the Pass rate chart of Runs at 400px shows one row of day labels, the one that scrolls', async ({ page }) => {
  await show(page, 'runs', '/runs', 400);
  await chooseChartTab(page, 'Pass rate per day');
  const figure = page.getByRole('figure', { name: 'Pass rate per day', exact: true });
  await expect(figure.locator('.ins-hits')).toBeVisible();
  const read = await figure.evaluate(el => {
    const days = [...el.querySelectorAll('.ins-hit')].map(d => d.getBoundingClientRect().width);
    const box = el.querySelector<HTMLElement>('.ds-day-scroll');
    const rows = [...el.querySelectorAll<HTMLElement>('.ds-day-axis')].filter(a => a.getClientRects().length > 0);
    return { days: days.length, least: Math.min(...days), box: !!box, atEnd: !!box && box.scrollWidth - box.clientWidth - box.scrollLeft <= 1,
      moves: !!box && box.scrollWidth > box.clientWidth, rows: rows.length, inside: !!rows[0] && !!box?.contains(rows[0]) };
  });
  expect(read.days, 'C8').toBeGreaterThanOrEqual(14);
  expect(read.least).toBeGreaterThanOrEqual(24);
  expect(read).toMatchObject({ box: true, moves: true, atEnd: true, rows: 1, inside: true });
});

test('AC12 C2 C4 C5 an Overview chart scrolls with its labels, keeps its place and follows focus', async ({ page }) => {
  await show(page, 'overview', '/overview', 400);
  for (const selector of ['.ins-hits', '.ins-bars.gdb-plot:not(.gdb-plot--list)']) {
    const group = page.locator(`main .ds-chart-scroll ${selector}`).first();
    const box = page.locator('main .ds-chart-scroll', { has: page.locator(selector) }).first();
    await expect(box, 'C8 the chart has a scroller').toBeVisible();
    const gap = () => box.evaluate((el, sel) => el.querySelector(sel)!.firstElementChild!.getBoundingClientRect().left
      - el.querySelector('.ds-day-axis-label')!.getBoundingClientRect().left, selector);
    const before = await gap();
    await box.evaluate(el => { el.scrollLeft = 90; });
    expect(Math.abs(await gap() - before), 'C2').toBeLessThanOrEqual(1);
    const visible = await group.evaluate(g => { const f = g.closest('.ds-chart-scroll')!.getBoundingClientRect();
      return [...g.children].findIndex(k => k.getBoundingClientRect().left > f.left + 40); });
    await group.locator('> *').nth(visible).hover();
    expect(await box.evaluate(el => el.scrollLeft), 'C4 hover').toBe(90);
    await page.getByRole('button', { name: /refresh/i }).first().click();
    await page.waitForTimeout(600);
    expect(await box.evaluate(el => el.scrollLeft), 'C4 refresh').toBe(90);
    const count = await group.locator('> *').count();
    for (const at of [0, count - 1, Math.floor(count / 2)]) {
      await group.locator('> *').nth(at).focus();
      const seen = await group.locator('> *').nth(at).evaluate(el => { const r = el.getBoundingClientRect(); const f = el.closest('.ds-chart-scroll')!.getBoundingClientRect();
        return r.left >= f.left - 1 && r.right <= f.right + 1; });
      expect(seen, `C5 day ${at}`).toBe(true);
    }
  }
});

for (const width of [400, 1440]) test(`AC12 C9 every day label stands under its day at ${width}px`, async ({ page }) => {
  await show(page, 'overview', '/overview', width);
  const off = await page.evaluate(() => {
    const day = (text: string) => text.match(/^[A-Z][a-z]{2} \d+/)?.[0];
    return ['.ins-hits', '.ins-bars.gdb-plot:not(.gdb-plot--list)'].map(selector => {
      const group = document.querySelector<HTMLElement>(`main ${selector}`)!;
      const kids = [...group.children]; const g = group.getBoundingClientRect();
      const axis = [...(group.closest('.ds-day-scroll') ?? group.closest('figure')!).querySelectorAll<HTMLElement>('.ds-day-axis')].find(a => a.getClientRects().length > 0)!;
      const edge = axis.getBoundingClientRect();
      const read = [...axis.querySelectorAll<HTMLElement>('.ds-day-axis-label')].filter(l => l.style.visibility !== 'hidden').map(label => {
        const index = kids.findIndex(k => day(k.getAttribute('aria-label') ?? '') === label.textContent);
        const r = label.getBoundingClientRect(); const k = kids[index]!.getBoundingClientRect();
        // A line's points run edge to edge; a bar stands in the middle of its column. A label at either edge is pulled inside.
        const want = selector === '.ins-hits' ? g.left + (index / (kids.length - 1)) * g.width : k.left + k.width / 2;
        const clamped = Math.min(Math.max(want, edge.left + r.width / 2), edge.right - r.width / 2);
        return Math.abs(r.left + r.width / 2 - clamped);
      });
      return { labels: read.length, most: Math.round(Math.max(...read) * 10) / 10 };
    });
  });
  for (const chart of off) { expect(chart.labels, 'C8').toBeGreaterThanOrEqual(3); expect(chart.most).toBeLessThanOrEqual(1); }
});

for (const [name, url] of PAGES) {
  test(`AC12 C7 day charts on ${name} at 1440px do not scroll`, async ({ page }, info) => {
    await show(page, name, url, 1440);
    const list = await charts(page);
    writeFileSync(info.outputPath('charts.json'), JSON.stringify({ name, list }, null, 1));
    if (name === 'overview') expect(list.length, 'C8').toBeGreaterThanOrEqual(2);
    for (const chart of list.filter(c => c.width >= 24)) expect(chart.box, chart.name).toBe(false);
  });
}

// The grown click areas of the AC12 change: what they add to a row, and whether a ring is cut by a clipping box.
const growth = (page: Page) => page.evaluate(() => {
  const rows = [...document.querySelectorAll<HTMLElement>('main tbody tr')].filter(r => r.getClientRects().length > 0);
  const now = rows.map(r => r.getBoundingClientRect().height);
  const style = document.createElement('style');
  style.textContent = 'main tbody :is(a, button):not(#x):not(#y):not(#z) { padding-block: 0 !important; margin-block: 0 !important; min-height: 0 !important; }';
  document.head.append(style);
  const bare = rows.map(r => r.getBoundingClientRect().height);
  style.remove();
  return { rows: rows.length, most: Math.max(0, ...now.map((h, i) => h - bare[i]!)) };
});
const cutRings = (page: Page) => page.evaluate(() => {
  const cut: string[] = [];
  for (const el of document.querySelectorAll<HTMLElement>('main button, main a[href], main summary')) {
    if (el.getClientRects().length === 0 || el.getBoundingClientRect().width <= 2) continue;
    el.focus({ preventScroll: false });
    if (!el.matches(':focus-visible')) continue;
    const c = getComputedStyle(el);
    if (c.outlineStyle === 'none') continue;
    const reach = Math.max(0, parseFloat(c.outlineWidth) + parseFloat(c.outlineOffset));
    const r = el.getBoundingClientRect();
    for (let up = el.parentElement; up && up.tagName !== 'MAIN'; up = up.parentElement) {
      const u = getComputedStyle(up); const b = up.getBoundingClientRect();
      if (b.width <= 1 || b.height <= 1) break;
      const [x, y] = [u.overflowX !== 'visible', u.overflowY !== 'visible'];
      const over = Math.max(x ? b.left - (r.left - reach) : 0, x ? r.right + reach - b.right : 0, y ? b.top - (r.top - reach) : 0, y ? r.bottom + reach - b.bottom : 0);
      if (over > 0.6) { cut.push(`${el.className || el.tagName} in ${up.className || up.tagName} by ${Math.round(over * 10) / 10}`); break; }
    }
  }
  return [...new Set(cut)];
});
for (const width of [1440, 400]) for (const [name, url] of PAGES) {
  test(`AC12 T3 rows and focus rings on ${name} at ${width}px`, async ({ page }, info) => {
    await show(page, name, url, width);
    const found = await growth(page);
    await page.keyboard.press('Tab');
    const cut = await cutRings(page);
    writeFileSync(info.outputPath('rings.json'), JSON.stringify({ name, width, found, cut }, null, 1));
    expect(found.most, 'rows grow 2 px at most').toBeLessThanOrEqual(2);
    // Cut on dev a2ed4d06 already, by the panels' own clipping; nothing may join this list or be cut further.
    const DEV = ['ds-chart-view in local-dashboard-panel by 1', 'BUTTON in panel by 4', 'local-card-link in local-dashboard-panel by 3',
      'ins-bar gdb-day in local-dashboard-panel by 5', 'ins-toggle in local-dashboard-panel by 5'];
    expect(cut.filter(ring => !DEV.includes(ring))).toEqual([]);
    // Control: a ring that does get cut is seen.
    await page.evaluate(() => { const d = document.createElement('div'); d.className = 'planted-box'; d.style.cssText = 'overflow:hidden;width:60px;height:30px';
      d.innerHTML = '<button class="planted" style="all:unset;display:block;width:60px;height:30px;outline:2px solid red;outline-offset:2px">x</button>'; document.querySelector('main')!.append(d); });
    expect((await cutRings(page)).join()).toContain('planted in planted-box');
  });
}
