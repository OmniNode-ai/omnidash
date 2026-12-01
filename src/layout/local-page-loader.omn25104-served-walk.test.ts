// OMN-25104: the Overview Running and Done figures count every served row, not one page of a longer list.
// floor-integration-rows.v1 answers a first page with truncated and next_cursor when more rows exist; the loader
// follows each `since` page (as it does for decisions.v1) so the figure counts the whole list.
import { describe, expect, it } from 'vitest';
import type { ProjectionSnapshot, ProtocolSnapshotSource } from '../data-source/protocol-snapshot-source';
import { DONE_TOPIC, FLOOR_INTEGRATION_TOPIC, loadLocalPageConfig, loadLocalPageSnapshots } from './local-page-loader';
import { runningRowsCount } from '../pages/local/served-count-card';

const FLOOR_TOPIC = FLOOR_INTEGRATION_TOPIC;
const page = loadLocalPageConfig('overview');
const PAGE = 100;

function store(topic: string, total: number, rowOf: (index: number) => Record<string, unknown>, options: { failSince?: string } = {}) {
  const rows = Array.from({ length: total }, (_, index) => rowOf(index));
  const sinces: string[] = [];
  const answer = (pageRows: unknown[], extra: Partial<ProjectionSnapshot>): ProjectionSnapshot => ({
    rows: pageRows, rowCount: pageRows.length, dataFreshness: 'fresh', latestEventAt: null, readAt: '2026-11-30T10:00:00Z', ...extra,
  });
  const source: ProtocolSnapshotSource = {
    async *readAll() { /* not used */ },
    readSnapshot: async (read, params) => {
      if (read !== topic) return answer([], {});
      const from = params?.since === undefined ? 0 : Number(params.since);
      if (params?.since !== undefined) sinces.push(params.since);
      if (params?.since === options.failSince) throw new Error(`Projection ${read} failed: HTTP 503 Service Unavailable`);
      const slice = rows.slice(from, from + PAGE);
      return from + PAGE < total ? answer(slice, { truncated: true, nextCursor: String(from + PAGE) }) : answer(slice, { nextCursor: null });
    },
  };
  return { source, sinces };
}

async function read(topic: string, source: ProtocolSnapshotSource) {
  const snapshots = await loadLocalPageSnapshots(page, source, { mode: 'http', availableTopics: new Set([topic]) });
  return snapshots.find(snapshot => snapshot.topic === topic)!;
}

const floorRow = (index: number) => ({ key: `OmniNode-ai/omnimarket#${index}`, state: index % 4 === 0 ? 'running' : 'merged' });

describe('OMN-25104: served counts follow every page', () => {
  it('running_figure_follows_every_page: 250 floor rows over three pages read as 250 rows and 63 running', async () => {
    const { source, sinces } = store(FLOOR_TOPIC, 250, floorRow);
    const snapshot = await read(FLOOR_TOPIC, source);
    expect(snapshot.failure).toBeUndefined();
    expect(snapshot.rows).toHaveLength(250);
    expect(snapshot.truncated).toBeFalsy();
    expect(sinces).toEqual(['100', '200']);
    expect(runningRowsCount(snapshot.rows as Record<string, unknown>[])).toBe(63);
  });

  it('a page that fails leaves the read truncated, so the card still says Not measured', async () => {
    const { source } = store(FLOOR_TOPIC, 250, floorRow, { failSince: '200' });
    const snapshot = await read(FLOOR_TOPIC, source);
    expect(snapshot.truncated).toBe(true);
  });

  it('done_figure_follows_every_page: 230 done items over three pages read as 230', async () => {
    const { source } = store(DONE_TOPIC, 230, index => ({ ticket: `OMN-${index}` }));
    const snapshot = await read(DONE_TOPIC, source);
    expect(snapshot.rows).toHaveLength(230);
    expect(snapshot.truncated).toBeFalsy();
  });

  it('a single page sends no extra request', async () => {
    const { source, sinces } = store(FLOOR_TOPIC, 40, floorRow);
    const snapshot = await read(FLOOR_TOPIC, source);
    expect(snapshot.rows).toHaveLength(40);
    expect(sinces).toEqual([]);
  });
});
