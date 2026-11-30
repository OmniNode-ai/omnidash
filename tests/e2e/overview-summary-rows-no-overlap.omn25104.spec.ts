// F1: both rows share a grid row at any width.
// F2: a row is missing, so the test would pass on nothing.
// F3: a panel (a row or a card) has zero height.
// F4: the old rule returns (grid-row: 1 on every summary row).
// F5: a card is measured before its data has loaded, or a summary row covers the panel below the summary.
import { expect, test } from 'playwright/test';
import { writeFileSync } from 'node:fs';
import { serveCharts } from './omn21166-chart-fixtures';

for (const width of [400, 800, 1280, 1890]) {
  test(`OMN-25104 AC6: Overview summary rows do not overlap at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 1000 });
    await serveCharts(page);
    await page.goto('/overview');
    await expect(page.locator('main[aria-busy="true"]')).toHaveCount(0);
    // main[aria-busy] covers only the page code load (src/App.tsx), so the cards' own data is waited for here
    await expect(page.locator('.local-overview-surface > section.local-overview-summary')).toHaveCount(2);
    await expect(page.locator('.local-overview-surface [aria-busy="true"]')).toHaveCount(0);
    await expect(page.locator('.local-overview-surface').getByText(/Loading/)).toHaveCount(0);
    await page.locator('.local-overview-surface').waitFor({ state: 'attached' });

    const data = await page.evaluate((width: number) => {
      const r = (n: number) => Math.round(n * 10) / 10;
      const surface = document.querySelector('.local-overview-surface');
      if (!surface) return { width, sections: [], below: null };
      const sections = Array.from(surface.querySelectorAll(':scope > section.local-overview-summary')).map((sec) => {
        const label = sec.getAttribute('aria-label');
        const box = sec.getBoundingClientRect();
        const style = getComputedStyle(sec);
        const cards = Array.from(sec.children).map((card) => {
          const name = card.querySelector('h2')?.textContent?.trim() ?? null;
          const cBox = card.getBoundingClientRect();
          return { name, top: r(cBox.top), bottom: r(cBox.bottom), left: r(cBox.left), right: r(cBox.right), height: r(cBox.height) };
        });
        return {
          label,
          top: r(box.top), bottom: r(box.bottom), left: r(box.left), right: r(box.right), height: r(box.height),
          gridRowStart: style.gridRowStart, gridRowEnd: style.gridRowEnd, cards
        };
      });
      const belowEl = surface.nextElementSibling?.firstElementChild ?? surface.nextElementSibling;
      let below = null;
      if (belowEl) {
        const bBox = belowEl.getBoundingClientRect();
        below = { tag: belowEl.className, top: r(bBox.top), bottom: r(bBox.bottom), left: r(bBox.left), right: r(bBox.right), height: r(bBox.height) };
      }
      return { width, sections, below };
    }, width);

    writeFileSync(info.outputPath(`overview-rows-${width}.json`), JSON.stringify(data, null, 2));
    await page.screenshot({ path: info.outputPath(`overview-rows-${width}.png`), fullPage: true });

    // F2: exactly two sections were found, labelled "Runtime summary" then "Work summary", and each has at least one card.
    expect(data.sections.length).toBe(2);
    expect(data.sections[0].label).toBe('Runtime summary');
    expect(data.sections[1].label).toBe('Work summary');
    expect(data.sections[0].cards.length).toBeGreaterThan(0);
    expect(data.sections[1].cards.length).toBeGreaterThan(0);

    // F3: each section's height is greater than 0, and every card's height is greater than 0.
    for (const sec of data.sections) {
      expect(sec.height).toBeGreaterThan(0);
      for (const card of sec.cards) expect(card.height).toBeGreaterThan(0);
    }

    // F1: the Runtime summary section's bottom is less than or equal to the Work summary section's top plus 0.5 px; and every pair of cards on both rows, same row included, must not intersect.
    const [runtime, work] = data.sections;
    expect(runtime.bottom).toBeLessThanOrEqual(work.top + 0.5);
    const intersections: Array<{ a: string; b: string }> = [];
    const all = data.sections.flatMap((sec) => sec.cards.map((card, i) => ({ ...card, row: sec.label, index: i })));
    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) {
        const hOverlap = Math.min(all[i].right, all[j].right) - Math.max(all[i].left, all[j].left);
        const vOverlap = Math.min(all[i].bottom, all[j].bottom) - Math.max(all[i].top, all[j].top);
        if (hOverlap > 0.5 && vOverlap > 0.5) intersections.push({ a: `${all[i].row} #${all[i].index} ${all[i].name}`, b: `${all[j].row} #${all[j].index} ${all[j].name}` });
      }
    }
    expect(intersections).toEqual([]);

    // F4: the two sections' computed gridRowStart values differ.
    expect(runtime.gridRowStart).not.toBe(work.gridRowStart);

    // F5: a panel below exists and no summary card covers it.
    expect(data.below).not.toBeNull();
    const below = data.below!;
    expect(below.height).toBeGreaterThan(0);
    const coversBelow: string[] = [];
    for (const sec of data.sections) {
      for (const card of sec.cards) {
        const hOverlap = Math.min(card.right, below.right) - Math.max(card.left, below.left);
        const vOverlap = Math.min(card.bottom, below.bottom) - Math.max(card.top, below.top);
        if (hOverlap > 0.5 && vOverlap > 0.5) coversBelow.push(`${sec.label} ${card.name}`);
      }
    }
    expect(coversBelow).toEqual([]);
  });
}
