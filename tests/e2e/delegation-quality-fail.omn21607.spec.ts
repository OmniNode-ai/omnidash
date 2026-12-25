import { test, expect, type Page } from 'playwright/test';

/**
 * OMN-21607 AC1: a delegation whose answer fails its acceptance check renders as failed, with the reason.
 * Drives the run list, the totals and the correlation trace panel of the Delegation Control Plane.
 */

// ── Dashboard layout ─────────────────────────────────────────────────────────
// Seeded through the legacy saved-layout localStorage contract:
//   omnidash.dashboards.list.v1  → JSON array of saved dashboards
//   omnidash.lastActiveId.v1     → id of the dashboard to open on /dashboard
// (Legacy saved-layout verification uses /dashboard; / now opens Overview.)

const CONTROL_PLANE_DASHBOARD = {
  id: 'omn-21607-quality-fail',
  schemaVersion: '1.0',
  name: 'Delegation Control Plane',
  description: 'OMN-21607: a failed acceptance check reads failed.',
  layout: [
    {
      i: 'pol-delegation-control-plane',
      componentName: 'delegation-control-plane',
      componentVersion: '1.0.0',
      x: 0, y: 0, w: 12, h: 14,
      config: {},
    },
  ],
  createdAt: '2026-05-17T00:00:00Z',
  updatedAt: '2026-05-17T00:00:00Z',
  author: 'omn-21607-test',
  shared: false,
};

// ── Fixture data ─────────────────────────────────────────────────────────────

const QUALITY_GATE_DETAIL = 'TASK_MISMATCH: answer is missing the requested summary';

// Topic onex.snapshot.projection.delegation.decisions.v1 — one decision row
// per fixture file.
const DECISION_ROW_FAIL = {
  id: 1,
  correlation_id: 'omn21607-fail',
  task_type: 'summarization',
  model_name: 'test-model',
  quality_gate_passed: false,
  quality_gate_detail: QUALITY_GATE_DETAIL,
  created_at: '2026-12-20T10:00:00Z',
};

const DECISION_ROW_PASS = {
  id: 2,
  correlation_id: 'omn21607-pass',
  task_type: 'summarization',
  model_name: 'test-model',
  quality_gate_passed: true,
  quality_gate_detail: null,
  created_at: '2026-12-20T10:05:00Z',
};

const DECISION_FILES: Record<string, unknown> = {
  'omn21607-fail.json': DECISION_ROW_FAIL,
  'omn21607-pass.json': DECISION_ROW_PASS,
};

// Topic onex.snapshot.projection.delegation.model-routing.v1 — a single
// aggregate row whose decision trace DISAGREES with the decisions topic: it
// claims the failed run passed. The dashboard must still read the run as
// failed (decisions win over the routing projection).
const MODEL_ROUTING_ROW = {
  total_delegations: 2,
  by_model: [],
  decision_traces: [
    {
      id: 1,
      correlation_id: 'omn21607-fail',
      task_type: 'summarization',
      model_name: 'test-model',
      quality_gate_passed: true,
      created_at: '2026-12-20T10:00:00Z',
    },
  ],
};

// Topic onex.snapshot.projection.delegation.correlation-trace.v1 — per-run
// trace payload. quality_gate_passed is stored as 0 here (numeric), unlike
// the boolean used by the decisions topic.
const CORRELATION_TRACE_FILES: Record<string, unknown> = {
  'omn21607-fail.json': {
    correlation_id: 'omn21607-fail',
    rows: [
      {
        id: 1,
        correlation_id: 'omn21607-fail',
        task_type: 'summarization',
        model_name: 'test-model',
        quality_gate_passed: 0,
        quality_gate_detail: QUALITY_GATE_DETAIL,
        created_at: '2026-12-20T10:00:00Z',
      },
    ],
  },
};

// ── Helpers ──────────────────────────────────────────────────────────────────

async function seedDashboard(page: Page) {
  await page.addInitScript(({ dashboard }) => {
    const list = JSON.stringify([dashboard]);
    localStorage.setItem('omnidash.dashboards.list.v1', list);
    localStorage.setItem('omnidash.lastActiveId.v1', dashboard.id);
  }, { dashboard: CONTROL_PLANE_DASHBOARD });
}

function fixtureFileName(url: string): string {
  const path = url.split('?')[0];
  return path.substring(path.lastIndexOf('/') + 1);
}

// ── Tests ────────────────────────────────────────────────────────────────────

test.describe('OMN-21607: delegation control plane quality gate integrity', () => {
  test('delegation_quality_fail: failed run reads failed despite disagreeing routing trace', async ({ page }) => {
    // A first load on a cold dev server compiles dependencies before it renders, and once passed 15s on a lab host.
    test.setTimeout(120_000);
    const decisionsTopic = encodeURIComponent('onex.snapshot.projection.delegation.decisions.v1');
    const routingTopic = encodeURIComponent('onex.snapshot.projection.delegation.model-routing.v1');
    const traceTopic = encodeURIComponent('onex.snapshot.projection.delegation.correlation-trace.v1');

    // Decision rows: index.json lists the file names, each file returns one
    // row object.
    await page.route(`**/_fixtures/${decisionsTopic}/**`, async (route) => {
      const url = route.request().url();
      if (url.endsWith('index.json')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(['omn21607-fail.json', 'omn21607-pass.json']),
        });
        return;
      }
      const row = DECISION_FILES[fixtureFileName(url)];
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(row ?? {}),
      });
    });

    // Model routing projection (single row) — disagrees with the decisions.
    await page.route(`**/_fixtures/${routingTopic}/**`, async (route) => {
      const url = route.request().url();
      if (url.endsWith('index.json')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(['routing.json']),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(MODEL_ROUTING_ROW),
      });
    });

    // Correlation trace payload for the selected run.
    await page.route(`**/_fixtures/${traceTopic}/**`, async (route) => {
      const url = route.request().url();
      if (url.endsWith('index.json')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(['omn21607-fail.json']),
        });
        return;
      }
      const file = fixtureFileName(url);
      const payload = CORRELATION_TRACE_FILES[file] ?? {
        correlation_id: file.replace(/\.json$/, ''),
        rows: [],
      };
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(payload),
      });
    });

    await seedDashboard(page);
    await page.goto('/dashboard');
    await page.waitForSelector('[data-testid="grid-item"]', { timeout: 60000 });

    // (1) The omn21607-fail run row must read failed — including the gate
    // detail — because the decisions topic wins over the disagreeing
    // model-routing trace.
    const failRunRow = page
      .locator('[data-testid="delegation-run-row"]')
      .filter({ has: page.getByTitle('omn21607-fail') });
    await expect(failRunRow).toContainText('failed', { timeout: 10000 });
    await expect(failRunRow).toContainText(QUALITY_GATE_DETAIL);
    await expect(failRunRow).not.toContainText('passed');

    // (3) Header tally across both seeded decision rows.
    await expect(page.getByText('1 pass / 1 fail / 0 projected')).toBeVisible({ timeout: 10000 });

    // (2) With the failed run selected, the Correlation Trace tab shows the
    // trace rows for it, rendered as a failed quality gate.
    await failRunRow.click();
    await page.getByRole('tab', { name: 'Correlation Trace' }).click();
    await expect(page.getByText('Quality gate: failed')).toBeVisible({ timeout: 10000 });
    await expect(page.getByText(`— ${QUALITY_GATE_DETAIL}`)).toBeVisible();
  });
});
