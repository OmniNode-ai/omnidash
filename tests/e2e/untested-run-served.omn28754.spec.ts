import { test, expect, type ConsoleMessage, type Page, type Request } from 'playwright/test';

/**
 * OMN-28754 AC4: one real untested coding run reads "Not tested" and opens with its sentence.
 *
 * The row below is what the projection API served for a real run with no named tests, read with this page running
 * against that API on 2026-12-30 (correlation id 9525f2a2-8cbc-475d-8ce6-13eccea52e49), trimmed to the fields the
 * Runs page reads. The test replays it in a browser; it does not repeat the live reading.
 */
const DECISIONS = 'onex.snapshot.projection.delegation.decisions.v1';
const RUN = '9525f2a2-8cbc-475d-8ce6-13eccea52e49';

// All times measured on a lab host, 32 cores, load average 12 to 22, 15 fresh dev servers without and 15 with the
// renderer CPU throttled 6x beside four busy processes, 2026-12-30.
// The dev server compiles each module at its first visit, so the test opens the page once before it times anything.
// The whole first visit, up to its drawn row: 12.8 to 19.4 s in four runs throttled 6x beside eight busy processes at
// load average 29 to 36. About three times the slowest.
const PAGE_READY_MS = 60_000;
// List answered, counted from opening the page a second time: asked for after 2.3 s at the slowest, throttled.
// About six times that.
const LIST_SERVED_MS = 15_000;
// Row drawn after the list was asked for: slowest 2.3 s, throttled. Three times that.
const ROW_DRAWN_MS = 7_000;
// Preparation and the two waits above, and 20 s for the dialog and its assertions.
const TEST_MS = PAGE_READY_MS + LIST_SERVED_MS + ROW_DRAWN_MS + 20_000;
const RUNS_PAGE = '/runs?records=experiments';
// The development server closes a connection that has been idle for 5 s (its keepAliveTimeout), and a fetch of the
// route below that reuses one at that moment gets "read ECONNRESET": 7 of 12 loaded runs failed on it. A probe counted
// 14 such resets in two loaded runs, each file answered on the first retry; 3 leaves two to spare. Playwright retries
// only a connection reset, never after an answer.
const PAGE_FILE_RETRIES = 3;
const isList = (url: string) => new URL(url).pathname.endsWith(`/projection/${DECISIONS}`);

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
  // The page's own files are fetched by the test runner, not by the browser's network stack: a network interface
  // that changes on the host makes the browser drop a module request (net::ERR_NETWORK_CHANGED), seen in 1 of 48
  // measured runs, and the page then never asks for the list. Registered first, so the two answers below win.
  const ownOrigin = new URL(test.info().project.use.baseURL!).origin;
  await page.route(
    (url) => url.origin === ownOrigin,
    async (route) => route.fulfill({ response: await route.fetch({ maxRetries: PAGE_FILE_RETRIES }) }),
  );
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

/**
 * Opens the page once so that the dev server has compiled it, and leaves only after the served row was drawn there.
 * A fault of the page on this visit would otherwise be left behind unseen: an uncaught error, or a render error that
 * the page's error boundary catches and logs, fails the test at once. Every wait shares the one limit PAGE_READY_MS.
 */
async function preparePage(page: Page) {
  const started = Date.now();
  const remaining = () => Math.max(1, PAGE_READY_MS - (Date.now() - started));
  let fail: (error: Error) => void = () => undefined;
  const thrown = new Promise<never>((_resolve, reject) => {
    fail = (error) => reject(new Error(`The page threw during the preparation visit: ${error.message}`));
  });
  thrown.catch(() => undefined);
  const onPageError = (error: Error) => fail(error);
  const onConsole = (message: ConsoleMessage) => {
    if (message.type() === 'error' && message.text().startsWith('[PageErrorBoundary]')) fail(new Error(message.text()));
  };
  let listAsked = false;
  const onRequest = (request: Request) => {
    listAsked ||= isList(request.url());
  };
  page.on('pageerror', onPageError);
  page.on('console', onConsole);
  page.on('request', onRequest);
  // Waits for one step; a step that fails on its own limit gets the sentence that names it.
  const step = async (wait: Promise<unknown>, sentence: () => string) => {
    const named = wait.catch((cause: Error) => {
      throw new Error(`${sentence()} within ${PAGE_READY_MS} ms: ${cause.message}`);
    });
    await Promise.race([thrown, named]);
  };
  const notReady = () => "The page's development server did not get ready";
  // Listened for from before the visit, so that an early answer is not missed.
  const listServed = page.waitForResponse((res) => isList(res.url()), { timeout: PAGE_READY_MS });
  listServed.catch(() => undefined);

  await step(page.goto(RUNS_PAGE, { waitUntil: 'commit', timeout: remaining() }), notReady);
  await step(page.getByRole('group', { name: 'Runs view' }).waitFor({ timeout: remaining() }), notReady);
  await step(listServed, () =>
    listAsked
      ? 'No answer of the served list of runs on the preparation visit'
      : 'The page never asked for the list of runs on the preparation visit',
  );
  await step(
    page.locator('tbody tr', { hasText: RUN.slice(0, 8) }).first().waitFor({ timeout: remaining() }),
    () => 'The page drew no row of the served list on the preparation visit',
  );
  page.off('pageerror', onPageError);
  page.off('console', onConsole);
  page.off('request', onRequest);
  // Leaving the page drops its open requests, so no answer to this visit can satisfy a wait below.
  await page.goto('about:blank');
}

test('untested_run_served_row reads Not tested and opens with its sentence', async ({ page }) => {
  test.setTimeout(TEST_MS);
  await serveRun(page);
  await preparePage(page);
  let listAsked = false;
  page.on('request', (request) => {
    listAsked ||= isList(request.url());
  });
  const listServed = page
    .waitForResponse((res) => isList(res.url()), { timeout: LIST_SERVED_MS })
    .catch((cause: Error) => {
      const what = listAsked ? 'No answer of the served list of runs' : 'The page never asked for the list of runs';
      throw new Error(`${what} within ${LIST_SERVED_MS} ms: ${cause.message}`);
    });
  await page.goto(RUNS_PAGE);
  await listServed;

  const row = page.locator('tbody tr', { hasText: RUN.slice(0, 8) });
  await expect(row, 'the served run is drawn as a row').toHaveCount(1, { timeout: ROW_DRAWN_MS });
  // The status column alone: other cells of the trimmed row read "Not recorded" for their own fields.
  await expect(row.locator('td').nth(3)).toHaveText('Not tested');

  await row.locator('td').nth(2).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Not tested');
  await expect(dialog).toContainText('The code came back, but the request named no tests, so nobody checked it.');
  await expect(dialog).not.toContainText('Cause');
  // Every assertion has been made. The page may still be asking for one of its own paths (seen: its settings read),
  // and a fetch of the route above that the closing test cuts off would fail a test that passed.
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});
