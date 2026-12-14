// @vitest-environment jsdom
// OMN-27474 AC3: two runs with different correlation ids show two different ids on the Runs page, in run details and in
// the JSON export. UUIDv7 ids minted close together share their leading 8 characters (the timestamp), so a head-and-tail
// shortening that keeps 8 head and 4 tail characters made recorded runs look identical.
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Router } from 'wouter';
import { RunRef } from '@/pages/local/page-shared';
import { runsToJson } from '@/pages/local/runs-sort-export';

const A = '019b1c2e-7a10-7c3d-8e41-5f6a7b8c11aa';
const B = '019b1c2e-7a10-7c3d-8e41-9d2e4c6f11aa';
afterEach(cleanup);
const shown = (id: string) => render(<Router><RunRef id={id} short /></Router>).container.textContent;

describe('OMN-27474 AC3 distinct correlation ids', () => {
  it('renders two different short ids for two runs minted together', () => {
    expect(shown(A)).not.toBe(shown(B));
  });
  it('keeps the whole id in the link title (run details)', () => {
    const { container } = render(<Router><RunRef id={A} short /></Router>);
    expect(container.querySelector('a')?.getAttribute('title')).toBe(A);
  });
  it('exports both ids whole and distinct', () => {
    const exported = JSON.parse(runsToJson([{ correlation_id: A }, { correlation_id: B }])) as Array<{ correlation_id: string }>;
    expect(exported.map(r => r.correlation_id)).toEqual([A, B]);
    expect(new Set(exported.map(r => r.correlation_id)).size).toBe(2);
  });
});
