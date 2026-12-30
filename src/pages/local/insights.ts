/**
 * OMN-21166 AC26 (mockup build; rule change R-B, Lakshman 2026-10-18): the Overview's charts count and group the
 * served delegation.decisions.v1 rows in the browser. Every result here is presentation over those rows, labelled by
 * the page with its window; nothing is written back or shown as a figure the runtime served.
 *
 * A value the runtime did not serve is never turned into a number: a run with no verdict, duration, cost or token count
 * is counted as unrecorded (or unmeasured) beside the figures, never as a pass, 0 ms or $0.
 *
 * Savings are not read here: a savings figure comes from metering-summary.v1 only (OMN-19980 AC2d; Jonah's one
 * per-run exception covers the Runs table alone), so the Overview's savings stay on the served spend-by-day chart.
 */

import { runDurationOf } from '@/contracts/run-duration';
import { failureCauseKey } from './plain-text';

export type InsightStatus = 'passed' | 'failed' | null;

export interface InsightRun {
  /** When the run was last written, the order the rows are served in (when it was created, if that cannot be read): how
   * recent it is, never the day it counts on. NaN when neither can be read (OMN-28688). */
  at: number;
  /** True when the run has no readable written time, so `at` is its created time and says nothing about how far back a
   * read, served newest written first, went (OMN-27474 AC51). */
  writtenUnknown?: true;
  /** UTC calendar day it counts on, YYYY-MM-DD (runPlacedAt); null for a run with no readable time, which is on no day. */
  day: string | null;
  /** UTC hour of the same time, 0 to 23; null with the day. */
  hour: number | null;
  status: InsightStatus;
  cause: string | null;
  durationMs: number | null;
  cost: number | null;
  tokensIn: number | null;
  tokensOut: number | null;
  tier: string | null;
  task: string | null;
  model: string | null;
}

export const NOT_RECORDED = 'Not recorded';
const DAY_MS = 86_400_000;

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

