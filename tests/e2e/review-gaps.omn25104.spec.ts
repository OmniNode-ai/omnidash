// OMN-25104, the third review look (a685f2852e7fe9966f828be98868705aa69d9f2a): inputs that let an older test pass while its
// criterion is broken.
//   G1  a figure follows the time window, hidden because every row is dated inside every window (AC10 C3);
//   G2  the cards of a row are uneven, or cut their text, between 800 and 1440px or under a two-line caption (AC11);
//   G3  a chart of Overview's tabs or Runs keeps a focused day out of view, or moves the page (AC12);
//   G4  a chart that scrolls drops days (AC12).
import { expect, test, type Page } from 'playwright/test';
import { chooseChartTab } from './chart-tabs';
import { chartRows, prefix, serveCharts } from './omn21166-chart-fixtures';
import { withAllTime, withRev7 } from './omn21166-redesign-fixtures';

test.use({ reducedMotion: 'reduce' });
const settled = async (page: Page) => {
  await expect(page.locator('main[aria-busy="true"]')).toHaveCount(0);
  await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0);
};

test('AC10 G1 figures count rows of every age in every time window', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // The fixtures' clock stands at 2026-10-30: one row today, one inside seven days, one far outside.
  const ages = ['2026-10-30T11:00:00Z', '2026-10-26T11:00:00Z', '2026-06-01T11:00:00Z'];
  await serveCharts(page, { ...chartRows,
    [`${prefix}done-items.v1`]: ages.map((at, i) => ({ ticket: `OMN-${i}`, done_at: at, done_row_id: `OMN-${i}`, projected_at: at })),
    [`${prefix}floor-integration-rows.v1`]: ages.map((at, i) => ({ key: `k${i}`, state: 'running', as_of: at, projected_at: at })) });
  await page.goto('/overview');
  await settled(page);
  for (const [key, value] of [['w', 'last-7'], ['t', 'today'], ['a', 'all']] as const) {
    await page.locator('body').press(key);
    await expect(page.locator('.local-window-trigger')).toHaveAttribute('data-window', value);
    await expect(page.locator('[data-component="overview-done"]').getByRole('button')).toHaveText(/^Done:\s*3$/);
    await expect(page.locator('[data-component="overview-running"]').getByRole('button')).toHaveText(/^Running:\s*3$/);
  }
});

for (const name of ['overview', 'runs', 'usage']) {
  test(`AC11 G2 the cards of a row on ${name} are equal and uncut from 800 to 1440px, with a two-line caption too`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await serveCharts(page, withRev7);
    await page.goto(`/${name}`);
    await settled(page);
    const cards = page.locator('.local-overview-summary').first().locator('> *');
    await expect.poll(() => cards.count()).toBeGreaterThanOrEqual(name === 'overview' ? 5 : 3);
    const read = () => cards.evaluateAll(list => list.map(el => {
      const r = el.getBoundingClientRect();
      const range = document.createRange();
      let low = 0;
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      while (walk.nextNode()) {
        const host = walk.currentNode.parentElement!;
        if (!walk.currentNode.textContent!.trim() || host.closest('.local-visually-hidden, .sr-only, svg') || !host.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
        range.selectNodeContents(walk.currentNode);
        const b = range.getBoundingClientRect();
        // What is drawn: a caption is cut to two lines inside its own box, and a note for screen readers is a 1px box.
        let bottom = b.bottom;
        let seen = b.width > 1 && b.height > 0;
        for (let up: HTMLElement | null = host; up && up !== el; up = up.parentElement) {
          if (getComputedStyle(up).overflowY === 'visible') continue;
          const box = up.getBoundingClientRect();
          bottom = Math.min(bottom, box.bottom);
          if (box.width <= 1 || box.height <= 1) seen = false;
        }
        if (seen) low = Math.max(low, bottom);
      }
      return { top: Math.round(r.top), height: Math.round(r.height * 10) / 10, cut: Math.round(Math.max(0, low - r.bottom) * 10) / 10 };
    }));
    const hold = async (what: string, caption?: string) => {
      if (caption) expect(await cards.first().locator('.local-dashboard-caption').first().textContent(), `${what}: the long caption is still there`).toBe(caption);
      const list = await read();
      for (const top of new Set(list.map(c => c.top))) {
        expect(new Set(list.filter(c => c.top === top).map(c => c.height)).size, `${what}: row at ${top} ${JSON.stringify(list)}`).toBe(1);
      }
      for (const card of list) expect(card.cut, `${what} ${JSON.stringify(list)}`).toBeLessThanOrEqual(0.5);
    };
    for (let width = 1440; width >= 800; width -= 40) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      await hold(`${width}px`);
    }
    const long = 'A caption long enough to need several lines in a card of any width used here. '.repeat(3);
    await cards.first().locator('.local-dashboard-caption').first().evaluate((el, t) => { el.textContent = t; }, long);
    for (const width of [1440, 1200, 1101, 1100, 800]) {
      await page.setViewportSize({ width, height: 900 });
      await hold(`long caption at ${width}px`, long);
    }
  });
}

for (const [url, title] of [['/runs', 'Pass rate per day'], ['/overview', 'Runs per day'], ['/overview', 'Tokens per day']] as const) {
  test(`AC12 G3 G4 ${title} on ${url} keeps its days and shows a focused one at 400px`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await serveCharts(page, withAllTime);
    await page.goto(url);
    await settled(page);
    await chooseChartTab(page, title);
    const group = page.locator('main :is(.ds-day-scroll, .ds-day-fits) :is(.ins-hits, .ins-bars)').locator('visible=true').first();
    await expect(group).toBeVisible();
    const names = () => group.evaluate(el => [...el.children].map(k => k.getAttribute('aria-label') ?? k.textContent));
    const wide = await names();
    await page.setViewportSize({ width: 400, height: 900 });
    const box = group.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " ds-day-scroll ")][1]');
    await expect(box).toBeVisible();
    expect(await names()).toEqual(wide);
    expect(wide.length, 'control: days were read').toBeGreaterThan(10);
    const out = await box.evaluate(async el => {
      const days = [...el.querySelectorAll<HTMLElement>('.ins-hit, .ins-bars > *')].map(d => (d.matches('button, a, [tabindex]') ? d : d.querySelector<HTMLElement>('button, a, [tabindex]')))
        .filter((d): d is HTMLElement => !!d);
      const lost: string[] = [];
      // The oldest first: the chart opens at the newest, so the oldest is out of view.
      for (const day of [days[0]!, days.at(-1)!, days[Math.floor(days.length / 2)]!, days[0]!]) {
        day.focus({ preventScroll: true });
        await new Promise(done => requestAnimationFrame(done));
        const d = day.getBoundingClientRect(); const f = el.getBoundingClientRect();
        if (document.activeElement !== day || d.left < f.left - 1 || d.right > f.right + 1) lost.push(`${day.getAttribute('aria-label')} ${d.left}-${d.right} in ${f.left}-${f.right}`);
      }
      return { days: days.length, lost };
    });
    expect(out.days, 'control: focusable days').toBeGreaterThan(10);
    expect(out.lost).toEqual([]);
  });
}
