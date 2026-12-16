// @vitest-environment jsdom
/**
 * OMN-26690 AC3, the Ended with Claude column of the delegation-quality section; failure modes each test catches:
 * E1 a week that has a hand-back row still reads copy.not_measured, or a number that differs from the exposure;
 * E2 a week with runs and no hand-back reads copy.not_measured instead of a measured 0%, or a week with no runs reads 0%;
 * E3 a filter does not change the figure;
 * E4 cells that carry no ended_with_claude field (a server older than OMN-26690) read a number instead of copy.not_measured;
 * E5 a completely empty exposure (no rows, or one row with an empty cells list) reads copy.not_measured instead of copy.no_runs.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { formatShare } from '@/theme/format';
// the fixture lives under tests/ because recorded model ids are not page code
import recorded from '../../fixtures/omn26623/quality-weekly.recorded.json';
import copy from '@/pages/local/delegation-quality.config.json';
import { DelegationQualitySection, type QualityCell } from '@/pages/local/delegation-quality';
import { modelOrUnknown } from '@/pages/local/page-shared';

afterEach(cleanup);

const NOW = Date.UTC(2026, 10, 26, 12);

// The recorded exposure predates the third figure. The measured copy gives each cell that moved down the
// chain one hand-back (never more than its runs), so some weeks hold hand-backs and some hold none.
const CELLS: QualityCell[] = (recorded.rows[0].cells as QualityCell[]).map((cell) => ({
  ...cell,
  ended_with_claude: Math.min(cell.moved_down_chain, 1, cell.runs),
  ended_with_claude_rate: cell.runs === 0 ? null : Math.min(cell.moved_down_chain, 1, cell.runs) / cell.runs,
}));
const MEASURED_ROWS = [{ ...recorded.rows[0], cells: CELLS }];
const OLD_ROWS = recorded.rows;

const WEEKS = ['2026-W48', '2026-W47', '2026-W46', '2026-W45', '2026-W44', '2026-W43', '2026-W42', '2026-W41'];

function direct(week: string, taskType = '', model = '') {
  let runs = 0;
  let ended = 0;
  for (const cell of CELLS) {
    if (cell.iso_week !== week) continue;
    if (taskType && cell.task_type !== taskType) continue;
    if (model && cell.model_id !== model) continue;
    runs += cell.runs;
    ended += cell.ended_with_claude ?? 0;
  }
  return { runs, ended };
}

function returned(week: string): string {
  const element = document.querySelector<HTMLTableCellElement>(
    `tr[data-week="${week}"] td[data-figure="returned"]`,
  );
  expect(element).not.toBeNull();
  return element!.textContent ?? '';
}

function choose(label: string, option: string) {
  fireEvent.click(screen.getByRole('button', { name: new RegExp('^' + label + ':') }));
  fireEvent.click(screen.getByRole('option', { name: option }));
}

describe('OMN-26690 ended with Claude column', () => {
  it("E1 'a week with a hand-back reads the exposure's share, not Not measured'", () => {
    render(<DelegationQualitySection rows={MEASURED_ROWS} now={NOW} />);
    const withHandBack = WEEKS.filter((week) => direct(week).ended > 0);
    expect(withHandBack.length).toBeGreaterThan(0);
    for (const week of withHandBack) {
      const figures = direct(week);
      expect(returned(week)).toBe(formatShare(figures.ended / figures.runs));
      expect(returned(week)).not.toBe(copy.not_measured);
    }
  });

  it("E2 'a week with runs and no hand-back reads a measured share, a week with no runs reads no runs'", () => {
    render(<DelegationQualitySection rows={MEASURED_ROWS} now={NOW} />);
    const noHandBack = WEEKS.filter((week) => direct(week).runs > 0 && direct(week).ended === 0);
    expect(noHandBack.length).toBeGreaterThan(0);
    for (const week of noHandBack) expect(returned(week)).toBe(formatShare(0));
    const empty = WEEKS.filter((week) => direct(week).runs === 0);
    expect(empty).toContain('2026-W45');
    for (const week of empty) {
      expect(returned(week)).toBe(copy.no_runs);
      expect(returned(week)).not.toContain('%');
    }
  });

  it("E3 'the filters change the figure'", () => {
    render(<DelegationQualitySection rows={MEASURED_ROWS} now={NOW} />);
    const week = WEEKS.find((candidate) => {
      const types = new Set(
        CELLS.filter((cell) => cell.iso_week === candidate && cell.runs > 0).map((cell) => cell.task_type),
      );
      return types.size > 1 && direct(candidate).ended > 0;
    });
    expect(week).toBeDefined();
    const taskType = CELLS.filter((cell) => cell.iso_week === week && cell.runs > 0)
      .map((cell) => cell.task_type as string)
      .find((type) => {
        const figures = direct(week as string, type);
        const all = direct(week as string);
        return figures.runs > 0 && figures.ended / figures.runs !== all.ended / all.runs;
      });
    expect(taskType).toBeDefined();
    choose(copy.task_type_label, taskType as string);
    const figures = direct(week as string, taskType);
    expect(returned(week as string)).toBe(formatShare(figures.ended / figures.runs));
    choose(copy.task_type_label, copy.all_option);
    const model = CELLS.find((cell) => cell.iso_week === week && cell.runs > 0 && cell.model_id)?.model_id as string;
    choose(copy.model_label, modelOrUnknown(model));
    const byModel = direct(week as string, '', model);
    expect(returned(week as string)).toBe(formatShare(byModel.ended / byModel.runs));
  });

  it("E4 'cells with no ended_with_claude field keep reading Not measured'", () => {
    render(<DelegationQualitySection rows={OLD_ROWS} now={NOW} />);
    for (const week of WEEKS) expect(returned(week)).toBe(copy.not_measured);
  });

  it("E5 'a completely empty exposure reads no runs in every week, never Not measured'", () => {
    const empties = [[], [{ tenant_id: recorded.rows[0].tenant_id, cells: [], total_runs: 0 }]];
    for (const rows of empties) {
      render(<DelegationQualitySection rows={rows} now={NOW} />);
      for (const week of WEEKS) {
        expect(returned(week)).toBe(copy.no_runs);
        expect(returned(week)).not.toContain('%');
      }
      cleanup();
    }
  });
});
