// @vitest-environment jsdom
// OMN-27474 spec r5 AC11: the Runs card names how many runs exist, not only how many were returned.
// Failure modes written before the fix (each fails on aa1ff2d5):
//   F5 Runs reads "Latest 100 returned runs" while Overview reads 209: two totals and nothing joining them.
//   F6 the total is unknown, equal to the page, or smaller than the page (the summary lags the runs read): never
//      "100 of 90", never "of NaN", and a total equal to the page is all of them.
import { render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup } from '@testing-library/react';
import { RunsKpis } from './LocalDashboardPage';
import { meteringRunsTotal } from './local/runs-count';

const NOW = Date.parse('2026-12-18T12:00:00Z');
const rows = (n: number) => Array.from({ length: n }, (_, index) => ({
  correlation_id: `run-${index}`, written_at: new Date(NOW - index * 60_000).toISOString(), terminal_ok: 1, quality_gate_passed: 1,
}));
const text = () => document.body.textContent ?? '';
afterEach(cleanup);

describe('F5: the page names the window total', () => {
  it('100 returned of 209 reads "Latest 100 of 209 runs"', () => {
    render(<RunsKpis rows={rows(100)} now={NOW} complete={false} total={209} />);
    expect(text()).toContain('Latest 100 of 209 runs');
    expect(text()).not.toContain('returned runs');
  });
  it('groups thousands', () => {
    render(<RunsKpis rows={rows(100)} now={NOW} complete={false} total={1200} />);
    expect(text()).toContain('Latest 100 of 1,200 runs');
  });
});

describe('F6: totals that cannot be joined', () => {
  it('an unknown total reads "Latest 100 runs"', () => {
    render(<RunsKpis rows={rows(100)} now={NOW} complete={false} total={null} />);
    expect(text()).toContain('Latest 100 runs');
    expect(text()).not.toMatch(/of (NaN|null|undefined)/);
  });
  it('a total smaller than the page (summary lagging) reads "Latest 100 runs", never "100 of 90"', () => {
    render(<RunsKpis rows={rows(100)} now={NOW} complete={false} total={90} />);
    expect(text()).toContain('Latest 100 runs');
    expect(text()).not.toContain('100 of 90');
  });
  it('a total equal to the page is all of them', () => {
    render(<RunsKpis rows={rows(100)} now={NOW} complete={false} total={100} />);
    expect(text()).toContain('All 100 served runs');
  });
  it('a complete read stays "All N served runs" whatever the summary says', () => {
    render(<RunsKpis rows={rows(19)} now={NOW} complete total={25} />);
    expect(text()).toContain('All 19 served runs');
  });
});

describe('meteringRunsTotal: the all-time total from the metering summary rows', () => {
  it('reads runs_total from the all-time row', () => {
    expect(meteringRunsTotal([{ window_kind: 'day', runs_total: '7' }, { window_kind: 'all', runs_total: '209' }])).toBe(209);
  });
  for (const bad of [undefined, null, '', 'abc', '-3', '2.5']) {
    it(`a runs_total of ${JSON.stringify(bad)} is no total`, () => {
      expect(meteringRunsTotal([{ window_kind: 'all', runs_total: bad }])).toBeNull();
    });
  }
  it('no all-time row, no rows, or not a list is no total', () => {
    expect(meteringRunsTotal([{ window_kind: 'day', runs_total: '7' }])).toBeNull();
    expect(meteringRunsTotal([])).toBeNull();
    expect(meteringRunsTotal(null)).toBeNull();
  });
  it('zero is a total', () => {
    expect(meteringRunsTotal([{ window_kind: 'all', runs_total: 0 }])).toBe(0);
  });
});
