// @vitest-environment jsdom
// OMN-25103 AC2/AC3 (card logic): the Running card figure is the count of served floor-integration-rows.v1 rows marked running,
// and a failed or empty read shows Not measured with the reason, never 0. Drafted through onex delegate run 930765b7.
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ServedCountCard, type ServedRows, runningRowsCount } from '@/pages/local/served-count-card';

afterEach(cleanup);

function card(rows: ServedRows, failure: { reason: string } | null = null) {
  return render(<ServedCountCard label="Running" rows={rows} failure={failure} count={runningRowsCount(rows)} />).container;
}

describe('OMN-25103 Running figure from floor-integration-rows.v1', () => {
  it('running_figure_from_served_projection counts only rows marked running', () => {
    const container = card([
      { key: 'omnimarket#1', state: 'running' },
      { key: 'omnimarket#2', state: 'merged' },
      { key: 'omnibase_infra#3', state: 'running' },
      { key: 'omnidash#4', state: 'unintegrated' },
    ]);
    expect(container.querySelector('[data-part="figure"]')?.textContent).toBe('2');
  });

  it('running_figure_from_served_projection served rows with none running are a measured 0', () => {
    const container = card([{ key: 'omnimarket#1', state: 'merged' }, { key: 'omnimarket#2', state: 'merged' }]);
    const figure = container.querySelector('[data-part="figure"]');
    expect(figure?.textContent).toBe('0');
    expect(figure?.getAttribute('data-measured')).toBe('true');
  });

  it('running_figure_unavailable failed read', () => {
    const container = card([], { reason: 'projection_unavailable' });
    expect(container.querySelector('[data-part="figure"]')?.textContent).toBe('Not measured');
    // OMN-27474 spec r5 AC13: the customer reads one plain sentence; the code is developer detail.
    expect(container.querySelector('[data-part="reason"]')?.textContent).toBe('This figure could not be read just now.');
    expect(container.textContent).not.toContain('projection_unavailable');
  });

  it('running_figure_unavailable empty read', () => {
    const container = card([]);
    expect(runningRowsCount([])).toBeNull();
    expect(container.querySelector('[data-part="figure"]')?.textContent).toBe('Not measured');
    expect(container.querySelector('[data-part="reason"]')?.textContent).toContain('no rows');
  });

  it('running_figure_unavailable row without state', () => {
    const cases: ServedRows[] = [
      [{ key: 'omnimarket#1', state: 'running' }, { key: 'omnimarket#2' }],
      [{ key: 'omnimarket#1', state: 'running' }, { key: 'omnimarket#2', state: '  ' }],
      [{ key: 'omnimarket#1', state: 'running' }, { key: 'omnimarket#2', state: '' }],
    ];
    for (const rows of cases) {
      const container = card(rows);
      expect(runningRowsCount(rows)).toBeNull();
      expect(container.querySelector('[data-part="figure"]')?.textContent).toBe('Not measured');
      expect(container.querySelector('[data-part="reason"]')?.textContent).toContain('missing the field');
      cleanup();
    }
  });
});
