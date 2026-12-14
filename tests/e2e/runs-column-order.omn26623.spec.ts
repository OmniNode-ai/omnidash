import { expect, test, type Page } from 'playwright/test';
import { chartRows, narrowTo, prefix, serveCharts } from './omn21166-chart-fixtures';

// OMN-26623 AC8 as amended 2026-12-14. Jonah asked on 2026-12-14 that the Runs page columns be rearranged to suit, with
// the task type between time and status. Lakshman chose the order: each run reads as which run, when, what kind of
// task, how it ended, what ran it and for how long, then what it used and cost. The extra columns sit beside the ones
// they belong with: quality score after status; backend, host and route tier after model; tokens to compliance after
// tokens; baseline model and basis after saving. Routing columns still follow backend (or model when backend is hidden).
// omnidash dev 97b297e4 draws Task type last and Duration after Saving.
// Failure modes:
//   R1  the default headers are not in the chosen order (Task type last, Duration after Saving);
//   R2  a row's cells are not in the header's order, so a value sits under another column's header;
//   R3  "Show all run fields" puts an extra column away from the one it belongs with;
//   R4  "Routing columns" moves a column other than its own three, or draws them away from the model;
//   R5  on a phone, where each run is a card, the card lists its fields in the old order;
//   R6  the check is blind: it reads hidden columns too, so it must count only what is drawn;
//   R7  a cell keeps its label but shows another column's value (a duration under Tokens), so each moved cell's own
//       value is read under its own header;
//   R8  on a phone with Show all run fields on, an extra field lands away from its group.
const decisionsTopic = prefix + 'delegation.decisions.v1';
const baseRun = (chartRows[decisionsTopic] as Record<string, unknown>[])[0]!;
const rows: Record<string, unknown[]> = {
  ...chartRows,
  [decisionsTopic]: [
    { ...baseRun, correlation_id: 'order-run-summary', created_at: '2026-10-17T10:03:00Z', written_at: '2026-10-17T10:03:00Z', task_type: 'summarization',
      execution_ms: 4321, latency_ms: 4321, tokens_to_compliance: 777, actual_score: '0.870', cost_tier_name: 'local' },
    { ...baseRun, correlation_id: 'order-run-code', created_at: '2026-10-17T10:02:00Z', written_at: '2026-10-17T10:02:00Z', task_type: 'code_generation',
      execution_ms: 9876, latency_ms: 9876, tokens_to_compliance: 555, actual_score: '0.420', cost_tier_name: 'cloud' },
  ],
};

const DEFAULT = ['Run', 'Time', 'Task type', 'Status', 'Model', 'Duration', 'Tokens', 'Cost', 'Saving'];
const ALL = ['Run', 'Time', 'Task type', 'Status', 'Quality score', 'Model', 'Backend', 'Host', 'Route tier', 'Duration',
  'Tokens', 'Tokens to compliance', 'Cost', 'Saving', 'Baseline model', 'Basis'];
const ROUTING = ['Requested model', 'Finish reason', 'Escalations'];
const ROUTING_ONLY = ['Run', 'Time', 'Task type', 'Status', 'Model', ...ROUTING, 'Duration', 'Tokens', 'Cost', 'Saving'];
const ALL_AND_ROUTING = ['Run', 'Time', 'Task type', 'Status', 'Quality score', 'Model', 'Backend', ...ROUTING, 'Host',
  'Route tier', 'Duration', 'Tokens', 'Tokens to compliance', 'Cost', 'Saving', 'Baseline model', 'Basis'];

// R6: only cells the layout draws; a hidden extra column has display none.
const drawn = (page: Page, selector: string, read: 'text' | 'label') => page.locator('[data-component="recent-runs"] .local-runs-wrap table').first()
  .locator(selector).evaluateAll((cells, how) => cells.filter(cell => getComputedStyle(cell).display !== 'none')
    .map(cell => (how === 'text' ? cell.textContent ?? '' : cell.getAttribute('data-label') ?? '').trim()), read);
// The saving header and cell name the shared baseline when the rows share one ("Saving vs ..."); the column is Saving.
const columnName = (name: string) => (name.startsWith('Saving vs ') ? 'Saving' : name);

