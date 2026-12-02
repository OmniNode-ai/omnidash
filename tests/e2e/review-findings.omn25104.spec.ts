// OMN-25104, the independent review of 1fd2c8a0bbebd6824928815c7035dbc9a62ac4dc. Failure modes it named, one test each:
//   F1  the divider never appears when the run facts are drawn after the work figures (AC15);
//   F3  a failure category of three lines shows a slice of its third line in the grown padding (AC12);
//   F4  a scrolling chart widens its parent and flips between scrolling and not (AC12);
//   F5  focusing a day scrolls the page up or down (AC12).
import { expect, test } from 'playwright/test';
import { serveCharts } from './omn21166-chart-fixtures';
import { serveEvidence } from './omn21166-evidence-fixtures';
import { withAllTime } from './omn21166-redesign-fixtures';

test.use({ reducedMotion: 'reduce' });
const settled = async (page: import('playwright/test').Page) => {
  await expect(page.locator('main[aria-busy="true"]')).toHaveCount(0);
  await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0);
};

for (const late of ['every read', 'the status and metering reads']) {
  test(`AC15 F1 the divider is drawn when ${late} arrive late`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await serveCharts(page, withAllTime);
    await page.route('**/projection/**', async route => {
      if (late === 'every read' || !/done-items|floor-integration/.test(decodeURIComponent(route.request().url()))) await new Promise(done => setTimeout(done, 1500));
      return route.fallback();
    });
    await page.goto('/overview');
    await settled(page);
    await expect(page.locator('.local-status-chip[data-tone="completion"]')).toBeVisible();
    await expect(page.locator('[data-part="divider"]')).toHaveCount(1);
  });
}

test('AC15 F1 the divider returns after the window is made narrow and wide again', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await serveCharts(page, withAllTime);
  await page.goto('/overview');
  await settled(page);
  await expect(page.locator('[data-part="divider"]')).toHaveCount(1);
  await page.setViewportSize({ width: 400, height: 900 });
  await expect(page.locator('[data-part="divider"]')).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.locator('[data-part="divider"]')).toHaveCount(1);
});

test('AC12 F3 a clamped failure category shows no slice of a third line', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await serveEvidence(page);
  await page.goto('/delegation-evidence');
  await settled(page);
  const link = page.locator('.ev-triage-rows a').first();
  await expect(link).toBeVisible();
  const read = await link.evaluate(el => {
    el.textContent = 'long failure category name '.repeat(30);
    const box = el.getBoundingClientRect();
    const range = document.createRange(); range.selectNodeContents(el);
    const tops = [...new Set([...range.getClientRects()].map(r => Math.round(r.top * 10) / 10))].sort((a, b) => a - b);
    const line = parseFloat(getComputedStyle(el).lineHeight);
    const style = getComputedStyle(el);
    // The first line starts at the content edge, so lines one and two end two line heights below it.
    const end = box.top + parseFloat(style.paddingTop) + 2 * line;
    // overflow: hidden shows text up to the padding edge; a border hides it.
    const edge = box.bottom - parseFloat(style.borderBottomWidth);
    return { lines: tops.length, height: box.height, below: Math.round((edge - end - parseFloat(style.borderTopWidth)) * 10) / 10 };
  });
  // Anything of the box below the second line is where a third line shows.
  expect(read.lines, 'control: the text is longer than two lines').toBeGreaterThan(2);
  expect(read.below, JSON.stringify(read)).toBeLessThanOrEqual(0.6);
});

for (const [name, url] of [['overview', '/overview'], ['runs', '/runs'], ['usage', '/usage']] as const) {
  test(`AC12 F4 charts on ${name} do not flip or widen the page at any width from 320 to 1000px`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1000, height: 900 });
    await serveCharts(page, withAllTime);
    await page.goto(url);
    await settled(page);
    let seen = 0;
    for (let width = 1000; width >= 320; width -= 20) {
      await page.setViewportSize({ width, height: 900 });
      const read = await page.evaluate(async () => {
        const frame = () => new Promise(done => requestAnimationFrame(done));
        for (let i = 0; i < 4; i += 1) await frame();
        const boxes = [...document.querySelectorAll('main .ds-day-scroll, main .ds-day-fits')];
        let flips = 0;
        const watch = new MutationObserver(list => { flips += list.length; });
        for (const box of boxes) watch.observe(box, { attributes: true, attributeFilter: ['class', 'style'] });
        for (let i = 0; i < 10; i += 1) await frame();
        watch.disconnect();
        return { flips, boxes: boxes.length, over: document.documentElement.scrollWidth - innerWidth,
          out: [...document.querySelectorAll<HTMLElement>('main .ds-day-scroll')].filter(b => b.getBoundingClientRect().right > innerWidth + 0.5).length };
      });
      seen += read.boxes;
      expect(read, `at ${width}px`).toMatchObject({ flips: 0, out: 0 });
      expect(read.over, `page at ${width}px`).toBeLessThanOrEqual(0);
    }
    if (name === 'overview') expect(seen, 'charts were read').toBeGreaterThan(30);
  });
}

test('AC12 F5 focusing a day of a half-visible chart does not scroll the page', async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 900 });
  await serveCharts(page, withAllTime);
  await page.goto('/overview');
  await settled(page);
  const box = page.locator('main .ds-day-scroll').first();
  await expect(box).toBeVisible();
  const moved = await box.evaluate(async el => {
    const scroller = (() => { for (let up = el.parentElement; up; up = up.parentElement) { const c = getComputedStyle(up).overflowY; if ((c === 'auto' || c === 'scroll') && up.scrollHeight > up.clientHeight) return up; } return document.scrollingElement!; })();
    el.scrollIntoView({ block: 'center' });
    // Half of the chart below the fold.
    scroller.scrollTop -= innerHeight / 2 + 20;
    await new Promise(done => requestAnimationFrame(done));
    const before = scroller.scrollTop;
    const day = el.querySelectorAll<HTMLElement>('.ins-hit')[20]!;
    day.focus({ preventScroll: true });
    await new Promise(done => requestAnimationFrame(done));
    const d = day.getBoundingClientRect(); const f = el.getBoundingClientRect();
    return { by: scroller.scrollTop - before, cutBelow: f.bottom > innerHeight, inside: d.left >= f.left - 1 && d.right <= f.right + 1 };
  });
  expect(moved.cutBelow, 'control: the chart is half below the fold').toBe(true);
  expect(moved).toMatchObject({ by: 0, inside: true });
});

for (const id of ['overview-done', 'overview-running']) {
  // F7: a focused chip's explanation is in its name, so a description with the same words would be read out twice (AC15).
  test(`AC15 F7 ${id} explains itself once while focused`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await serveCharts(page, withAllTime);
    await page.goto('/overview');
    await settled(page);
    const button = page.locator(`[data-component="${id}"]`).getByRole('button');
    await button.focus();
    const tip = page.locator(`[data-component="${id}"]`).getByRole('tooltip');
    await expect(tip).toBeVisible();
    const said = (await tip.innerText()).trim();
    expect(said.length, 'control: the tooltip says something').toBeGreaterThan(20);
    expect(await button.getAttribute('aria-label')).toContain(said);
    await expect(button).toHaveAccessibleDescription('');
  });
}
