// OMN-27817 AC2: the experiments test proves Overview and Usage exclude experiment records by asserting that the page
// HTML lacks each experiment id's first eight characters. Chart positions are decimals (left: 27.333333333333332%),
// so an all-digit prefix can match the markup with no experiment on the page. Each prefix therefore needs a letter.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SOURCE = path.resolve(process.cwd(), 'src/pages/LocalDashboardPage.experiments.test.tsx');

describe('experiment ids in the experiments test', () => {
  it('cannot be mistaken for a decimal chart position', () => {
    const ids = [...readFileSync(SOURCE, 'utf8').matchAll(/^const EXP_\w+ = '([0-9a-f-]{36})';$/gm)].map((m) => m[1]);
    expect(ids).toHaveLength(2);
    for (const id of ids) expect(id.slice(0, 8)).toMatch(/[a-f]/);
  });
});
