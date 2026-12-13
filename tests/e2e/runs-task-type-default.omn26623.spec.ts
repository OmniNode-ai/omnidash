import { expect, test, type Locator } from 'playwright/test';
import { chartRows, narrowTo, prefix, serveCharts } from './omn21166-chart-fixtures';

// OMN-26623 AC8. Jonah asked in #standups on 2026-12-06 that the Runs page say each run's task type without opening the
// run. omnidash dev (da5cb02c, still so at c449ab67) drew the Task type column only under "Show all fields", so it moves
// into the default columns. A run with no recorded task type reads "Not recorded", never blank.
// Failure modes:
//   T1  the Task type header is missing from the default view (the column is still an extra);
//   T2  a run's task type is not shown in the default view, or two different task types read the same;
//   T3  a run with no recorded task type reads blank instead of "Not recorded";
//   T4  the check is blind: it passes with the "Show all fields" switch on, so it must read the default view only;
//   T5  on a phone, where rows become cards, the task type is hidden again (the narrow rule hid td[data-extra]).
const decisionsTopic = prefix + 'delegation.decisions.v1';
const baseRun = (chartRows[decisionsTopic] as Record<string, unknown>[])[0]!;
const rows: Record<string, unknown[]> = {
  ...chartRows,
  [decisionsTopic]: [
    { ...baseRun, correlation_id: 'task-run-summary', created_at: '2026-10-17T10:03:00Z', written_at: '2026-10-17T10:03:00Z', task_type: 'summarization' },
    { ...baseRun, correlation_id: 'task-run-code', created_at: '2026-10-17T10:02:00Z', written_at: '2026-10-17T10:02:00Z', task_type: 'code_generation' },
    { ...baseRun, correlation_id: 'task-run-none', created_at: '2026-10-17T10:01:00Z', written_at: '2026-10-17T10:01:00Z', task_type: null },
  ],
};

test('Runs page shows each run\'s task type in its default columns', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await serveCharts(page, rows);
  await page.goto('/runs');
  const table = page.locator('[data-component="recent-runs"] .local-runs-wrap table').first();
  await expect(table).toBeVisible();
  // T4: the default view, with the all-fields switch off.
  await expect(page.locator('[data-component="recent-runs"] .local-runs-wrap--all')).toHaveCount(0);

  // T1: the header is drawn.
  await expect(table.locator('thead th[data-column="task"]')).toBeVisible();
  await expect(table.locator('thead th[data-column="task"]')).toContainText('Task type');

  // The three served runs are the only rows, newest first, so each row is read by position as well as by its id.
  const bodyRows = table.locator('tbody tr');
  await expect(bodyRows).toHaveCount(3);
  await expectTaskCells(bodyRows);
});

// T5: on a phone the table becomes cards; the task type is still in each card without Show all fields.
test('Runs page shows each run\'s task type on a phone without Show all fields', async ({ page }) => {
  await narrowTo(page, 390, 844);
  await serveCharts(page, rows);
  await page.goto('/runs');
  const bodyRows = page.locator('[data-component="recent-runs"] .local-runs-wrap table').first().locator('tbody tr');
  await expect(bodyRows).toHaveCount(3);
  await expect(page.locator('[data-component="recent-runs"] .local-runs-wrap--all')).toHaveCount(0);
  await expectTaskCells(bodyRows);
});

async function expectTaskCells(bodyRows: Locator) {
  const cell = (index: number) => bodyRows.nth(index).locator('td[data-label="Task type"]');
  // T2: each typed run shows its own task type, as the page words it (underscores read as spaces).
  await expect(bodyRows.nth(0)).toContainText('task-run');
  await expect(cell(0)).toBeVisible();
  await expect(cell(0)).toHaveText('summarization');
  await expect(cell(1)).toBeVisible();
  await expect(cell(1)).toHaveText('code generation');
  // T3: a run with no task type says so.
  await expect(cell(2)).toBeVisible();
  await expect(cell(2)).toHaveText(/^\s*not recorded\s*$/i);
}