/** A served number, or a served numeric string; anything else is not a number. */
function numberOf(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function verdict(value: unknown): InsightStatus {
  if (value === true || value === 1 || value === '1' || value === 'true') return 'passed';
  if (value === false || value === 0 || value === '0' || value === 'false') return 'failed';
  return null;
}

function utcDay(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}

/** The label a failure detail leads with, before its first colon ("MALFORMED: ..." → "MALFORMED"), by its one key. */
function causeLabel(detail: unknown): string {
  const served = text(detail);
  if (served === null) return NOT_RECORDED;
  const head = served.split(':')[0]!.trim();
  return head === '' ? NOT_RECORDED : failureCauseKey(head);
}

/**
 * OMN-19919: one cause for a failed run, shared by the Overview list, the latest runs' filter, the Runs list and the
 * link between them, so all four agree: the served typed terminal_failure_cause (an enum member such as
 * provider_error), else the label its quality_gate_detail leads with, else Not recorded. decisions.v1 does not serve
 * terminal_failure_cause until omnimarket adds it (OMN-19919 AC4); until then every run falls back to the label.
 */
export function failureCauseOf(row: Readonly<Record<string, unknown>>): string {
  const typed = typedFailureCauseOf(row);
  return typed === null ? causeLabel(row.quality_gate_detail) : failureCauseKey(typed);
}

/**
 * The served typed terminal_failure_cause, trimmed, or null when none is served. Padding is not part of a cause, and a
 * value that is only whitespace is no cause at all, so every caller falls back exactly as it does for a missing one.
 * This is the one place the typed cause is normalised; the run cards ask it whether a typed cause exists.
 */
export function typedFailureCauseOf(row: Readonly<Record<string, unknown>>): string | null {
  const cause = typeof row.terminal_failure_cause === 'string' ? row.terminal_failure_cause.trim() : '';
  return cause === '' ? null : cause;
}

/** OMN-27629 item 4: causes that end a run before any model answered (a provider key refused, or refused before dispatch). */
const NEVER_REACHED_MODEL_CAUSES: ReadonlySet<string> = new Set(['auth_failed', 'refused_before_dispatch']);

/**
 * OMN-27629 item 4: a run that ended not ok with no quality-gate verdict, by a cause that stops it before any model
 * answered, has no answer to grade. It is not a failed answer; Quality leaves it out and Runs reads it Not graded.
 */
export function neverReachedModel(row: Readonly<Record<string, unknown>>): boolean {
  const cause = typedFailureCauseOf(row);
  return cause !== null && NEVER_REACHED_MODEL_CAUSES.has(cause)
    && verdict(row.terminal_ok) === 'failed' && verdict(row.quality_gate_passed) === null;
}

/**
 * OMN-19919: a run whose terminal was served not ok failed, even with no quality-gate verdict (a refusal, a provider
 * error or a timeout ends before the gate runs). Otherwise the verdict is the served quality gate's; nothing is
 * inferred from a missing value.
 */
function runVerdict(row: Readonly<Record<string, unknown>>): InsightStatus {
  const gate = verdict(row.quality_gate_passed);
  if (neverReachedModel(row)) return null;
  return verdict(row.terminal_ok) === 'failed' ? 'failed' : gate;
}

const readTime = (value: unknown): number => (typeof value === 'string' ? Date.parse(value) : Number.NaN);

/**
 * OMN-27474 AC47, AC50, AC51: the one time that places a run on a UTC day, orders it, groups it and is shown for it, as
 * served: created_at, or written_at when created_at cannot be read or is later than it. Null when neither can be read.
 * It is never later than a readable written_at, so a run written before a day is never placed on that day.
 */
export function runPlacedStamp(row: Readonly<Record<string, unknown>>): string | null {
  const created = readTime(row.created_at);
  const written = readTime(row.written_at);
  if (Number.isFinite(created) && !(written < created)) return row.created_at as string;
  return Number.isFinite(written) ? row.written_at as string : null;
}

/** runPlacedStamp as a time; NaN when a run has neither. */
export function runPlacedAt(row: Readonly<Record<string, unknown>>): number {
  return readTime(runPlacedStamp(row));
}

/**
 * Served rows → runs, one for each row the Runs table lists. OMN-28688: a row with no readable time is a run on no day
 * (day null): figures for All time count it, and a window, a chart by day or a trend, which ask for a day, never do.
 */
export function toInsightRuns(rows: readonly unknown[]): InsightRun[] {
  const runs: InsightRun[] = [];
  for (const raw of rows) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const row = raw as Record<string, unknown>;
    const placed = runPlacedAt(row);
    const dated = Number.isFinite(placed);
    const written = readTime(row.written_at);
    const status = runVerdict(row);
    runs.push({
      at: Number.isFinite(written) ? written : placed,
      ...(Number.isFinite(written) ? {} : { writtenUnknown: true as const }),
      day: dated ? utcDay(placed) : null,
      hour: dated ? new Date(placed).getUTCHours() : null,
      status,
      cause: status === 'failed' ? failureCauseOf(row) : null,
      // OMN-24615 AC8: the run's served duration (execution_ms), never the model call time.
      durationMs: numberOf(runDurationOf(row)),
      cost: row.savings_measurement === 'unknown_spend' ? null : numberOf(row.cost_usd),
      tokensIn: numberOf(row.tokens_input),
      tokensOut: numberOf(row.tokens_output),
      tier: text(row.cost_tier_name),
      task: text(row.task_type),
      model: text(row.model_name),
    });
  }
  return runs;
}

/** The UTC days of a window ending today, oldest first: `days` 1 is today alone. */
export function windowDays(now: number, days: number): string[] {
  const today = Date.parse(`${utcDay(now)}T00:00:00Z`);
  return Array.from({ length: days }, (_, index) => utcDay(today - (days - 1 - index) * DAY_MS));
}

export function windowRuns(runs: readonly InsightRun[], now: number, days: number): InsightRun[] {
  const included = new Set(windowDays(now, days));
  return runs.filter(run => run.day !== null && included.has(run.day));
}

export interface InsightSummary {
  runs: number;
  passed: number;
  failed: number;
  unrecorded: number;
  /** Passed of the runs with a recorded verdict, in percent; null when none has one. */
  passRate: number | null;
  /** Sum of measured costs; null when no run in the set has one. */
  spend: number | null;
  spendUnmeasured: number;
  tokensIn: number | null;
  tokensInUnmeasured: number;
  tokensOut: number | null;
  tokensOutUnmeasured: number;
  medianLatency: number | null;
}

function measuredSum(values: ReadonlyArray<number | null>): { sum: number | null; missing: number } {
  let sum: number | null = null;
  let missing = 0;
  for (const value of values) {
    if (value === null) missing += 1;
    else sum = (sum === null ? 0 : sum) + value;
  }
  return { sum, missing };
}

