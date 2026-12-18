// OMN-27474 r6 AC25: the hosted dashboard never asks for the Running and Done feeds while the work-figures setting is
// off. Those two feeds are internal tables with no tenant column, so on dev.dash every Overview load logged two HTTP
// 500s for figures the page then hid (read 2026-12-18 ~15:45Z). The setting rule stays the one WorkFiguresGate uses:
// off means no read, on means read, an unreadable setting keeps the local default (on).
// Failure modes, each with a test below:
//   W1  setting off: done-items.v1 or floor-integration-rows.v1 is still requested
//   W2  setting off: the unread Running/Done snapshot carries a failure, so the page shows an error notice
//   W3  setting off: another Overview topic stops being read along with them
//   W4  setting on, unreadable, or no reader given (the local dashboard): the two feeds are no longer read
//   W5  the setting is read once per load, not once per topic or per walked page
import { describe, expect, it } from 'vitest';
import type { ProjectionSnapshot, ProtocolSnapshotSource } from '@/data-source/protocol-snapshot-source';
import type { LocalPageDocument } from '@/layout/local-page-loader';
import { DONE_TOPIC, FLOOR_INTEGRATION_ROWS_TOPIC, loadLocalPageConfig, loadLocalPageSnapshots } from '@/layout/local-page-loader';

const WORK_TOPICS = [DONE_TOPIC, FLOOR_INTEGRATION_ROWS_TOPIC];

function source() {
  const asked: string[] = [];
  const answer: ProjectionSnapshot = { rows: [], rowCount: 0, dataFreshness: 'fresh', latestEventAt: null, readAt: '2026-12-18T16:00:00Z' };
  const src: ProtocolSnapshotSource = {
    async *readAll() { /* not used by the page loader */ },
    readSnapshot: async (topic) => { asked.push(topic); return answer; },
  };
  return { src, asked };
}

const bound = (page: LocalPageDocument) =>
  new Set(page.components.flatMap(component => (component.data_bindings ?? []).map(binding => binding.projection_topic)));

async function loadOverview(workFigures?: () => Promise<boolean>) {
  const page = loadLocalPageConfig('overview');
  const { src, asked } = source();
  const snapshots = await loadLocalPageSnapshots(page, src, {
    mode: 'http',
    availableTopics: bound(page),
    ...(workFigures === undefined ? {} : { workFigures }),
  });
  return { page, asked, snapshots };
}

describe('OMN-27474 r6 AC25: Running and Done are not read while the work figures are off', () => {
  it('the Overview binds both feeds, so the test exercises them (positive control)', () => {
    const topics = bound(loadLocalPageConfig('overview'));
    for (const topic of WORK_TOPICS) expect(topics.has(topic)).toBe(true);
  });

  it('W1/W2: setting off sends no request for either feed, and their snapshots carry no failure', async () => {
    const { asked, snapshots } = await loadOverview(async () => false);
    for (const topic of WORK_TOPICS) {
      expect(asked).not.toContain(topic);
      const snapshot = snapshots.find(s => s.topic === topic);
      expect(snapshot?.failure).toBeUndefined();
      expect(snapshot?.rows).toEqual([]);
    }
  });

  it('W3: setting off still reads every other Overview topic', async () => {
    const { page, asked } = await loadOverview(async () => false);
    const others = [...bound(page)].filter(topic => !WORK_TOPICS.includes(topic));
    expect(others.length).toBeGreaterThan(0);
    for (const topic of others) expect(asked).toContain(topic);
  });

  it('W4: setting on, an unreadable setting, and no reader at all each read both feeds', async () => {
    for (const reader of [async () => true, async () => { throw new Error('settings unreadable'); }, undefined]) {
      const { asked } = await loadOverview(reader);
      for (const topic of WORK_TOPICS) expect(asked).toContain(topic);
    }
  });

  it('W5: the setting is read once per load', async () => {
    let reads = 0;
    await loadOverview(async () => { reads += 1; return false; });
    expect(reads).toBe(1);
  });
});
