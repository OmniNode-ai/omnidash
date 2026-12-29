// SPDX-FileCopyrightText: 2026 OmniNode.ai Inc.
// SPDX-License-Identifier: MIT
import { DECISIONS_PAGE_LIMIT_DEFAULT } from '@/config/generated/data-source-defaults';
import { formatFullCount } from '@/theme/format';
import { oldestRunDay, rowsReachBefore } from '@/pages/local/insight-aggregates';
import { toInsightRuns } from '@/pages/local/insights';
import { isMissing } from '@/pages/local/page-shared';

/**
 * OMN-27474 spec r5 AC11: the all-time run count the metering summary serves (its window_kind "all" row's runs_total),
 * or null when no such row carries a whole, non-negative count.
 */
export function meteringRunsTotal(rows: unknown): number | null {
  if (!Array.isArray(rows)) return null;
  const all = rows.find((row): row is Record<string, unknown> =>
    typeof row === 'object' && row !== null && (row as Record<string, unknown>).window_kind === 'all');
  if (!all || isMissing(all.runs_total)) return null;
  const n = Number(all.runs_total);
  return Number.isInteger(n) && n >= 0 ? n : null;
}

/**
 * OMN-27474 spec r5 AC11: the Runs card's caption names the window total beside the returned runs, so it agrees with
 * Overview's count. A read that holds every run, or a total equal to it, is all of them; a total that is unknown or
 * smaller than the page (the summary lags the runs read) is not joined to it. Once older runs are loaded too
 * (olderLoaded), the runs are no longer the latest ones, so the line says only how many are loaded (AC53).
 */
export function runsCountLine(shown: number, complete: boolean, total: number | null, olderLoaded = false): string {
  const full = (n: number) => formatFullCount(String(n));
  if (complete || total === shown) return `All ${full(shown)} served runs`;
  if (olderLoaded) return `${full(shown)}${total !== null && total > shown ? ` of ${full(total)}` : ''} runs loaded`;
  if (total !== null && total > shown) return `Latest ${full(shown)} of ${full(total)} runs`;
  return `Latest ${full(shown)} runs`;
}

/** The projection API serves at most this many runs a page, whatever is asked (delegation.decisions.v1, limit). */
const SERVED_PAGE_LIMIT = 500;

/**
 * OMN-27474 AC53: the newest page among the runs a read holds, and whether it holds others. The API ranks that page by
 * written_at and the loader keeps its rows newest written first, so it is always the first rows of the read: after a
 * press of Load more (which reads from the OLDEST end), after a refresh merged newer runs in, and when runs were left
 * unread between two newest pages. olderLoaded is true for any run beyond that page, also when refreshes merged them in
 * without a gap: the rows cannot tell the two apart, so the page says less. Pass every row, fixture runs included.
 */
export function newestPageOf(rows: readonly unknown[], limit = DECISIONS_PAGE_LIMIT_DEFAULT): { rows: readonly unknown[]; olderLoaded: boolean } {
  const page = limit > 0 ? Math.min(limit, SERVED_PAGE_LIMIT) : SERVED_PAGE_LIMIT;
  return { rows: rows.slice(0, page), olderLoaded: rows.length > page };
}

/**
 * OMN-27474 AC53: the sentence that says runs of the chosen day can be unread, or null when none can be. Until every run
 * is loaded, only the newest page proves a day whole, by a run written before it: runs from the oldest end prove nothing.
 * day is null when no day is chosen.
 */
export function missingRunsLine(newestPage: readonly unknown[], day: string | null, today: string): string | null {
  if (day === null || rowsReachBefore(oldestRunDay(toInsightRuns(newestPage)), day)) return null;
  return `Some runs of ${day === today ? 'today' : day} may not be loaded yet.`;
}
