// @vitest-environment jsdom
// OMN-28754: a finished coding run whose request named no tests reads "Not tested" on Runs, with the reason in one
// sentence. The served list gives the reason as the whole text of the run's quality_gate_detail.
//
// Failure modes, each with a test below:
//   S1  an untested run still reads Not recorded;
//   S2  another run without a verdict reads Not tested (other text, other task type, unfinished, a prefix match);
//   S3  a failed run, or one that never reached a model, is relabelled by the text;
//   F1  a filter, a count, the week bar or the address does not know the word, or counts the run as passed or failed;
//   D1  the dialog shows a failure, a cause (a structured one included) or no sentence.
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('echarts-for-react/lib/core', () => ({ default: () => <div data-testid="served-chart" /> }));

import { RecentRunsTable, RunsTable } from './LocalDashboardPage';
import { causeOf, causeTextOf, displayCauseOf, failureDetailOf, statusOf } from '@/pages/local/page-shared';
import { readRunsSearch, writeRunsSearch } from '@/navigation/runs-url-state';
import { chooseDropdown, dropdownValue } from '../../tests/test-utils/dropdown';

// Spelled here on its own, as the feed declares it, so a changed constant in the page turns these red.
const REASON = 'UNTESTED: passes_existing_tests: the request named no tests, so the code answer was decided by its contract '
  + 'checks alone and was not run; name tests to have it graded on them';
const SENTENCE = 'The code came back, but the request named no tests, so nobody checked it.';
const NOW = Date.parse('2026-10-04T07:00:00Z');

function decision(id: string, minute: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const at = `2026-10-04T06:${String(minute).padStart(2, '0')}:00Z`;
  return {
    correlation_id: id, written_at: at, created_at: at, model_name: 'model-a', quality_gate_passed: true,
    quality_gate_detail: 'completed', terminal_ok: true, task_type: 'code_generation', latency_ms: 813,
    tokens_input: 162, tokens_output: 52, backend_id: 'local-coder', host: 'lab-host', ...extra,
  };
}
const untested = (id: string, minute: number, extra: Record<string, unknown> = {}) =>
  decision(id, minute, { quality_gate_passed: null, quality_gate_detail: REASON, ...extra });

const MIXED = [
  decision('run-passed', 10),
  decision('run-failed', 20, { quality_gate_passed: false, quality_gate_detail: 'MALFORMED: invalid syntax' }),
  untested('run-untested', 30),
  untested('run-sqlite', 35, { terminal_ok: 1 }),
  decision('run-unrecorded', 40, { quality_gate_passed: null }),
  decision('run-ungraded', 50, {
    quality_gate_passed: null, terminal_ok: false, terminal_failure_cause: 'auth_failed', quality_gate_detail: REASON,
  }),
];

const rows = () => within(screen.getByRole('table')).queryAllByRole('row').slice(1);
const rowIds = () => rows().map(row => row.querySelector('td')?.textContent ?? '').sort();
const rowOf = (id: string) => rows().find(row => row.querySelector('td')?.textContent === id)!;
const pillOf = (row: HTMLElement) => row.querySelector('.local-run-pill')!;

beforeEach(() => { window.history.replaceState(null, '', '/runs'); });

