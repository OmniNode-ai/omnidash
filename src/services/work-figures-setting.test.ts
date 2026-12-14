import { describe, expect, it } from 'vitest';
import { readWorkFiguresVisible } from './work-figures-setting';

const answer = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe('OMN-26044 readWorkFiguresVisible', () => {
  it('returns the served boolean', async () => {
    expect(await readWorkFiguresVisible('', answer({ visible: true }))).toBe(true);
    expect(await readWorkFiguresVisible('', answer({ visible: false }))).toBe(false);
  });
  it('is null, never a throw, when the server errors, answers HTML or is unreachable', async () => {
    expect(await readWorkFiguresVisible('', answer({}, 500))).toBeNull();
    expect(await readWorkFiguresVisible('', answer({ visible: 'yes' }))).toBeNull();
    expect(await readWorkFiguresVisible('', (async () => { throw new Error('down'); }) as unknown as typeof fetch)).toBeNull();
  });
});
