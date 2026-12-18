// OMN-27474 r6 AC25, review fixes (independent review of omnidash#574, 2026-12-18): reading the work-figures setting
// must never hold up or break a page load.
// Failure modes, each with a test below:
//   S1  the setting read never answers: done-items.v1 and floor-integration-rows.v1 wait on it, so the whole load
//       (Promise.all) never finishes
//   S2  a reader that throws synchronously rejects the load instead of keeping the local default (on)
import { describe, expect, it } from 'vitest';
import type { ProjectionSnapshot, ProtocolSnapshotSource } from '@/data-source/protocol-snapshot-source';
import type { LocalPageDocument } from '@/layout/local-page-loader';
import {
  DONE_TOPIC, FLOOR_INTEGRATION_ROWS_TOPIC, WORK_FIGURES_READ_TIMEOUT_MS, loadLocalPageConfig, loadLocalPageSnapshots,
} from '@/layout/local-page-loader';

const WORK_TOPICS = [DONE_TOPIC, FLOOR_INTEGRATION_ROWS_TOPIC];

function source() {
  const asked: string[] = [];
  const answer: ProjectionSnapshot = { rows: [], rowCount: 0, dataFreshness: 'fresh', latestEventAt: null, readAt: '2026-12-18T18:30:00Z' };
  const src: ProtocolSnapshotSource = {
    async *readAll() { /* not used by the page loader */ },
    readSnapshot: async (topic) => { asked.push(topic); return answer; },
  };
  return { src, asked };
}

const bound = (page: LocalPageDocument) =>
  new Set(page.components.flatMap(component => (component.data_bindings ?? []).map(binding => binding.projection_topic)));

async function loadOverview(workFigures: () => Promise<boolean>) {
  const page = loadLocalPageConfig('overview');
  const { src, asked } = source();
  await loadLocalPageSnapshots(page, src, { mode: 'http', availableTopics: bound(page), workFigures });
  return asked;
}

describe('OMN-27474 r6 AC25 review fixes: the setting read never holds up the load', () => {
  it('the time limit is short enough for a page load', () => {
    expect(WORK_FIGURES_READ_TIMEOUT_MS).toBeGreaterThan(0);
    expect(WORK_FIGURES_READ_TIMEOUT_MS).toBeLessThanOrEqual(3000);
  });

  it('S1: a setting read that never answers keeps the local default (on) and the load finishes', async () => {
    const started = Date.now();
    const asked = await loadOverview(() => new Promise<boolean>(() => { /* never answers */ }));
    expect(Date.now() - started).toBeLessThan(WORK_FIGURES_READ_TIMEOUT_MS + 2000);
    for (const topic of WORK_TOPICS) expect(asked).toContain(topic);
  }, WORK_FIGURES_READ_TIMEOUT_MS + 5000);

  it('S2: a reader that throws synchronously keeps the local default (on)', async () => {
    const asked = await loadOverview((() => { throw new Error('reader broke'); }) as () => Promise<boolean>);
    for (const topic of WORK_TOPICS) expect(asked).toContain(topic);
  });
});
