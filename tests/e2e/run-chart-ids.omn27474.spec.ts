import { expect, test, type Page } from 'playwright/test';
import { chartRows, prefix, serveCharts } from './omn21166-chart-fixtures';
import { chooseChartTab } from './chart-tabs';

// OMN-27474 AC57, for the run charts of the Runs page, as drawn. tests/pages/chart-run-ids.omn27474.test.tsx holds the
// texts themselves on the local and the hosted page; jsdom has no layout, so what only a browser shows is held here.
//
// Failure modes:
//   B1  two runs minted together have one label under their bars;
//   B2  the longer labels run into each other, or are cut off by the edge of the chart;
//   B3  the longer labels push most of the others out: ECharts leaves out a label that has no room;
//   B4  the list "Inspect run" is too narrow for the id it shows.
const decisions = prefix + 'delegation.decisions.v1';
/** 25 real runs (the page hides fixture runs), a full page of the table, minted in one millisecond: only the last 12 characters tell them apart. */
const IDS = Array.from({ length: 25 }, (_, i) => `019b1c2e-7a10-7c3d-8e41-${(0x5f6a7b8c + i * 0x01234567).toString(16).padStart(8, '0')}11aa`);
const rows = { ...chartRows, [decisions]: IDS.map((id, i) => ({
  ...(chartRows[decisions]![0] as object), correlation_id: id, data_source: 'real', execution_ms: 400 + i * 40, latency_ms: 300 + i * 10,
  tokens_input: 100 + i, tokens_output: 40 + i, cost_usd: '0.002', actual_score: '0.9',
})) };

type Label = { text: string; left: number; right: number; top: number; bottom: number };
/** The labels under the bars, each with its lines joined and the box they are drawn in, from left to right. */
async function labels(page: Page, title: string): Promise<{ drawn: Label[]; chart: Label }> {
  return page.getByRole('figure', { name: title, exact: true }).locator('.local-chart-canvas svg').evaluate(svg => {
    const box = (el: Element, text: string) => { const b = el.getBoundingClientRect(); return { text, left: b.left, right: b.right, top: b.top, bottom: b.bottom }; };
    const chart = box(svg, '');
    const lines = [...svg.querySelectorAll('text')].map(el => box(el, el.textContent ?? ''))
      .filter(line => /^[0-9a-f]{8}(…([0-9a-f]{4}|[0-9a-f]{8})?)?$/.test(line.text)).sort((a, b) => a.top - b.top);
    const drawn: Label[] = [];
    for (const line of lines) {
      const above = drawn.find(label => Math.abs((label.left + label.right) / 2 - (line.left + line.right) / 2) < 3 && line.top > label.top + 3);
      if (above) Object.assign(above, { text: above.text + line.text, left: Math.min(above.left, line.left), right: Math.max(above.right, line.right), bottom: line.bottom });
      else drawn.push(line);
    }
    return { drawn: drawn.sort((a, b) => a.left - b.left), chart };
  });
}

test.setTimeout(120_000);
for (const width of [1280, 1920]) {
  test.describe(`${width} px`, () => {
    test.use({ viewport: { width, height: 900 } });
    for (const title of ['Duration per run', 'Tokens per run', 'Cost per run', 'Quality score per run']) {
      test(`${title}: the ids of runs minted together can be told apart and do not overlap`, async ({ page }, info) => {
        await serveCharts(page, rows);
        await page.goto('/runs');
        // The first load compiles the page, which takes long on a busy machine; what is read below is the drawn chart.
        await expect(page.getByRole('tab', { name: title, exact: true })).toBeVisible({ timeout: 60_000 });
        await chooseChartTab(page, title);
        const figure = page.getByRole('figure', { name: title, exact: true });
        await figure.scrollIntoViewIfNeeded();
        await expect(figure.locator('.local-chart-canvas svg')).toBeVisible({ timeout: 30_000 });
        await expect.poll(async () => (await labels(page, title)).drawn.length).toBeGreaterThan(0);
        await figure.screenshot({ path: info.outputPath('chart.png') });
        const { drawn, chart } = await labels(page, title);
        await info.attach('labels', { body: JSON.stringify({ width, title, shown: drawn.length, of: IDS.length, drawn, chart }), contentType: 'application/json' });

        // B1: as in the table, first 8 and last 8 characters.
        const table = IDS.map(id => `${id.slice(0, 8)}…${id.slice(-8)}`);
        expect(new Set(drawn.map(label => label.text)).size).toBe(drawn.length);
        for (const label of drawn) expect(table).toContain(label.text);
        // B2: a gap between neighbours, and every label inside the chart.
        for (const [i, label] of drawn.entries()) {
          if (i > 0) expect(label.left - drawn[i - 1]!.right).toBeGreaterThan(2);
          expect(label.left).toBeGreaterThanOrEqual(chart.left);
          expect(label.right).toBeLessThanOrEqual(chart.right);
          expect(label.bottom).toBeLessThanOrEqual(chart.bottom);
        }
        // B3: at least every fourth run is named. In Chrome every third is at 1280 px; a wider font may cost one step more.
        expect(drawn.length).toBeGreaterThanOrEqual(Math.ceil(IDS.length / 4));
        // B4: the chosen run's whole text fits the list's own box.
        const list = figure.getByLabel('Inspect run', { exact: true });
        await list.selectOption(IDS[1]!);
        const room = await list.evaluate((el: HTMLSelectElement) => {
          const style = getComputedStyle(el); const pen = document.createElement('canvas').getContext('2d')!;
          pen.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
          return { text: el.selectedOptions[0]!.textContent!, needs: pen.measureText(el.selectedOptions[0]!.textContent!).width,
            has: el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) };
        });
        expect(room.text).toBe(`${table[1]} · model-a`);
        expect(room.needs).toBeLessThan(room.has);
      });
    }
  });
}