export function summary(runs: readonly InsightRun[]): InsightSummary {
  const passed = runs.filter(run => run.status === 'passed').length;
  const failed = runs.filter(run => run.status === 'failed').length;
  const spend = measuredSum(runs.map(run => run.cost));
  // OMN-21970 AC4: a set with no runs used no tokens, so its sums are 0, not "not recorded"; a set whose runs carry no
  // count stays null with each such run counted as unmeasured.
  const none = { sum: 0, missing: 0 };
  const tokensIn = runs.length === 0 ? none : measuredSum(runs.map(run => run.tokensIn));
  const tokensOut = runs.length === 0 ? none : measuredSum(runs.map(run => run.tokensOut));
  const latencies = runs.map(run => run.durationMs).filter((value): value is number => value !== null).sort((a, b) => a - b);
  const middle = Math.floor(latencies.length / 2);
  const medianLatency = latencies.length === 0 ? null
    : latencies.length % 2 === 1 ? latencies[middle]!
      : latencies[middle - 1]! / 2 + latencies[middle]! / 2;
  return {
    runs: runs.length,
    passed,
    failed,
    unrecorded: runs.length - passed - failed,
    // OMN-24616 AC2: a rate is held as a 0-1 share, as the served aggregates hold it, and only formatShare writes it as
    // a percent; holding it as a percent here made a table that formats shares read 80.6% as 8064.5%.
    passRate: passed + failed > 0 ? passed / (passed + failed) : null,
    spend: spend.sum,
    spendUnmeasured: spend.missing,
    tokensIn: tokensIn.sum,
    tokensInUnmeasured: tokensIn.missing,
    tokensOut: tokensOut.sum,
    tokensOutUnmeasured: tokensOut.missing,
    medianLatency,
  };
}

export interface InsightDay extends InsightSummary {
  day: string;
}

/** One entry per UTC day of the window, oldest first; a day with no runs is present with zero runs. */
export function dailySeries(runs: readonly InsightRun[], now: number, days: number): InsightDay[] {
  return windowDays(now, days).map(day => ({ day, ...summary(runs.filter(run => run.day === day)) }));
}

/** Runs per UTC day (rows, oldest first) and hour (columns). */
export function hourGrid(runs: readonly InsightRun[], now: number, days: number): { days: string[]; counts: number[][]; max: number } {
  const gridDays = windowDays(now, days);
  const counts = gridDays.map(day => {
    const hours = new Array<number>(24).fill(0);
    for (const run of runs) if (run.day === day && run.hour !== null) hours[run.hour] = hours[run.hour]! + 1;
    return hours;
  });
  return { days: gridDays, counts, max: Math.max(0, ...counts.flat()) };
}

/** Runs per duration bucket [edges[i], edges[i+1]); a run with no recorded duration is counted apart. */
export function durationBuckets(runs: readonly InsightRun[], edges: readonly number[]): { buckets: number[]; unrecorded: number } {
  const buckets = new Array<number>(Math.max(0, edges.length - 1)).fill(0);
  let unrecorded = 0;
  for (const run of runs) {
    if (run.durationMs === null) { unrecorded += 1; continue; }
    const index = edges.findIndex((edge, i) => i < edges.length - 1 && run.durationMs! >= edge && run.durationMs! < edges[i + 1]!);
    if (index >= 0) buckets[index] = buckets[index]! + 1;
  }
  return { buckets, unrecorded };
}

export interface InsightGroup {
  key: string;
  runs: number;
  passed: number;
  failed: number;
  unrecorded: number;
}

/** Runs grouped by task, tier or model, most runs first; a run with none recorded is grouped under Not recorded. */
export function countBy(runs: readonly InsightRun[], field: 'task' | 'tier' | 'model'): InsightGroup[] {
  const groups = new Map<string, InsightGroup>();
  for (const run of runs) {
    const key = run[field] ?? NOT_RECORDED;
    const group = groups.get(key) ?? { key, runs: 0, passed: 0, failed: 0, unrecorded: 0 };
    group.runs += 1;
    if (run.status === 'passed') group.passed += 1;
    else if (run.status === 'failed') group.failed += 1;
    else group.unrecorded += 1;
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => b.runs - a.runs || a.key.localeCompare(b.key));
}

export interface InsightCause {
  cause: string;
  count: number;
  /** The earliest and latest run time of this cause in the set, in epoch milliseconds (OV-7, OMN-19919 AC7); null when
   * no run of it has a readable time. */
  firstSeen: number | null;
  lastSeen: number | null;
}

/** Failed runs per cause, most first, each with when it was first and last seen. */
export function causes(runs: readonly InsightRun[]): InsightCause[] {
  const groups = new Map<string, InsightCause>();
  for (const run of runs) {
    if (run.status !== 'failed') continue;
    const cause = run.cause ?? NOT_RECORDED;
    const group = groups.get(cause) ?? { cause, count: 0, firstSeen: null, lastSeen: null };
    group.count += 1;
    if (Number.isFinite(run.at)) {
      group.firstSeen = Math.min(group.firstSeen ?? run.at, run.at);
      group.lastSeen = Math.max(group.lastSeen ?? run.at, run.at);
    }
    groups.set(cause, group);
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || a.cause.localeCompare(b.cause));
}

