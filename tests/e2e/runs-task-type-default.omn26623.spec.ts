import { expect, test } from 'playwright/test';
import { chartRows, prefix, serveCharts } from './omn21166-chart-fixtures';

// OMN-26623 AC8. Jonah asked in #standups on 2026-12-06 that the Runs page say each run's task type without opening the
// run. omnidash dev (da5cb02c, still so at c449ab67) drew the Task type column only under "Show all fields", so it moves
// into the default columns. A run with no recorded task type reads "Not recorded", never blank.
// Failure modes:
//   T1  the Task type header is missing from the default view (the column is still an extra);
//   T2  a run's task type is not shown in the default view, or two different task types read the same;
//   T3  a run with no recorded task type reads blank instead of "Not recorded";
//   T4  the check is blind: it passes with the "Show all fields" switch on, so it must read the default view only.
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

  const taskCell = (runId: string) => table.locator('tbody tr', { hasText: runId }).locator('td[data-label="Task type"]');
  // T2: each typed run shows its own task type.
  const summary = taskCell('task-run-summary');
  const code = taskCell('task-run-code');
  await expect(summary).toBeVisible();
  await expect(code).toBeVisible();
  const summaryText = (await summary.innerText()).trim();
  const codeText = (await code.innerText()).trim();
  expect(summaryText.length, 'summarization run shows a task type').toBeGreaterThan(0);
  expect(codeText.length, 'code generation run shows a task type').toBeGreaterThan(0);
  expect(summaryText).not.toBe(codeText);
  expect(summaryText).not.toMatch(/not recorded/i);
  expect(codeText).not.toMatch(/not recorded/i);

  // T3: a run with no task type says so.
  const none = taskCell('task-run-none');
  await expect(none).toBeVisible();
  await expect(none).toHaveText(/not recorded/i);
});
