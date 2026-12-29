/** `idle` is the API's word for a fresh cache whose source has simply gone quiet. */
export type ProjectionDataFreshness = 'fresh' | 'idle' | 'stale' | 'degraded' | 'unknown';

export interface ProjectionSnapshot<T = unknown> {
  rows: T[];
  rowCount: number;
  dataFreshness: ProjectionDataFreshness;
  latestEventAt: string | null;
  readAt: string;
  /** True when the exposure said this answer is one truncated page, so the rows are not all there is. */
  truncated?: boolean;
  /**
   * OMN-21970 AC3: where the exposure says the next page starts (its next_cursor), when this page is not all there is;
   * a reader passes it back as `since`.
   */
  nextCursor?: string | null;
  /**
   * OMN-28687: the window the exposure says it applied (`7d`): the rows are runs of those days only. Absent when the answer
   * names none, whatever was asked: onex's local server and the hosted bridge ignore the parameter.
   */
  window?: string;
}

export interface ProtocolSnapshotSource {
  readAll(topic: string): AsyncIterable<unknown>;
  readSnapshot?(
    topic: string,
    params?: Readonly<Record<string, string>>,
  ): Promise<ProjectionSnapshot>;
  onChange?(topic: string, callback: () => void): () => void;
}
