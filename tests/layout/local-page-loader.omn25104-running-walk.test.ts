// OMN-25104: the Overview Running and Done figures count every served row, not the first page.
//
// done-items.v1 and floor-integration-rows.v1 answer a request without `since` with one page and, when more exist,
// the origin of an ascending walk in next_cursor. The loader followed that walk only for decisions.v1, so both
// figures read one truncated page and showed Not measured. The rows here have the shape the projections serve
// (omnimarket node_projection_done_items and node_projection_floor_integration): done rows are keyed by `ticket`,
// floor rows by `key`, and neither carries projection_cursor, id or correlation_id. Cases:
//   R1  a floor store of 600 rows is read as 600 distinct rows, complete
//   R2  a done store of 600 rows is read as 600 distinct rows, complete
//   R3  a walk page that fails leaves the read marked truncated (never presented as the whole store)
//   R4  a store that fits one page sends no since request
//   R5  a row without its key column stops the walk and the read stays truncated
//   R6  a walk page whose cursor does not move stops the walk and the read stays truncated
//   R7  a row served on two pages is counted once
import { describe, expect, it } from 'vitest';
import type { ProjectionSnapshot, ProtocolSnapshotSource } from '@/data-source/protocol-snapshot-source';
import { DONE_TOPIC, FLOOR_INTEGRATION_ROWS_TOPIC, loadLocalPageConfig, loadLocalPageSnapshots } from '@/layout/local-page-loader';

const page = loadLocalPageConfig('overview');
const PAGE_SIZE = 500;

interface StoreOptions { failSince?: string; stuckSince?: string; unkeyedAt?: number; overlap?: number }

const keyColumnOf = (topic: string) => (topic === DONE_TOPIC ? 'ticket' : 'key');

function store(topic: string, total: number, options: StoreOptions = {}) {
  const column = keyColumnOf(topic);
  const id = (index: number) => `K${String(index + 1).padStart(6, '0')}`;
  const rows: Record<string, unknown>[] = Array.from({ length: total }, (_, index) => {
    const row: Record<string, unknown> = topic === DONE_TOPIC
      ? { ticket: id(index), done_at: '2026-11-30T09:00:00Z', lane: 'q-lane' }
      : { key: id(index), repository: 'omnimarket', state: index % 2 === 0 ? 'running' : 'merged' };
    if (options.unkeyedAt === index) delete row[column];
    return row;
  });
  const cursorOf = (row: Record<string, unknown>) => String(row[column] ?? '');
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
        return total > PAGE_SIZE ? answer(first, { truncated: true, nextCursor: id(PAGE_SIZE - 1) }) : answer(first, {});
      }
      sinces.push(since);
      if (since === options.failSince) throw new Error(`Projection ${read} failed: HTTP 503 Service Unavailable`);
      const start = rows.findIndex(row => cursorOf(row) > since) - (options.overlap ?? 0);
      const after = start < 0 ? [] : rows.slice(start);
      const walked = after.slice(0, PAGE_SIZE);
      if (since === options.stuckSince) return answer(walked, { truncated: true, nextCursor: since });
      return after.length > PAGE_SIZE
        ? answer(walked, { truncated: true, nextCursor: cursorOf(walked[walked.length - 1]!) })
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
    expect(new Set(read.rows.map(row => (row as { key: string }).key)).size).toBe(600);
    expect(read.truncated).toBeFalsy();
    expect(sinces).toEqual(['K000500']);
  });

  it('R2: 600 done rows read as 600 distinct rows, complete', async () => {
    const read = await readOf(DONE_TOPIC, store(DONE_TOPIC, 600).source);
    expect(read.rows).toHaveLength(600);
    expect(read.rowCount).toBe(600);
    expect(read.truncated).toBeFalsy();
  });

  it('R3: a failing walk page leaves the read truncated with the rows read so far', async () => {
    const read = await readOf(FLOOR_INTEGRATION_ROWS_TOPIC, store(FLOOR_INTEGRATION_ROWS_TOPIC, 600, { failSince: 'K000500' }).source);
    expect(read.truncated).toBe(true);
    expect(read.rows).toHaveLength(500);
  });

  it('R4: a store of one page sends no since request', async () => {
    const { source, sinces } = store(DONE_TOPIC, 40);
    const read = await readOf(DONE_TOPIC, source);
    expect(read.rows).toHaveLength(40);
    expect(sinces).toEqual([]);
  });

  it('R5: a row without its key column leaves the read truncated', async () => {
    const read = await readOf(DONE_TOPIC, store(DONE_TOPIC, 1200, { unkeyedAt: 700 }).source);
    expect(read.truncated).toBe(true);
  });

  it('R6: a walk page whose cursor does not move leaves the read truncated', async () => {
    const read = await readOf(FLOOR_INTEGRATION_ROWS_TOPIC, store(FLOOR_INTEGRATION_ROWS_TOPIC, 1200, { stuckSince: 'K000500' }).source);
    expect(read.truncated).toBe(true);
  });

  it('R7: a row served on two pages is counted once', async () => {
    const read = await readOf(DONE_TOPIC, store(DONE_TOPIC, 600, { overlap: 3 }).source);
    expect(read.rows).toHaveLength(600);
    expect(read.truncated).toBeFalsy();
  });
});
