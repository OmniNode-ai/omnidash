// OMN-25104 AC13 and AC14 (spec revision 9). Failure modes, listed before the code:
//   W1  one failure reads as a plural, or a count other than one reads as a singular (0 and 2 are the controls);
//   W2  a wording fix changes a figure, or an unmeasured count becomes a number;
//   W3  the quality card still shows an internal term, or loses its caption;
//   B1  a step with no measured duration draws an empty box;
//   B2  removing the box also removes the words that say what is not measured;
//   B3  a measured 0 ms step loses its marker, or a measured step loses its bar.
import { expect, test } from 'playwright/test';
import { serveCharts } from './omn21166-chart-fixtures';
import { evidenceDecisions, evidenceQuality, evidenceTopic, serveEvidence } from './omn21166-evidence-fixtures';
import { withTrace } from './omn21166-redesign-fixtures';
import { prefix } from './omn21166-chart-fixtures';

test.use({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });

for (const n of [0, 1, 2]) {
  test(`AC13 W1 W2 Delegation Evidence counts ${n} in the right number`, async ({ page }) => {
    // n failed runs beside one passed run, and n failed checks of eight.
    const runs = [evidenceDecisions[0]!, ...Array.from({ length: n }, (_, i) => ({ ...evidenceDecisions[1]!, correlation_id: `failed-${i}` }))];
    await serveEvidence(page, {
      [evidenceTopic('delegation.decisions.v1')]: runs,
      [evidenceTopic('delegation.quality-gate.v1')]: [{ ...evidenceQuality, total_passed: 8 - n, total_failed: n, overall_pass_rate: (8 - n) / 8 }],
    });
    await page.goto('/delegation-evidence');
    const triage = page.locator('[data-panel-title="FAILURE TRIAGE"]');
    const s = n === 1 ? '' : 's';
    const tab = (name: string) => triage.getByRole('tab', { name: new RegExp(`^${name}`) });
    await expect(tab('By category')).toContainText(new RegExp(`(^|\\D)${n} failed check${s}$`));
    await expect(triage.getByText(new RegExp(`^All-time quality checks · ${n} failed check${s}$`))).toBeVisible();
    for (const name of ['By model', 'By task']) await expect(tab(name)).toContainText(new RegExp(`(^|\\D)${n} failed run${s}$`));
  });
}

test('AC13 W2 an absent quality row stays not measured, never a number', async ({ page }) => {
  await serveEvidence(page, { [evidenceTopic('delegation.quality-gate.v1')]: [{ ...evidenceQuality, total_failed: null }] });
  await page.goto('/delegation-evidence');
  const triage = page.locator('[data-panel-title="FAILURE TRIAGE"]');
  await expect(triage.getByRole('tab', { name: /^By category/ })).toContainText('Failed checks not measured');
  await expect(triage).not.toContainText(/\d+ failed checks?/);
});

test('AC13 W3 the quality card says how runs were checked in plain words', async ({ page }) => {
  await serveEvidence(page);
  await page.goto('/delegation-evidence');
  const cards = page.getByRole('region', { name: 'Delegation summary' }).or(page.getByLabel('Delegation summary'));
  await expect(cards.first()).toContainText('Quality pass');
  await expect(cards.first()).toContainText('Checked by fixed rules');
  await expect(page.locator('main')).not.toContainText(/deterministic gate/i);
});

test('AC14 B1 B2 B3 an unmeasured step draws no box and still says so; a measured 0 ms step keeps its marker', async ({ page }) => {
  const topic = `${prefix}run-trace.v1`;
  const steps = (withTrace as Record<string, unknown[]>)[topic] as Record<string, unknown>[];
  // Step 5 has no duration. A measured 0 ms step is added with a start, so it stands on the axis as an instant.
  await serveCharts(page, { ...withTrace, [topic]: [...steps,
    { correlation_id: 'an-1', step_sequence: 7, step_kind: 'terminal', outcome: 'succeeded', started_at: '2026-10-17T10:00:00.730Z', duration_ms: 0 }] });
  await page.goto('/workflow?correlation_id=an-1');
  const items = page.locator('.local-dashboard-steps > li');
  await expect(items).toHaveCount(7);
  const read = await items.evaluateAll(list => list.map(li => {
    // An empty box: an element with no text that draws a border or a fill, and is not a measured bar, a glyph or a dot.
    const boxes = [...li.querySelectorAll<HTMLElement>('[data-waterfall], [data-waterfall] *')].filter(el => {
      if (el.closest('svg') || el.hasAttribute('data-waterfall-bar') || el.querySelector('[data-waterfall-bar]') || (el.textContent ?? '').trim()) return false;
      const c = getComputedStyle(el); const r = el.getBoundingClientRect();
      return r.height > 0 && r.width > 0 && ((c.borderTopStyle !== 'none' && parseFloat(c.borderTopWidth) > 0) || c.backgroundColor !== 'rgba(0, 0, 0, 0)');
    });
    return { boxes: boxes.length, bars: li.querySelectorAll('[data-waterfall-bar]').length,
      instant: li.querySelectorAll('[data-waterfall-bar][data-instant="true"]').length, text: li.querySelector('[data-not-recorded]')?.textContent ?? '' };
  }));
  expect(read.map(r => r.bars)).toEqual([1, 1, 1, 1, 0, 0, 1]);
  expect(read[6]!.instant).toBe(1);
  expect(read[4]!.text).toContain('Not measured: duration');
  expect(read.map(r => r.boxes)).toEqual([0, 0, 0, 0, 0, 0, 0]);
});
