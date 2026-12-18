// OMN-25104 AC10: Done and Running are chips on Overview's status line, after the run facts, showing what their
// projection serves. Failure modes, listed before the code:
//   C1  a chip is missing, clipped, or off the screen at 400 px;
//   C2  the reason for Not measured cannot be reached by hover, keyboard focus, tap or a screen reader;
//   C3  a figure follows the time window it does not read;
//   C4  an unread, failed, empty or truncated read shows a number, or a measured 0 is hidden;
//   C5  a chip's text is under 4.5 contrast in either theme;
//   C6  the chips sit inside the live status region, so every refresh announces them again;
//   C7  the old Work summary row stays, so each figure is drawn twice;
//   C8  a reason is cut off by the edge of the screen.
// AC15 (spec revision 9), listed before its code:
//   D1  Not measured is as loud as a measured figure, or is made quiet by going under 4.5 contrast;
//   D2  what a chip counts cannot be reached by hover, focus, tap or a screen reader, measured or not;
//   D3  the divider is missing, or is drawn at the start of a line when the chips wrap under the run facts;
//   D4  more than one space is drawn between the label and its figure.
import { expect, test, type Page } from 'playwright/test';
import { chartRows, prefix, serveCharts } from './omn21166-chart-fixtures';

const DONE = `${prefix}done-items.v1`;
const RUNNING = `${prefix}floor-integration-rows.v1`;
const at = '2026-10-30T11:00:00Z';
const doneRows = ['OMN-1', 'OMN-2', 'OMN-3'].map(ticket => ({ ticket, done_at: at, done_row_id: ticket, projected_at: at }));
const runningRows = ['running', 'integrated', 'running'].map((state, i) => ({ key: `k${i}`, state, as_of: at, projected_at: at }));
const idleRows = ['integrated', 'settled'].map((state, i) => ({ key: `k${i}`, state, as_of: at, projected_at: at }));

type Case = { done?: unknown[]; running?: unknown[]; mode?: 'failed' | 'truncated' };
async function open(page: Page, theme: 'light' | 'dark', width: number, { done, running, mode }: Case) {
  await page.setViewportSize({ width, height: 900 });
  await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
  await page.addInitScript(value => localStorage.setItem('omnidash.theme.v1', value), theme);
  await serveCharts(page, { ...chartRows, ...(done ? { [DONE]: done } : {}), ...(running ? { [RUNNING]: running } : {}) });
  if (mode) {
    for (const [topic, rows] of [[DONE, done ?? []], [RUNNING, running ?? []]] as const) {
      await page.route(`**/projection/${topic}*`, route => mode === 'failed'
        ? route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'refused' }) })
        : route.fulfill({ contentType: 'application/json', body: JSON.stringify({ rows, row_count: rows.length, data_freshness: 'fresh', truncated: true }) }));
    }
  }
  await page.goto('/overview');
  await expect(page.locator('main[aria-busy="true"]')).toHaveCount(0);
  await expect(page.getByRole('status', { name: 'Runtime status' })).toBeVisible();
  for (const id of ['overview-done', 'overview-running']) {
    await expect(chip(page, id)).toHaveCount(1);
    await expect(chip(page, id)).not.toHaveAttribute('aria-busy', 'true');
  }
}
const line = (page: Page) => page.locator('.local-overview-statusline');
const chip = (page: Page, id: string) => line(page).locator(`[data-component="${id}"]`);

