// OMN-25104: the Overview Running and Done figures count every served row, not the first page.
//
// done-items.v1 and floor-integration-rows.v1 answer a request without `since` with one page and, when more exist,
// the origin of an ascending walk in next_cursor. The loader followed that walk only for decisions.v1, so both
// figures read one truncated page and showed Not measured. Cases:
//   R1  a floor store of 600 rows is read as 600 distinct rows, complete
//   R2  a done store of 600 rows is read as 600 distinct rows, complete
//   R3  a walk page that fails leaves the read marked truncated (never presented as the whole store)
//   R4  a store that fits one page sends no since request
import { describe, expect, it } from 'vitest';
import type { ProjectionSnapshot, ProtocolSnapshotSource } from '@/data-source/protocol-snapshot-source';
import { DONE_TOPIC, FLOOR_INTEGRATION_ROWS_TOPIC, loadLocalPageConfig, loadLocalPageSnapshots } from '@/layout/local-page-loader';

const page = loadLocalPageConfig('overview');
const PAGE_SIZE = 500;

function store(topic: string, total: number, options: { failSince?: string } = {}) {
  const rows = Array.from({ length: total }, (_, index) => ({
    projection_cursor: index + 1, ticket: `OMN-${index + 1}`, state: index % 2 === 0 ? 'running' : 'merged',
  }));
  const sinces: string[] = [];
  const answer = (pageRows: unknown[], extra: Partial<ProjectionSnapshot>): ProjectionSnapshot => ({
    rows: pageRows, rowCount: pageRows.length, dataFreshness: 'fresh', latestEventAt: null, readAt: '2026-11-30T10:00:00Z', ...extra,
  });
  const source: ProtocolSnapshotSource = {
    async *readAll() { /* not used by the page loader */ },
    readSnapshot: async (read, params) => {
      if (read !== topic) return answer([], {});
      const since = params?.since;
      if (since === undefined) {
        const first = rows.slice(0, PAGE_SIZE);
        return total > PAGE_SIZE ? answer(first, { truncated: true, nextCursor: String(PAGE_SIZE) }) : answer(first, {});
      }
      sinces.push(since);
      if (since === options.failSince) throw new Error(`Projection ${read} failed: HTTP 503 Service Unavailable`);
      const after = rows.filter(row => row.projection_cursor > Number(since));
      const walked = after.slice(0, PAGE_SIZE);
      return after.length > PAGE_SIZE
        ? answer(walked, { truncated: true, nextCursor: String(walked[walked.length - 1]!.projection_cursor) })
        : answer(walked, { nextCursor: null });
    },
  };
  return { source, sinces };
}

async function readOf(topic: string, source: ProtocolSnapshotSource) {
  const snapshots = await loadLocalPageSnapshots(page, source, { mode: 'http', availableTopics: new Set([topic]) });
  return snapshots.find(snapshot => snapshot.topic === topic)!;
}

describe('OMN-25104: Running and Done reads walk every page', () => {
  it('R1: 600 floor rows read as 600 distinct rows, complete', async () => {
    const { source, sinces } = store(FLOOR_INTEGRATION_ROWS_TOPIC, 600);
    const read = await readOf(FLOOR_INTEGRATION_ROWS_TOPIC, source);
    expect(read.rows).toHaveLength(600);
    expect(new Set(read.rows.map(row => (row as { projection_cursor: number }).projection_cursor)).size).toBe(600);
    expect(read.truncated).toBeFalsy();
    expect(sinces).toEqual(['500']);
  });

  it('R2: 600 done rows read as 600 distinct rows, complete', async () => {
    const read = await readOf(DONE_TOPIC, store(DONE_TOPIC, 600).source);
    expect(read.rows).toHaveLength(600);
    expect(read.rowCount).toBe(600);
    expect(read.truncated).toBeFalsy();
  });

  it('R3: a failing walk page leaves the read truncated with the rows read so far', async () => {
    const read = await readOf(FLOOR_INTEGRATION_ROWS_TOPIC, store(FLOOR_INTEGRATION_ROWS_TOPIC, 600, { failSince: '500' }).source);
    expect(read.truncated).toBe(true);
    expect(read.rows).toHaveLength(500);
  });

  it('R4: a store of one page sends no since request', async () => {
    const { source, sinces } = store(DONE_TOPIC, 40);
    const read = await readOf(DONE_TOPIC, source);
    expect(read.rows).toHaveLength(40);
    expect(sinces).toEqual([]);
  });
});