// R7: each moved column's own value, per row, read from the cell under that column's header.
const OWN_VALUES: Record<string, [RegExp, RegExp]> = {
  'Task type': [/^\s*summarization\s*$/, /^\s*code generation\s*$/],
  'Duration': [/^\s*4\.3 s\s*$/, /^\s*9\.9 s\s*$/],
  'Quality score': [/^\s*0\.87\s*$/, /^\s*0\.42\s*$/],
  'Tokens to compliance': [/^\s*777\s*$/, /^\s*555\s*$/],
  'Route tier': [/local/i, /cloud/i],
};
async function expectOwnValues(page: Page) {
  const headers = (await drawn(page, 'thead th', 'text')).map(columnName);
  for (const [column, perRow] of Object.entries(OWN_VALUES)) {
    const at = headers.indexOf(column);
    if (at < 0) continue;
    for (let index = 0; index < perRow.length; index += 1) {
      const cells = await drawn(page, `tbody tr:nth-child(${index + 1}) td`, 'text');
      expect(cells[at], `${column} in row ${index + 1} shows its own value`).toMatch(perRow[index]!);
    }
  }
}

async function expectOrder(page: Page, expected: string[]) {
  // R1, R3, R4: the drawn headers, in order.
  await expect.poll(async () => (await drawn(page, 'thead th', 'text')).map(columnName)).toEqual(expected);
  // R2: every row's drawn cells carry the same names in the same order.
  const rowCount = await page.locator('[data-component="recent-runs"] .local-runs-wrap table').first().locator('tbody tr').count();
  for (let index = 0; index < rowCount; index += 1) {
    const labels = (await drawn(page, `tbody tr:nth-child(${index + 1}) td`, 'label')).map(columnName);
    expect(labels, `row ${index + 1} follows the header`).toEqual(expected);
  }
  await expectOwnValues(page);
}

test('Runs page: the default columns read run, time, task type, status, model, duration, tokens, cost, saving', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await serveCharts(page, rows);
  await page.goto('/runs');
  await expect(page.locator('[data-component="recent-runs"] .local-runs-wrap table').first().locator('tbody tr')).toHaveCount(2);
  await expect(page.locator('[data-component="recent-runs"] .local-runs-wrap--all')).toHaveCount(0);
  await expectOrder(page, DEFAULT);
});

test('Runs page: Show all run fields puts each extra column beside the one it belongs with', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await serveCharts(page, rows);
  await page.goto('/runs');
  await expect(page.locator('[data-component="recent-runs"] .local-runs-wrap table').first().locator('tbody tr')).toHaveCount(2);
  await page.getByLabel('Show all run fields', { exact: true }).check();
  await expectOrder(page, ALL);
});

test('Runs page: Routing columns adds its three after the model and moves nothing else', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await serveCharts(page, rows);
  await page.goto('/runs');
  await expect(page.locator('[data-component="recent-runs"] .local-runs-wrap table').first().locator('tbody tr')).toHaveCount(2);
  await page.getByLabel('Routing columns', { exact: true }).check();
  await expectOrder(page, ROUTING_ONLY);
  await page.getByLabel('Show all run fields', { exact: true }).check();
  await expectOrder(page, ALL_AND_ROUTING);
});

// R5: on a phone each row is a card whose fields follow the cell order.
test('Runs page: on a phone each run card lists its fields in the chosen order', async ({ page }) => {
  await narrowTo(page, 390, 844);
  await serveCharts(page, rows);
  await page.goto('/runs');
  const bodyRows = page.locator('[data-component="recent-runs"] .local-runs-wrap table').first().locator('tbody tr');
  await expect(bodyRows).toHaveCount(2);
  const labels = (await drawn(page, 'tbody tr:nth-child(1) td', 'label')).map(columnName);
  const shown = DEFAULT.filter(name => labels.includes(name));
  expect(labels.filter(name => DEFAULT.includes(name)), 'the card keeps the chosen order').toEqual(shown);
  expect(labels.indexOf('Task type'), 'task type follows time').toBe(labels.indexOf('Time') + 1);
});

test('Runs page: on a phone with Show all run fields on, each card keeps every field beside its group', async ({ page }) => {
  await narrowTo(page, 390, 844);
  await serveCharts(page, rows);
  await page.goto('/runs');
  await expect(page.locator('[data-component="recent-runs"] .local-runs-wrap table').first().locator('tbody tr')).toHaveCount(2);
  await page.getByLabel('Show all run fields', { exact: true }).check();
  await expect(page.locator('[data-component="recent-runs"] .local-runs-wrap--all')).toHaveCount(1);
  const labels = (await drawn(page, 'tbody tr:nth-child(1) td', 'label')).map(columnName);
  expect(labels.filter(name => ALL.includes(name)), 'the card keeps the chosen order').toEqual(ALL.filter(name => labels.includes(name)));
  for (const extra of ['Quality score', 'Backend', 'Host', 'Route tier', 'Tokens to compliance', 'Baseline model', 'Basis']) {
    expect(labels, `${extra} is on the card`).toContain(extra);
  }
});