/** The smallest contrast of the chip's drawn text on what is really behind it. */
const contrast = (page: Page, id: string) => chip(page, id).evaluate(root => {
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const paint = (base: number[], colour: string) => {
    ctx.globalCompositeOperation = 'copy'; ctx.fillStyle = `rgb(${base.join(',')})`; ctx.fillRect(0, 0, 1, 1);
    ctx.globalCompositeOperation = 'source-over'; ctx.fillStyle = colour; ctx.fillRect(0, 0, 1, 1);
    return [...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)];
  };
  const lum = (rgb: number[]) => {
    const [r, g, b] = rgb.map(v => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const found: number[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node.parentElement!;
    if (!(node.textContent ?? '').trim() || el.closest('.local-visually-hidden')) continue;
    const chain: string[] = [];
    for (let up: Element | null = el; up; up = up.parentElement) chain.push(getComputedStyle(up).backgroundColor);
    const back = chain.reverse().reduce((base, colour) => paint(base, colour), [255, 255, 255]);
    const [hi, lo] = [lum(back), lum(paint(back, getComputedStyle(el).color))].sort((a, b) => b - a) as [number, number];
    found.push((hi + 0.05) / (lo + 0.05));
  }
  return found.length === 0 ? 0 : Math.min(...found);
});

const NOT_SERVED = { 'overview-done': 'Done items are not served yet.', 'overview-running': 'Running changes are not served yet.' } as const;
const CHIPS = ['overview-done', 'overview-running'] as const;

for (const theme of ['light', 'dark'] as const) {
  for (const width of [400, 1440]) {
    test(`AC10 C1 C5 C6 C7 served figures on the status line, ${theme} at ${width}px`, async ({ page }, info) => {
      await open(page, theme, width, { done: doneRows, running: runningRows });
      await expect(chip(page, 'overview-done')).toHaveText(/^Done:\s*3$/);
      await expect(chip(page, 'overview-running')).toHaveText(/^Running:\s*2$/);
      await expect(page.getByRole('region', { name: 'Work summary' })).toHaveCount(0);
      await expect(page.locator('[data-component="overview-done"], [data-component="overview-running"]')).toHaveCount(2);
      await expect(page.getByRole('status', { name: 'Runtime status' }).locator('[data-component]')).toHaveCount(0);
      // After the run facts, in reading order.
      const order = await line(page).evaluate(el => (el as HTMLElement).innerText.replace(/\s+/g, ' '));
      expect(order.search(/runs/)).toBeGreaterThan(-1);
      expect(order.indexOf('Done')).toBeGreaterThan(order.search(/runs/));
      expect(order.indexOf('Running', order.indexOf('Done'))).toBeGreaterThan(order.indexOf('Done'));
      for (const id of CHIPS) {
        const box = await chip(page, id).evaluate(el => {
          const r = el.getBoundingClientRect();
          return { left: r.left, right: r.right, height: r.height, cut: el.scrollWidth - el.clientWidth, view: innerWidth };
        });
        expect(box.height, id).toBeGreaterThan(0);
        expect(box.left, id).toBeGreaterThanOrEqual(0);
        expect(box.right, id).toBeLessThanOrEqual(box.view);
        expect(box.cut, id).toBeLessThanOrEqual(1);
        expect(await contrast(page, id), `${id} contrast`).toBeGreaterThanOrEqual(4.5);
      }
      await page.screenshot({ path: info.outputPath(`chips-${theme}-${width}.png`) });
      // The contrast reader is shown to see a failure, so a pass means something.
      await chip(page, 'overview-done').evaluate(el => el.querySelectorAll<HTMLElement>('*').forEach(n => { n.style.color = 'rgb(128,128,128)'; n.style.background = 'rgb(140,140,140)'; }));
      expect(await contrast(page, 'overview-done')).toBeLessThan(4.5);
    });

    test(`AC10 C2 C4 C5 C8 an unserved figure and its reason, ${theme} at ${width}px`, async ({ page }, info) => {
      await open(page, theme, width, {});
      for (const id of CHIPS) {
        await expect(chip(page, id)).toContainText('Not measured');
        expect(await chip(page, id).innerText()).not.toMatch(/\d/);
        expect(await contrast(page, id), `${id} contrast`).toBeGreaterThanOrEqual(4.5);
        const button = chip(page, id).getByRole('button');
        // A screen reader gets the reason from the name, without opening anything.
        await expect(button).toHaveAccessibleName(new RegExp(NOT_SERVED[id].replace('.', '\\.')));
        const tip = chip(page, id).getByRole('tooltip');
        await button.focus();
        await expect(tip).toContainText(NOT_SERVED[id]);
        const box = (await tip.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(width);
        await page.screenshot({ path: info.outputPath(`reason-${id}-${theme}-${width}.png`) });
        await page.keyboard.press('Escape');
        await expect(tip).toHaveCount(0);
        await button.blur();
        await button.hover();
        await expect(tip).toContainText(NOT_SERVED[id]);
        await page.mouse.move(0, 880);
        await expect(tip).toHaveCount(0);
      }
    });
  }
}

test.describe('touch', () => {
  test.use({ hasTouch: true });
  test('AC10 C2 a tap shows the reason', async ({ page }) => {
    await open(page, 'light', 400, {});
    for (const id of CHIPS) {
      await chip(page, id).getByRole('button').tap();
      await expect(chip(page, id).getByRole('tooltip')).toContainText(NOT_SERVED[id]);
    }
  });
});

for (const [name, given, reason] of [
  ['no rows', { done: [], running: [] }, /The read returned no rows\./],
  ['a failed read', { done: doneRows, running: runningRows, mode: 'failed' }, /This figure could not be read just now\./],
  ['a truncated read', { done: doneRows, running: runningRows, mode: 'truncated' }, /one page of a longer list/],
] as const) {
  test(`AC10 C4 ${name} shows Not measured with its reason, never a number`, async ({ page }) => {
    await open(page, 'light', 1440, given as Case);
    for (const id of CHIPS) {
      await expect(chip(page, id).getByRole('button')).toHaveAccessibleName(reason);
      await expect(chip(page, id).getByText('Not measured', { exact: true })).toBeVisible();
      await expect(chip(page, id).getByText(/^\s*\d+\s*$/)).toHaveCount(0);
    }
  });
}

test('AC10 C4 served rows with none running are a measured 0', async ({ page }) => {
  await open(page, 'light', 1440, { done: doneRows, running: idleRows });
  await expect(chip(page, 'overview-running')).toHaveText(/^Running:\s*0$/);
});

test('AC10 C3 choosing another time window changes neither figure', async ({ page }) => {
  await open(page, 'light', 1440, { done: doneRows, running: runningRows });
  const trigger = page.locator('.local-window-trigger');
  const runs = page.getByRole('status', { name: 'Runtime status' });
  const before = await runs.innerText();
  for (const [key, value] of [['w', 'last-7'], ['t', 'today'], ['a', 'all']] as const) {
    await page.locator('body').press(key);
    await expect(trigger).toHaveAttribute('data-window', value);
    // Control: the run count beside the chips does follow the window, so the window really changed.
    if (value === 'today') await expect(runs).not.toHaveText(before);
    await expect(chip(page, 'overview-done')).toHaveText(/^Done:\s*3$/);
    await expect(chip(page, 'overview-running')).toHaveText(/^Running:\s*2$/);
  }
});

const COUNTS = {
  'overview-done': 'Counts tickets the work ledger records as done. A merge alone does not count.',
  'overview-running': 'Counts merged changes whose newest reading says running.',
} as const;

for (const theme of ['light', 'dark'] as const) {
  for (const width of [400, 1440]) {
    for (const state of ['measured', 'not measured'] as const) {
      test(`AC15 D2 a ${state} chip says what it counts, ${theme} at ${width}px`, async ({ page }) => {
        await open(page, theme, width, state === 'measured' ? { done: doneRows, running: runningRows } : {});
        for (const id of CHIPS) {
          const button = chip(page, id).getByRole('button');
          await expect(button).toHaveCount(1);
          await expect(button).toHaveAccessibleName(new RegExp(COUNTS[id].replaceAll('.', '\\.')));
          const tip = chip(page, id).getByRole('tooltip');
          await button.focus();
          await expect(tip).toContainText(COUNTS[id]);
          const box = (await tip.boundingBox())!;
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(width);
          await page.keyboard.press('Escape');
          await button.blur();
          await button.hover();
          await expect(tip).toContainText(COUNTS[id]);
          await page.mouse.move(0, 880);
          await expect(tip).toHaveCount(0);
        }
      });
    }

    test(`AC15 D4 one space between label and figure, ${theme} at ${width}px`, async ({ page }) => {
      await open(page, theme, width, { done: doneRows, running: runningRows });
      for (const id of CHIPS) {
        const gap = await chip(page, id).evaluate(root => {
          const figure = root.querySelector('[data-part="figure"]')!;
          const label = figure.previousElementSibling!;
          const probe = document.createElement('canvas').getContext('2d')!;
          const style = getComputedStyle(figure);
          probe.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
          return { drawn: figure.getBoundingClientRect().left - label.getBoundingClientRect().right, space: probe.measureText(' ').width };
        });
        expect(gap.space, 'control: a space was measured').toBeGreaterThan(1);
        expect(gap.drawn, id).toBeGreaterThan(0);
        expect(gap.drawn, id).toBeLessThanOrEqual(gap.space * 1.5);
      }
    });

    test(`AC15 D3 the divider stands before the chips only on the run facts' line, ${theme} at ${width}px`, async ({ page }) => {
      await open(page, theme, width, { done: doneRows, running: runningRows });
      const read = () => line(page).evaluate(root => {
        const group = root.querySelector('.local-work-figures')!;
        const facts = [...root.querySelectorAll('.local-overview-status > .local-status-chip')].at(-1)!.getBoundingClientRect();
        const first = group.querySelector('.local-status-chip')!.getBoundingClientRect();
        const divider = root.querySelector('[data-part="divider"]');
        const box = divider?.getBoundingClientRect();
        return { sameLine: Math.abs(facts.top - first.top) < 4, drawn: !!box && box.width > 0 && box.height > 0,
          // clear of the chip's focus ring (2px, offset 2px)
          between: !!box && box.left - facts.right >= 8 && first.left - box.right >= 8 };
      });
      const now = await read();
      expect(now.sameLine, 'control: the layout this width was chosen for').toBe(width === 1440);
      expect(now.drawn).toBe(now.sameLine);
      if (now.sameLine) expect(now.between).toBe(true);
    });
  }

  test(`AC15 D1 Not measured is quieter than a figure and still readable, ${theme}`, async ({ page }) => {
    const look = (id: string) => chip(page, id).locator('[data-part="figure"]').evaluate(el => {
      const face = el.closest('.local-status-chip')!;
      return { weight: Number(getComputedStyle(el).fontWeight), ink: getComputedStyle(el).color, edge: getComputedStyle(face).borderTopStyle };
    });
    await open(page, theme, 1440, { done: doneRows, running: runningRows });
    const loud = await look('overview-done');
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await open(page, theme, 1440, {});
    for (const id of CHIPS) {
      const quiet = await look(id);
      expect(quiet.weight, `${id} weight`).toBeLessThan(loud.weight);
      expect(quiet.ink, `${id} ink`).not.toBe(loud.ink);
      expect(quiet.edge, `${id} edge`).toBe('dashed');
      expect(loud.edge).toBe('solid');
      expect(await contrast(page, id), `${id} contrast`).toBeGreaterThanOrEqual(4.5);
    }
  });
}

test.describe('touch, AC15', () => {
  test.use({ hasTouch: true });
  test('AC15 D2 a tap on a measured chip says what it counts', async ({ page }) => {
    await open(page, 'light', 400, { done: doneRows, running: runningRows });
    for (const id of CHIPS) {
      await chip(page, id).getByRole('button').tap();
      await expect(chip(page, id).getByRole('tooltip')).toContainText(COUNTS[id]);
    }
  });
});
