import { expect, test, type Page } from 'playwright/test';
import { chartRows, prefix, serveCharts } from './omn21166-chart-fixtures';

// OMN-28701: a short run id has 17 characters since omnidash#558, and the Run column kept the 120 px it had for 13. In
// windows of 1280, 1440 and 1500 px the browser cut every id, and two runs minted together were drawn as one text.
// The texts are measured as Chrome draws them. Failure modes:
//   R1  an id is wider than the room its column leaves it, so its end is cut;
//   R2  two runs with different ids are drawn alike;
//   R3  the wider Run column pushes another column's text past its cell;
//   R4  the table scrolls sideways where it fits, or further than it did at 1280 px (a tag can hang over the table's edge,
//       so the frame's real scroll is read, not the table's width);
//   R5  the check is blind: no runs are drawn, or a hosted case reads the local dashboard;
//   R6  the page's fonts are not served, so another font is measured (a fallback drew "Not measured" 3 px wider);
//   R7  a part of a model name, or a task type of one word, is longer than its cell and runs into the next column;
//   R8  the Model column gives way where the columns fit, so names wrap for nothing;
//   R9  a usual word is split in two, because its cell is too narrow and a long word may break.
const WIDTHS = [1280, 1440, 1500, 1920];
// Two ids minted together: their first 8 characters are the same, and the first two of the last 8.
const PAIR = ['019b1c2e-7a10-7c3d-8e41-5f6a7b8c11aa', '019b1c2e-7a10-7c3d-8e41-5f6a7b9d22bb'];
const DRAWN = ['019b1c2e…7b8c11aa', '019b1c2e…7b9d22bb'];
const RUNS = 25;
/** The table is laid out anew after a change of width; on a busy machine one reading alone can take seconds. */
const SETTLE = { timeout: 20_000 };
const id = (index: number) => PAIR[index] ?? `019b1c2e-7a10-7c3d-8e41-5f6a7b8${String(index).padStart(2, '0')}baa`;
/** The Model column is 160 px for short names and 200 px for long ones, so both are read. The third has a part without a join that is longer than the narrowed cell (R7). */
const NAMES = {
  short: ['model-seventy-b', 'model-35B-A3B'], long: ['example-cascade-3-30B-A3B', 'example/model-3-ultra-550b-a55b:free'],
  'long-part': ['examplemachines1/tiny:free', 'model-35B-A3B'],
};
/** Some runs with long names were answered by another model than they asked for, which is drawn above the answered one. */
const REQUESTED = 'examplelab/example_r1:free';
/** The sideways scroll at 1280 px before this change, with short names (it was 40 px more with long ones). The table never fitted there. */
const SCROLL_AT_1280 = { local: 153, hosted: 33 };
/** The widest values each column can show, spread over the rows. The cloud serves no host, backend or whole-run time. */
const rows = (names: string[], hosted: boolean) => ({ ...chartRows,
  [`${prefix}delegation.savings.v1`]: [{ sessions: Array.from({ length: RUNS }, (_, i) => ({ session_id: id(i), usage_source: i % 5 === 2 ? 'estimated' : 'measured' })) }],
  [`${prefix}delegation.decisions.v1`]: Array.from({ length: RUNS }, (_, i) => ({
    correlation_id: id(i), created_at: '2026-10-17T10:03:00Z', written_at: '2026-10-17T10:03:00Z', data_source: 'real',
    model_name: names[i % 2], ...(names !== NAMES.short && i % 5 === 3 ? { requested_model: REQUESTED } : {}), cost_tier_name: hosted ? 'tenant_overlay' : 'local',
    task_type: ['summarization', 'documentation', 'brief_drafting', 'code_generation', 'internationalization'][i % 5],
    quality_gate_passed: i % 4 !== 1, quality_gate_detail: i % 4 === 1 ? 'provider_timeout' : 'completed',
    execution_ms: hosted ? null : [813, 233_255, 59_999, 4_925][i % 4], latency_ms: 700,
    ...(hosted ? {} : { backend_id: 'local', host: 'example-host' }),
    tokens_input: [8_022, 162, 128_000][i % 3], tokens_output: [4_688, 52, 16_384][i % 3], cost_usd: [0, 0.0012, null, 12.34][i % 4],
    modelled_savings_usd: [null, '0.0047', '12.34', '0.00'][i % 4], savings_measurement: i % 4 === 0 ? 'unknown_tokens' : 'measured',
    savings_baseline_model: 'baseline-model', actual_score: '0.874',
  })) });

