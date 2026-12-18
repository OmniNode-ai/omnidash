// SPDX-FileCopyrightText: 2026 OmniNode.ai Inc.
// SPDX-License-Identifier: MIT
import { formatFullCount } from '@/theme/format';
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
 * smaller than the page (the summary lags the runs read) is not joined to it.
 */
export function runsCountLine(shown: number, complete: boolean, total: number | null): string {
  const full = (n: number) => formatFullCount(String(n));
  if (complete || total === shown) return `All ${full(shown)} served runs`;
  if (total !== null && total > shown) return `Latest ${full(shown)} of ${full(total)} runs`;
  return `Latest ${full(shown)} runs`;
}
