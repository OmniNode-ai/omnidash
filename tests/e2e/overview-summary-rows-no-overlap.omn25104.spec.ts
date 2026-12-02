// OMN-25104 AC6, amended in spec revision 8: Done and Running are chips on the status line, so the rows to keep apart are
// the status line, the headline cards and the panel below them.
// F1: two headline cards overlap. F2: two chips overlap. F3: a chip overlaps a card.
// F4: a chip or card is missing, or has zero height, so the test would pass on nothing.
// F5: the headline cards cover the panel below. F6: something is measured before its data has loaded.
// Each of F1, F2, F3 and F5 is planted at the end and must be seen, so a pass is not a blind one.
import { expect, test, type Page } from 'playwright/test';
import { writeFileSync } from 'node:fs';
import { serveCharts } from './omn21166-chart-fixtures';

type Box = { name: string; kind: 'card' | 'chip' | 'below'; left: number; right: number; top: number; bottom: number };
const boxes = (page: Page): Promise<Box[]> => page.evaluate(() => {
  const read = (el: Element, kind: string, name: string) => {
    const r = el.getBoundingClientRect();
    return { name, kind, left: r.left, right: r.right, top: r.top, bottom: r.bottom };
  };
  const surface = document.querySelector('.local-overview-surface');
  const below = surface?.nextElementSibling?.firstElementChild ?? surface?.nextElementSibling;
  return [
    ...[...document.querySelectorAll('.local-overview-summary > *')].map((el, i) => read(el, 'card', `card ${i} ${el.querySelector('h2')?.textContent ?? ''}`)),
    ...[...document.querySelectorAll('.local-overview-statusline .local-status-chip')].map(el => read(el, 'chip', el.textContent ?? '')),
    ...(below ? [read(below, 'below', 'panel below')] : []),
  ] as Box[];
});
function overlaps(all: Box[]): string[] {
  const found: string[] = [];
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      const [a, b] = [all[i]!, all[j]!];
      if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5) found.push(`${a.kind}+${b.kind}`);
    }
  }
  return found;
}

for (const width of [400, 800, 1280, 1890]) {
  test(`OMN-25104 AC6: Overview cards and status chips do not overlap at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 1000 });
    await serveCharts(page);
    await page.goto('/overview');
    await expect(page.locator('main[aria-busy="true"]')).toHaveCount(0);
    // main[aria-busy] covers only the page code load (src/App.tsx), so the cards' own data is waited for here
    await expect(page.locator('.local-overview-surface > section.local-overview-summary')).toHaveCount(1);
    await expect(page.locator('.local-overview-surface [aria-busy="true"], .local-overview-statusline [aria-busy="true"]')).toHaveCount(0);
    await expect(page.locator('.local-overview-surface').getByText(/Loading/)).toHaveCount(0);
    await expect(page.locator('.local-overview-statusline').getByText(/loading/i)).toHaveCount(0);

    const all = await boxes(page);
    writeFileSync(info.outputPath(`overview-boxes-${width}.json`), JSON.stringify(all, null, 2));
    await page.screenshot({ path: info.outputPath(`overview-${width}.png`), fullPage: true });
    expect(all.filter(box => box.kind === 'card').length).toBe(5);
    expect(all.filter(box => box.kind === 'chip' && /^(Done|Running)/.test(box.name)).length).toBe(2);
    expect(all.filter(box => box.kind === 'below').length).toBe(1);
    for (const box of all) expect(box.bottom - box.top, box.name).toBeGreaterThan(0);
    expect(overlaps(all)).toEqual([]);

    // Planted faults: each moves one element onto another, must be seen, and is undone.
    const plant = async (move: string, onto: string, seen: string) => {
      await page.evaluate(([from, to]) => {
        const a = document.querySelector<HTMLElement>(from!)!;
        const [x, y] = [a.getBoundingClientRect(), document.querySelector(to!)!.getBoundingClientRect()];
        a.style.translate = `${y.left - x.left + 2}px ${y.top - x.top + 2}px`;
      }, [move, onto]);
      expect(overlaps(await boxes(page)), `planted ${seen}`).toContain(seen);
      await page.evaluate(from => { document.querySelector<HTMLElement>(from)!.style.translate = ''; }, move);
      expect(overlaps(await boxes(page)), `after ${seen} is undone`).toEqual([]);
    };
    const card = (n: number) => `.local-overview-summary > :nth-child(${n})`;
    const done = '.local-overview-statusline [data-component="overview-done"]';
    const running = '.local-overview-statusline [data-component="overview-running"]';
    await plant(card(1), card(2), 'card+card');
    await plant(running, done, 'chip+chip');
    await plant(running, card(1), 'card+chip');
    await plant(card(5), '.local-overview-surface + * > :first-child', 'card+below');
  });
}