async function openRuns(page: Page, names: string[], hosted: boolean) {
  await page.setViewportSize({ width: WIDTHS[0]!, height: 900 });
  await serveCharts(page, rows(names, hosted));
  await page.route('**/api/settings/dashboard', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ hosted }) }));
  await page.goto('/runs');
  // R5: all the runs are drawn, on the dashboard the case names. Only the hosted one says what cloud runs do not record.
  await expect(page.locator('.local-runs-wrap tbody tr')).toHaveCount(RUNS, { timeout: 60_000 });
  await expect(page.getByTestId('cloud-unrecorded')).toHaveCount(hosted ? 1 : 0);
  // R6: the ids and the other cells are drawn in the page's own fonts, which have to be served.
  await expect.poll(() => page.locator('.local-runs-wrap').evaluate((wrap) => {
    const drawnIn = (cell: string) => getComputedStyle(wrap.querySelector(cell)!).fontFamily.split(',')[0]!.replace(/"/g, '');
    const served = new Set([...document.fonts].filter(face => face.status === 'loaded').map(face => face.family.replace(/"/g, '')));
    return ['tbody td:first-child a', 'td[data-label="Cost"]'].map(drawnIn).filter(font => !served.has(font));
  }), { ...SETTLE, message: 'fonts of the page that were not served' }).toEqual([]);
}

/** The table as drawn: how far its frame scrolls, the Model column's width, each id with its width and its room, and how far each column's text or tag goes past its cell, and the words drawn on two lines. */
const drawn = (page: Page) => page.locator('.local-runs-wrap').evaluate((wrap) => {
  const table = wrap.querySelector('table')!;
  const shown = (cell: Element) => (cell as HTMLElement).offsetWidth > 0;
  const past = (cell: Element) => {
    let most = -Infinity;
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      if (!node.textContent!.trim() || node.parentElement!.closest('.ds-tooltip, .local-visually-hidden, svg')) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const box of range.getClientRects()) most = Math.max(most, box.right - cell.getBoundingClientRect().right);
    }
    for (const tag of cell.querySelectorAll('.local-run-tag')) most = Math.max(most, tag.getBoundingClientRect().right - cell.getBoundingClientRect().right);
    return most;
  };
  // R9: the words of a cell, and the parts of a name between its joins, that are drawn on two lines.
  const split = (cell: Element) => {
    const found: string[] = [];
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      if (node.parentElement!.closest('.ds-tooltip, .local-visually-hidden, svg')) continue;
      for (const word of node.textContent!.matchAll(/[^\s/:_-]+[/:_-]?/g)) {
        const range = document.createRange();
        range.setStart(node, word.index);
        range.setEnd(node, word.index + word[0].length);
        if (new Set([...range.getClientRects()].map(box => Math.round(box.top))).size > 1) found.push(word[0]);
      }
    }
    return found;
  };
  const words = [...new Set([...table.querySelectorAll('tbody td:is([data-label="Task type"], [data-label="Model"])')].flatMap(split))];
  const lines = [...table.querySelectorAll('tr')].map(row => [...row.children].filter(shown));
  const columns = lines[0]!.map((head, index) => ({ column: (head as HTMLElement).dataset.column ?? '', past: Math.round(Math.max(...lines.map(line => past(line[index]!)))) }));
  const ids = [...table.querySelectorAll<HTMLElement>('tbody tr td:first-child a')].map(link => ({ text: link.innerText, needs: link.scrollWidth, room: link.clientWidth }));
  const model = Math.round(table.querySelector('tbody td[data-label="Model"]')!.getBoundingClientRect().width);
  const requested = [...table.querySelectorAll('.local-run-requested')].filter(shown).length;
  return { scroll: wrap.scrollWidth - wrap.clientWidth, model, columns, words, ids, requested };
});

test.setTimeout(120_000);
for (const hosted of [false, true]) for (const kind of ['short', 'long', 'long-part'] as const) {
  const place = `${hosted ? 'hosted' : 'local'} Runs, ${kind} model names`;

  test(`AC1 (R1, R2): every run id is drawn whole on ${place}`, async ({ page }) => {
    await openRuns(page, NAMES[kind], hosted);
    for (const fields of ['the default columns', 'all run fields']) {
      if (fields === 'all run fields') await page.getByRole('checkbox', { name: 'Show all run fields', exact: true }).check();
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 });
        await expect(async () => {
          const { ids } = await drawn(page);
          expect(ids).toHaveLength(RUNS);
          expect(ids.filter(({ text }) => [...text].length !== 17), `ids not 17 characters long at ${width} px with ${fields}`).toEqual([]);
          expect(ids.filter(({ needs, room }) => needs > room), `ids cut at ${width} px with ${fields}`).toEqual([]);
          expect(ids.map(({ text }) => text), `the pair at ${width} px with ${fields}`).toEqual(expect.arrayContaining(DRAWN));
        }).toPass(SETTLE);
      }
    }
  });

  test(`AC2 (R3, R7, R9): no other column is cut and no usual word is split on ${place}`, async ({ page }) => {
    await openRuns(page, NAMES[kind], hosted);
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      await expect(async () => {
        const { columns, words, requested } = await drawn(page);
        expect(requested, 'runs drawn with the model they asked for').toBe(kind === 'short' ? 0 : 5);
        expect(columns.map(({ column }) => column)).toEqual(['identity', 'age', 'task', 'run-outcome', 'model', ...(hosted ? [] : ['duration']), 'tokens', 'cost', 'savings']);
        expect(columns.filter(({ past }) => past > 0), `text past its cell at ${width} px`).toEqual([]);
        // The narrowed Model cell has room for 13 characters, and no usual task type has a longer word.
        expect(words.filter(word => word.length <= 13), `usual words split at ${width} px`).toEqual([]);
      }).toPass(SETTLE);
    }
  });

  test(`AC2 (R4, R8): nothing new scrolls and Model keeps its width where it fits on ${place}`, async ({ page }) => {
    await openRuns(page, NAMES[kind], hosted);
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      await expect(async () => {
        const { scroll, model } = await drawn(page);
        expect(scroll, `sideways scroll at ${width} px`).toBeLessThanOrEqual(width === 1280 ? SCROLL_AT_1280[hosted ? 'hosted' : 'local'] : 0);
        expect(model, `the Model column's floor at ${width} px`).toBeGreaterThanOrEqual(127);
        // The columns fit from 1500 px on, and on the hosted page, which has no Duration, from 1440 px on.
        if (width >= (hosted ? 1440 : 1500)) expect(model, `the Model column's width at ${width} px`).toBeGreaterThanOrEqual(kind === 'short' ? 160 : 200);
      }).toPass(SETTLE);
    }
  });
}