describe('untested run status', () => {
  it('S1: a finished coding run with the declared reason reads Not tested, from Postgres and from SQLite', () => {
    render(<RunsTable now={NOW} decisions={[untested('run-a', 10), untested('run-b', 20, { terminal_ok: 1 })]} sessions={[]} />);
    expect(rows().map(row => pillOf(row).textContent)).toEqual(['Not tested', 'Not tested']);
    for (const row of rows()) expect(pillOf(row).getAttribute('data-outcome')).toBe('Not tested');
  });

  it.each([
    ['the detail is completed', { quality_gate_detail: 'completed' }],
    ['no detail is served', { quality_gate_detail: null }],
    ['another undetermined reason', { quality_gate_detail: 'UNTESTED: other reason' }],
    ['a named test that never ran', { quality_gate_detail: 'not_run: the named test did not run' }],
    ['text that only starts with the reason', { quality_gate_detail: `${REASON}.` }],
    ['only the start of the reason', { quality_gate_detail: REASON.slice(0, -1) }],
    ['outside text marked as reported', { quality_gate_detail: `reported: ${REASON}` }],
    ['the end of the run is not served', { terminal_ok: null }],
    ['a gate that is not served', { quality_gate_passed: undefined }],
    ['a malformed gate', { quality_gate_passed: 'null' }],
    ['a document run', { task_type: 'document' }],
    ['a missing task type', { task_type: undefined }],
    ['an unknown task type', { task_type: 'unknown' }],
  ])('S2: with no verdict and %s it reads Not recorded', (_name, extra) => {
    expect(statusOf(untested('run-a', 10, extra))).toBe('Not recorded');
  });

  it('S2, S3: a verdict, a failure and a run that reached no model keep their own word, with the text beside them', () => {
    expect(statusOf(untested('a', 1, { quality_gate_passed: true }))).toBe('passed');
    expect(statusOf(untested('a', 1, { quality_gate_passed: 0 }))).toBe('failed');
    expect(statusOf(untested('a', 1, { terminal_ok: false }))).toBe('failed');
    expect(statusOf(untested('a', 1, { terminal_ok: 0, quality_gate_passed: true, terminal_failure_cause: 'provider_error' }))).toBe('failed');
    expect(statusOf(untested('a', 1, { terminal_ok: false, terminal_failure_cause: 'refused_before_dispatch' }))).toBe('Not graded');
    expect(statusOf(undefined)).toBe('Not recorded');
  });

  it('S3: a failed run keeps its own detail as its cause', () => {
    const failed = untested('a', 1, { terminal_ok: false, quality_gate_passed: true, quality_gate_detail: 'provider timeout after 30s' });
    expect(causeTextOf(failed)).toBe('provider timeout after 30s');
  });

  it('S1, S2: an older cached row without the reason stays Not recorded beside a newer one with it', () => {
    render(<RunsTable now={NOW} decisions={[decision('run-old', 10, { quality_gate_passed: null }), untested('run-new', 20)]} sessions={[]} />);
    expect(pillOf(rowOf('run-old')).textContent).toBe('Not recorded');
    expect(pillOf(rowOf('run-new')).textContent).toBe('Not tested');
  });
});

