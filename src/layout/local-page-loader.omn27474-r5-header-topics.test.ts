// OMN-27474 spec r5 AC11: the Runs header's all-time total is read by the page loader as a header topic, so it gets the
// same tenant, deadline and typed failure as every other read, and no panel draws it.
// Failure modes: H1 the loader ignores a header topic (the total never arrives); H2 a page that names no header topic
// reads it anyway (an extra request on every page); H3 a header topic the runtime does not serve is a crash rather than
// a typed not-served snapshot.
import { describe, expect, it } from 'vitest';
import { loadLocalPageConfig, loadLocalPageSnapshots } from '@/layout/local-page-loader';
import type { ProtocolSnapshotSource } from '@/data-source/protocol-snapshot-source';

const METERING = 'onex.snapshot.projection.metering-summary.v1';
const page = loadLocalPageConfig('runs');
const bound = new Set(page.components.flatMap(c => (c.data_bindings ?? []).map(b => b.projection_topic)));

function source(read: string[]): ProtocolSnapshotSource {
  return {
    async *readAll() { /* unused */ },
    async readSnapshot(topic) {
      read.push(topic);
      const rows = topic === METERING ? [{ window_kind: 'all', runs_total: 209 }] : [];
      return { rows, rowCount: rows.length, dataFreshness: 'fresh', latestEventAt: null, readAt: '2026-12-18T12:00:00Z' };
    },
  };
}

describe('header topics', () => {
  it('guard: the Runs page binds no metering summary of its own', () => {
    expect(bound.has(METERING)).toBe(false);
  });
  it('H1: a header topic is read and returned with its rows', async () => {
    const read: string[] = [];
    const snapshots = await loadLocalPageSnapshots(page, source(read), {
      mode: 'http', availableTopics: new Set([...bound, METERING]), headerTopics: [METERING], decisionsWalk: { maxPages: 0 },
    });
    expect(read).toContain(METERING);
    expect(snapshots.find(s => s.topic === METERING)?.rows).toEqual([{ window_kind: 'all', runs_total: 209 }]);
  });
  it('H2: without a header topic it is not read', async () => {
    const read: string[] = [];
    await loadLocalPageSnapshots(page, source(read), {
      mode: 'http', availableTopics: new Set([...bound, METERING]), decisionsWalk: { maxPages: 0 },
    });
    expect(read).not.toContain(METERING);
  });
  it('H3: a header topic the runtime does not serve is a typed not-served snapshot', async () => {
    const read: string[] = [];
    const snapshots = await loadLocalPageSnapshots(page, source(read), {
      mode: 'http', availableTopics: bound, headerTopics: [METERING], decisionsWalk: { maxPages: 0 },
    });
    expect(read).not.toContain(METERING);
    expect(snapshots.find(s => s.topic === METERING)?.failure?.kind).toBe('not-served');
  });
});