/** A running total; leading missing values stay unavailable, then missing days carry forward. */
export function cumulative(values: ReadonlyArray<number | null>): (number | null)[] {
  let total: number | null = null;
  return values.map(value => {
    if (value !== null) total = (total ?? 0) + value;
    return total;
  });
}

/** OMN-21970 AC2: one UTC day's totals as delegation.daily.v1 serves them, over every run of that day. */
export interface ServedDay {
  day: string;
  runs: number;
  passed: number;
  failed: number;
  unrecorded: number;
  /** Null when no run of the day carries a count: not recorded, never zero (AC4). */
  tokensIn: number | null;
  tokensOut: number | null;
  tokensInUnmeasured: number;
  tokensOutUnmeasured: number;
}

const servedCount = (value: unknown): number | null => {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof number === 'number' && Number.isFinite(number) && number >= 0 ? number : null;
};

/**
 * OMN-21970 AC2: the served per-day totals from delegation.daily.v1's row (its `days` list, served parsed or as JSON
 * text). Null when no row or no readable list is served, so a caller falls back to counting its own rows and says so;
 * a day entry missing its date or run count is left out rather than guessed.
 */
export function servedDailyDays(rows: readonly unknown[]): ServedDay[] | null {
  const row = rows.find((candidate): candidate is Record<string, unknown> => candidate !== null && typeof candidate === 'object');
  if (!row) return null;
  let days: unknown = row.days;
  if (typeof days === 'string') {
    try { days = JSON.parse(days); } catch { return null; }
  }
  if (!Array.isArray(days)) return null;
  const served: ServedDay[] = [];
  for (const entry of days) {
    if (entry === null || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    const day = typeof item.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item.day) ? item.day : null;
    const runs = servedCount(item.runs);
    if (day === null || runs === null) continue;
    served.push({
      day, runs,
      passed: servedCount(item.passed) ?? 0,
      failed: servedCount(item.failed) ?? 0,
      unrecorded: servedCount(item.unrecorded) ?? 0,
      tokensIn: servedCount(item.tokensIn),
      tokensOut: servedCount(item.tokensOut),
      tokensInUnmeasured: servedCount(item.tokensInUnmeasured) ?? 0,
      tokensOutUnmeasured: servedCount(item.tokensOutUnmeasured) ?? 0,
    });
  }
  return served;
}

/**
 * OMN-22168 (Lakshman 2026-11-04, "do all": Runs per day must not disagree with the Daily trend). When the decisions
 * read stopped short of every run, metering-summary.v1's served day rows give each day's run total and token totals;
 * the pass and fail split is the decision rows read for that day, capped at the served total, and the rest of the day's
 * runs are not recorded. A day served by two rows is left out; the all-time row is never a day. Null without day rows.
 */
export function meteringFilledDays(meteringRows: readonly unknown[], decisions: readonly unknown[]): ServedDay[] | null {
  const byDay = new Map<string, Record<string, unknown>[]>();
  for (const row of meteringRows) {
    if (row === null || typeof row !== 'object') continue;
    const record = row as Record<string, unknown>;
    if (record.window_kind !== 'day' || typeof record.window_start !== 'string') continue;
    const key = record.window_start.slice(0, 10);
    byDay.set(key, [...(byDay.get(key) ?? []), record]);
  }
  if (byDay.size === 0) return null;
  const verdicts = new Map<string, { passed: number; failed: number }>();
  for (const run of toInsightRuns(decisions)) {
    if (run.day === null) continue;
    const counts = verdicts.get(run.day) ?? { passed: 0, failed: 0 };
    if (run.status === 'passed') counts.passed += 1;
    else if (run.status === 'failed') counts.failed += 1;
    verdicts.set(run.day, counts);
  }
  const days: ServedDay[] = [];
  for (const [day, rows] of [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (rows.length !== 1) continue;
    const runs = servedCount(rows[0]!.runs_total);
    if (runs === null) continue;
    const read = verdicts.get(day);
    const passed = Math.min(read ? read.passed : 0, runs);
    const failed = Math.min(read ? read.failed : 0, runs - passed);
    days.push({ day, runs, passed, failed, unrecorded: runs - passed - failed,
      tokensIn: servedCount(rows[0]!.tokens_in), tokensOut: servedCount(rows[0]!.tokens_out), tokensInUnmeasured: 0, tokensOutUnmeasured: 0 });
  }
  return days.length === 0 ? null : days;
}
