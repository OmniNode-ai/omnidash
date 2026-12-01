// OMN-25104 AC11 (spec revision 9). Failure modes, listed before the code:
//   H1  Overview's headline cards are a different height from Runs' and Usage's at 1440 px;
//   H2  equal height is bought by clipping a card's text;
//   H3  at 800 px the cards of one row are uneven, as when a label wraps or one caption takes two lines;
//   H4  no card is read, so a pass is blind.
import { expect, test, type Page } from 'playwright/test';
import { writeFileSync } from 'node:fs';
import { prefix, serveCharts } from './omn21166-chart-fixtures';
import { withAllTime, withRev7 } from './omn21166-redesign-fixtures';

test.use({ reducedMotion: 'reduce' });
// Served, but with no spend, saving or token figure: the cards are drawn and say Not measured.
const METERING = `${prefix}metering-summary.v1`;
const unmeasured = { ...withRev7, [METERING]: ((withAllTime as Record<string, unknown[]>)[METERING] as object[]).map(row => ({ ...row, spend_usd: null, savings_usd: null, counterfactual_usd: null, tokens_in: null, tokens_out: null })) };
const PAGES = [['overview', 5], ['runs', 3], ['usage', 3]] as const;
type Card = { name: string; top: number; height: number; cut: number };
async function cards(page: Page, name: string, least: number): Promise<Card[]> {
  await page.goto(`/${name}`);
  await expect(page.locator('main[aria-busy="true"]')).toHaveCount(0);
  const all = page.locator('.local-overview-summary').first().locator('> *');
  await expect.poll(() => all.count()).toBeGreaterThanOrEqual(least);
  await expect(page.locator('.local-overview-summary [aria-busy="true"]')).toHaveCount(0);
  return all.evaluateAll(list => list.map(el => {
    const r = el.getBoundingClientRect();
    // Text past the card's own edge, whether or not the card clips it.
    const low = Math.max(...[...el.querySelectorAll('h2, .local-dashboard-metric, .local-dashboard-caption, .local-token-direction')].filter(n => (n.textContent ?? '').trim()
        && n.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
      .map(n => n.getBoundingClientRect()).filter(b => b.height > 0).map(b => b.bottom));
    return { name: el.querySelector('h2')?.textContent ?? '', top: Math.round(r.top), height: Math.round(r.height * 10) / 10, cut: Math.max(0, low - r.bottom) };
  }));
}

for (const [state, rows] of [['measured', withRev7], ['not measured', unmeasured]] as const) {
  test(`AC11 H1 H2 H4 headline cards are one height on Overview, Runs and Usage at 1440px, ${state}`, async ({ page }, info) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await serveCharts(page, rows);
    const read: Record<string, Card[]> = {};
    for (const [name, least] of PAGES) read[name] = await cards(page, name, least);
    writeFileSync(info.outputPath('cards.json'), JSON.stringify(read, null, 1));
    for (const list of Object.values(read)) for (const card of list) {
      expect(card.height, card.name).toBeGreaterThan(40);
      expect(card.cut, `${card.name} cut`).toBeLessThanOrEqual(0.5);
    }
    const heights = Object.fromEntries(Object.entries(read).map(([name, list]) => [name, [...new Set(list.map(c => c.height))]]));
    expect(heights).toEqual({ overview: heights.runs, runs: heights.runs, usage: heights.runs });
    expect(heights.runs!.length).toBe(1);
    // H1 control: a card made taller is seen.
    const grown = await page.locator('.local-overview-summary > *').first().evaluate(el => { (el as HTMLElement).style.minHeight = '300px'; return el.getBoundingClientRect().height; });
    expect(grown).not.toBe(heights.runs![0]);
  });

  test(`AC11 H2 H3 the cards of one row are equal at 800px, ${state}`, async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 900 });
    await serveCharts(page, rows);
    for (const [name, least] of PAGES) {
      const list = await cards(page, name, least);
      for (const top of new Set(list.map(c => c.top))) {
        expect(new Set(list.filter(c => c.top === top).map(c => c.height)).size, `${name} row at ${top}`).toBe(1);
      }
      for (const card of list) expect(card.cut, `${name} ${card.name} cut`).toBeLessThanOrEqual(0.5);
    }
  });
}