describe('untested run filters and counts', () => {
  it.each([
    ['Not tested', ['run-sqlite', 'run-untested']],
    ['passed', ['run-passed']],
    ['failed', ['run-failed']],
    ['Not recorded', ['run-unrecorded']],
  ])('F1: the Runs status filter %s lists only its own rows', (value, expected) => {
    render(<RunsTable now={NOW} decisions={MIXED} sessions={[]} />);
    chooseDropdown('Status', value);
    expect(dropdownValue('Status')).toBe(value);
    expect(rowIds()).toEqual(expected);
  });

  it.each([
    ['status=Not+tested', ['run-sqlite', 'run-untested']],
    ['status=Not+recorded', ['run-unrecorded']],
    ['status=Not%20tested', ['run-sqlite', 'run-untested']],
    ['status=failed', ['run-failed']],
  ])('F1: the address ?%s opens its own rows', (query, expected) => {
    window.history.replaceState(null, '', `/runs?${query}`);
    render(<RunsTable now={NOW} decisions={MIXED} sessions={[]} syncUrl />);
    expect(rowIds()).toEqual(expected);
  });

  it('F1: the chosen word is written to the address and read back', () => {
    const view = { ...readRunsSearch(''), status: 'Not tested' };
    expect(readRunsSearch(writeRunsSearch('', view)).status).toBe('Not tested');
  });

  it('F1: the Overview filter counts and lists untested runs apart, and the counts add up to the total', () => {
    const runs = [MIXED[0]!, MIXED[1]!, MIXED[2]!, MIXED[3]!];
    render(<RecentRunsTable now={NOW} decisions={runs} sessions={[]} />);
    const group = screen.getByRole('group', { name: 'Filter runs by result' });
    const buttons = () => within(group).getAllByRole('button').map(button => button.textContent);
    expect(buttons()).toEqual(['All 4', 'Passed 1', 'Failed 1', 'Not tested 2']);
    fireEvent.click(within(group).getByRole('button', { name: /^Not tested/ }));
    expect(rows()).toHaveLength(2);
    expect(rows().map(row => pillOf(row).textContent)).toEqual(['Not tested', 'Not tested']);
    fireEvent.click(within(group).getByRole('button', { name: /^Failed/ }));
    expect(rows()).toHaveLength(1);
    expect(pillOf(rows()[0]!).textContent).toBe('failed');
  });

  it('F1: with no untested run the Overview filter is as it was', () => {
    render(<RecentRunsTable now={NOW} decisions={[MIXED[0]!, MIXED[1]!]} sessions={[]} />);
    const group = screen.getByRole('group', { name: 'Filter runs by result' });
    expect(within(group).getAllByRole('button').map(button => button.textContent)).toEqual(['All 2', 'Passed 1', 'Failed 1']);
  });

  it('F1: the week bar and the chosen day count untested runs apart, and the four numbers add to the total', () => {
    window.history.replaceState(null, '', '/runs?day=2026-10-04&runchart=week');
    render(<RunsTable now={NOW} decisions={MIXED} sessions={[]} syncUrl />);
    const summary = '6 runs · 1 passed · 1 failed · 2 not tested · 2 not graded or not recorded';
    const day = screen.getByRole('group', { name: `Today 2026-10-04 · ${summary}` });
    expect(day.querySelector('small')?.textContent).toBe('1 passed · 1 failed · 2 not tested');
    const bars = [...day.querySelectorAll<HTMLElement>('.local-runs-week-bar > i')];
    expect(bars.map(bar => bar.style.flexGrow)).toEqual(['1', '1', '2', '2']);
    expect(screen.getByText(`${summary} for 2026-10-04`)).toBeTruthy();
  });
});

describe('untested run dialog', () => {
  function open(row: Record<string, unknown>): HTMLElement {
    render(<RunsTable now={NOW} decisions={[row]} sessions={[]} />);
    fireEvent.click(rows()[0]!);
    return screen.getByRole('dialog');
  }

  it.each([
    ['no structured cause', {}],
    ['a structured cause beside the text', { terminal_failure_cause: 'provider_error' }],
    ['a structured cause that is not text', { terminal_failure_cause: { code: 'x' } }],
  ])('D1: with %s it says the one sentence, neutral, with no cause', (_name, extra) => {
    const dialog = open(untested('run-a', 10, extra));
    expect(within(dialog).getAllByText(SENTENCE)).toHaveLength(1);
    expect(pillOf(dialog).textContent).toBe('Not tested');
    expect(dialog.querySelector('[data-field-tone="failures"]')).toBeNull();
    expect(dialog.querySelector('[data-failure-cause]')).toBeNull();
    expect(within(dialog).queryByText('Cause')).toBeNull();
    expect(dialog.textContent).not.toContain('UNTESTED');
  });

  it('D1: its cause answers none before a structured cause is read', () => {
    const row = untested('run-a', 10, { terminal_failure_cause: 'provider_error' });
    expect([causeOf(row), displayCauseOf(row), causeTextOf(row)]).toEqual(['none', 'none', 'none']);
    // No reader takes the text for a failure detail.
    expect(failureDetailOf(row)).toBeNull();
  });

  it('D1: a run with no recorded verdict keeps its cause card and shows no sentence', () => {
    const dialog = open(decision('run-a', 10, { quality_gate_passed: null }));
    expect(within(dialog).queryByText(SENTENCE)).toBeNull();
    expect(within(dialog).getByText('Cause')).toBeTruthy();
  });
});
