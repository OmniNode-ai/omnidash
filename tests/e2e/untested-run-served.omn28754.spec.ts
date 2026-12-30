import { test, expect, type Page } from 'playwright/test';

/**
 * OMN-28754 AC4: one real untested coding run reads "Not tested" and opens with its sentence.
 *
 * The row below is what the projection API served for a real run with no named tests, read with this page running
 * against that API on 2026-12-30 (correlation id 9525f2a2-8cbc-475d-8ce6-13eccea52e49), trimmed to the fields the
 * Runs page reads. The test replays it in a browser; it does not repeat the live reading.
 */
const DECISIONS = 'onex.snapshot.projection.delegation.decisions.v1';
const RUN = '9525f2a2-8cbc-475d-8ce6-13eccea52e49';

const SERVED_ROW = {
  id: 'db720b98-7539-47fc-be1b-477961b1dc84',
  correlation_id: RUN,
  task_type: 'code_generation',
  data_source: 'experiment',
  model_name: 'Muse-Glimmer-1.5-30B',
  terminal_ok: true,
  terminal_failure_cause: null,
  quality_gate_passed: null,
  quality_gate_detail:
    'UNTESTED: passes_existing_tests: the request named no tests, so the code answer was decided by its contract checks alone and was not run; name tests to have it graded on them',
  actual_score: null,
  created_at: '2026-12-30T02:41:18.270372+00:00',
  written_at: '2026-12-30T02:41:23.187534+00:00',
  delegation_latency_ms: 2174,
  latency_ms: 2174,
};

async function serveRun(page: Page) {
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem(
      'omnidash.dataSourceOverride.v1',
      JSON.stringify({ mode: 'live', baseUrl: window.location.origin }),
    );
  });
  await page.route('**/projections', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        topics: [{ topic: DECISIONS, status: 'ok', backing: 'bus', bus_backed: true, tenant_scoped: false, tenant_column: null }],
      }),
    });
  });
  await page.route('**/projection/**', async (route) => {
    const topic = decodeURIComponent(new URL(route.request().url()).pathname.split('/').at(-1) ?? '');
    await route.fulfill(topic === DECISIONS
      ? { status: 200, contentType: 'application/json', body: JSON.stringify({ rows: [SERVED_ROW], row_count: 1, data_freshness: 'fresh' }) }
      : { status: 404, contentType: 'application/json', body: JSON.stringify({ detail: `unknown topic ${topic}` }) });
  });
}

test('untested_run_served_row reads Not tested and opens with its sentence', async ({ page }) => {
  await serveRun(page);
  await page.goto('/runs?records=experiments');

  const row = page.locator('tbody tr', { hasText: RUN.slice(0, 8) });
  // The status column alone: other cells of the trimmed row read "Not recorded" for their own fields.
  await expect(row.locator('td').nth(3)).toHaveText('Not tested');

  await row.locator('td').nth(2).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Not tested');
  await expect(dialog).toContainText('The code came back, but the request named no tests, so nobody checked it.');
  await expect(dialog).not.toContainText('Cause');
});
