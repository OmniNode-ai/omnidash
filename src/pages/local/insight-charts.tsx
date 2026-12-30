import { formatDashboardCount, formatFullCount } from '@/theme/format';

import { LOCAL_WINDOWS } from '@/contracts/local-windows';
import { formatDashboardUsd, formatShare } from '@/theme/format';
import { formatDuration } from '@/theme/format';
import { NOT_MEASURED } from '@/theme/format';
import { createContext, useContext, useId, useState, type CSSProperties, type ReactNode } from 'react';
import { millisecondsAxisLabel } from '@/theme/design-system/charts/bar-charts';
import { passBand } from '@/pages/local/plain-text';
import { BarTrack, ChartCard, ChartEmpty, ChartReadout, CumulativeColumns, DayAxis, DayColumns, Histogram, HourHeatmap, LinePlot, NamedByPanel, RankedBars, SeriesLegend, SeriesToggles, SpendColumns, dayTicks } from '@/theme/design-system/charts';
import { ConceptIcon } from '@/components/dashboard/FieldIcon';
import { causeHref, useSharedRunFilter } from './run-filter';
import { escalationReason, failureCauseLabel } from './plain-text';
import { Link, useLocation, useSearch } from 'wouter';
import { DEFAULT_RUNS_VIEW, readRunsSearch, writeRunsSearch } from '@/navigation/runs-url-state';
import {
  NOT_RECORDED, causes, countBy, durationBuckets, runPlacedAt, summary, toInsightRuns, windowDays, windowRuns,
  type InsightDay, type InsightRun, type ServedDay,
} from './insights';
import { asRecords } from './page-shared';
import {
  aggregateMeteringRange, aggregateMeteringWindow, compareWindow, durationBucketLabel, durationEdges, meteringAllTimeTotals,
  NOT_MEASURED_FULL_WINDOW, windowCoverage,
  type MeteringWindow,
} from './insight-aggregates';
import { TierLegend, useModelColor } from '@/components/dashboard/model-tiers';
import { DashboardTabs, EmptyState, KpiTile } from '@/theme/design-system/components';
import { Bot, CircleCheck, Clock3, ListChecks, Timer, TriangleAlert } from '@/theme/design-system/icons';
import { fixed as fmtFixed, localeDate as fmtLocaleDate, localeString as fmtLocaleString } from '@/theme/format';

/**
 * OMN-21166 AC26 (mockup build; rule change R-B, Lakshman 2026-10-18): the Overview's trends and breakdowns, counted
 * in the browser from the served delegation.decisions.v1 rows by `./insights`. Each chart says its window; a value the
 * runtime did not serve is shown as not recorded, never as a number. Every mark a pointer can read is also a button a
 * keyboard can focus, with the same numbers in its name and in the chart's readout.
 */

// OMN-24616 AC4: the chart range buttons from the one declared window list.
const RANGES = LOCAL_WINDOWS.filter(window => window.days > 0)
  .map(window => ({ days: window.days, label: `${window.days} ${window.days === 1 ? 'day' : 'days'}` }));

const PASS = 'var(--ds-field-pass)';
const FAIL = 'var(--ds-field-fail)';

const TASK_CONCEPT: Readonly<Record<string, string>> = {
  document: 'task-document', code_generation: 'task-code-generation', research: 'task-research',
  summarization: 'task-summarization', code_review: 'task-code-review', review: 'task-code-review', test: 'task-test',
};
function taskLook(task: string) {
  const concept = TASK_CONCEPT[task] ?? 'task-other';
  return { concept, color: `var(--ds-field-${concept})`, icon: <ConceptIcon concept={concept} label={readable(task)} size={14} /> };
}

/** A task type's canonical icon and colour, with its readable name beside it. */
export function TaskIcon({ task }: { task: string }) {
  const look = taskLook(task);
  return <span className="local-task-icon" style={{ '--ins-swatch': look.color } as CSSProperties} aria-hidden="true">{look.icon}</span>;
}

function count(value: number): string {
  return formatDashboardCount(value);
}

/**
 * OMN-21304 AC3: the population a pass rate is over. A rate counts only runs with a served verdict, so beside it the
 * page says how many of the runs that is; a run with no verdict is never folded into passed or failed.
 */
function verdictCoverage(withVerdict: number, runs: number): string {
  return `${count(withVerdict)} of ${count(runs)} runs have a verdict`;
}

const duration = (ms: number): string => formatDuration(ms);

function dayLabel(day: string): string {
  return fmtLocaleString(new Date(`${day}T00:00:00Z`), 'en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

function weekday(day: string): string {
  return fmtLocaleString(new Date(`${day}T00:00:00Z`), 'en-US', { weekday: 'short', timeZone: 'UTC' });
}

function readable(key: string): string {
  return key.replace(/_/g, ' ');
}

/** "1 run", "2 runs" (OMN-21166 part 21 edge case: a day with one run read "1 runs"). */
function runsWord(value: number): string {
  return `${count(value)} ${value === 1 ? 'run' : 'runs'}`;
}

/** OMN-21970 AC2: a served day on the axis whose verdicts the decisions read never reached (no bar, no count). */
function verdictsNotRead(day: InsightDay): boolean {
  return day.runs > 0 && day.passed + day.failed === 0;
}

function dayCounts(day: InsightDay): string {
  // OMN-22168 (Lakshman 2026-11-04, "don't show anything if we don't have"; 2026-11-05, "passed and failed only"): a run
  // without a verdict is not drawn or named. A day on the axis with runs but no verdict read says so instead of "0 runs".
  if (verdictsNotRead(day)) return 'Verdicts not read';
  return [runsWord(day.passed + day.failed), `${count(day.passed)} passed`, `${count(day.failed)} failed`].join(', ');
}

/** A short label above a token bar ("2.9K", "206K"); the exact count is in the day's readout and accessible name. */
function shortCount(value: number | null): string {
  if (value === null) return '';
  if (value >= 1_000_000) return `${fmtFixed((value / 1_000_000), value >= 10_000_000 ? 0 : 1)}M`;
  if (value >= 1_000) return `${fmtFixed((value / 1_000), value >= 100_000 ? 0 : 1)}K`;
  return String(value);
}

/**
 * OMN-23330 AC8: the day a readout shows while nothing is pointed at: the newest day that served something, so no blank
 * row sits above the chart. A window that served nothing has none, and the readout names no day.
 */
function latestServed(days: readonly InsightDay[], served: (day: InsightDay) => boolean): InsightDay | null {
  for (let index = days.length - 1; index >= 0; index -= 1) if (served(days[index]!)) return days[index]!;
  return null;
}

/** A readout's separator: the same text (" · ") in its own span, so it can take room on either side in the quiet ink. */
function Sep() {
  return <span className="ins-readout-sep">{' · '}</span>;
}

export function RunsPerDay({ days }: { days: InsightDay[] }) {
  const [hover, setHover] = useState<number | null>(null);
  // OMN-21166 AC78: a day opens Runs filtered to that UTC day (the day key is already the UTC date).
  // On Runs itself the filters already chosen stay; only the day changes.
  const [location, navigate] = useLocation();
  const search = useSearch();
  const onRuns = location === '/runs';
  const openDay = (key: string) => navigate(`/runs?${writeRunsSearch(onRuns ? search : '', { ...(onRuns ? readRunsSearch(search) : DEFAULT_RUNS_VIEW), day: key, page: 1 })}`);
  const opensId = useId();
  // Lakshman 2026-11-05 ("in bar graph passed and failed only"): each day draws its passed and failed runs read. Each
  // series can be hidden; the last one shown stays on.
  const [show, setShow] = useState({ passed: true, failed: true });
  const max = Math.max(1, ...days.flatMap(day => [show.passed ? day.passed : 0, show.failed ? day.failed : 0]));
  const active = hover === null ? latestServed(days, day => day.runs > 0) : days[hover]!;
  const ticks = dayTicks(days, onRuns ? 14 : 8);
  const toggle = (key: 'passed' | 'failed') => setShow(current => {
    const other = key === 'passed' ? 'failed' : 'passed';
    return current[key] && !current[other] ? current : { ...current, [key]: !current[key] };
  });
  return (
    <ChartCard title="Runs per day" concept="runs-daily" delay={0}>
      <ChartReadout testId="runs-per-day-readout" active={hover !== null} day={active?.day}
        text={active ? verdictsNotRead(active)
          ? <>{dayLabel(active.day)}<Sep /><span data-field-tone="basis">Verdicts not read</span></>
          : <>{dayLabel(active.day)}<Sep /><span data-field-tone="count">{count(active.passed + active.failed)} runs</span><Sep /><span data-field-tone="pass">{count(active.passed)} passed</span><Sep /><span data-field-tone="fail">{count(active.failed)} failed</span></> : ''} />
      <DayColumns label="Runs per day" days={days.map((day, index) => ({
        key: day.day,
        ariaLabel: `${dayLabel(day.day)}: ${dayCounts(day)}`,
        tick: ticks.has(index),
        values: [
          // A day with no verdict read keeps its passed and failed slots empty (no bar, never a 0).
          ...(show.passed ? [{ key: 'passed', value: day.passed + day.failed > 0 ? day.passed : null, color: PASS, label: count(day.passed) }] : []),
          ...(show.failed ? [{ key: 'failed', value: day.passed + day.failed > 0 ? day.failed : null, color: FAIL, label: count(day.failed) }] : []),
        ],
      }))} max={max} hover={hover} onHover={setHover} onOpen={openDay} describedBy={opensId} dayLabel={dayLabel} />
      <span id={opensId} hidden>Opens Runs for this day</span>
      <SeriesToggles label="Series" onToggle={key => toggle(key as 'passed' | 'failed')} series={[
        { key: 'passed', label: 'Passed', color: PASS, tone: 'pass', shown: show.passed },
        { key: 'failed', label: 'Failed', color: FAIL, tone: 'fail', shown: show.failed },
      ]} />
    </ChartCard>
  );
}

function PassRateTrend({ days }: { days: InsightDay[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const rates = days.map(day => day.passRate);
  const known = rates.filter((rate): rate is number => rate !== null);
  // OMN-24616 AC2: rates are 0-1 shares; the scale floor is the lowest share rounded down to a tenth, less one tenth.
  const min = known.length ? Math.max(0, Math.floor(Math.min(...known) * 10) / 10 - 0.1) : 0;
  const labels = days.map(day => `${dayLabel(day.day)}: ${day.passRate === null ? 'no verdicts' : `${formatShare(day.passRate)} passed`} (${verdictCoverage(day.passed + day.failed, day.runs)})`);
  const active = hover === null ? null : days[hover]!;
  return (
    <ChartCard title="Pass rate per day" concept="pass-rate-daily" delay={60}>
      <ChartReadout active={active !== null} day={active?.day} text={active ? <>{dayLabel(active.day)} · <span data-field-tone="pass" data-field-unavailable={active.passRate === null}>{active.passRate === null ? 'no verdicts' : `${formatShare(active.passRate)} passed`}</span> · <span data-field-tone="basis">{verdictCoverage(active.passed + active.failed, active.runs)}</span></> : `Scale from ${Math.round(min * 100)}% to 100%`} />
      <LinePlot label="Pass rate per day" values={rates} keys={days.map(day => day.day)} labels={labels} min={min} max={1}
        hover={hover} onHover={setHover} color={PASS} />
      {/* OMN-23330 AC31: the kit's one DayAxis, first and last day on the line's end points. */}
      <DayAxis days={days.map(day => day.day)} ticks={new Set([0, days.length - 1])} place="point" format={dayLabel} />
    </ChartCard>
  );
}

function ActivityHeatmap({ runs, days, window }: { runs: InsightRun[]; days: readonly string[]; window: ActivityWindow }) {
  const counts = days.map(day => {
    const hours = new Array<number>(24).fill(0);
    for (const run of runs) if (run.day === day && run.hour !== null) hours[run.hour] = hours[run.hour]! + 1;
    return hours;
  });
  const grid = { days: [...days], counts, max: Math.max(0, ...counts.flat()) };
  const rangeLabel = days.length === 1 ? `${days[0]} UTC` : `${days[0]}–${days[days.length - 1]} UTC`;
  const selectedWindowLabel = window.kind === 'days' ? `over the last ${window.days} days`
    : window.kind === 'custom' ? `for ${window.start || 'start date'} to ${window.end || 'end date'} UTC`
      : 'for all served UTC dates';
  const [hover, setHover] = useState<[number, number] | null>(null);
  const label = (row: number, hour: number) => `${weekday(grid.days[row]!)} ${String(hour).padStart(2, '0')}:00 UTC · ${runsWord(grid.counts[row]![hour]!)}`;
  return (
    <ChartCard title="When runs happen" concept="activity-hourly" note={`${rangeLabel}, by UTC hour`} delay={120}>
      <ChartReadout testId="activity-hour-readout" active={hover !== null} text={hover ? <>{weekday(grid.days[hover[0]]!)} {String(hover[1]).padStart(2, '0')}:00 UTC · <span data-field-tone="count">{count(grid.counts[hover[0]]![hover[1]]!)} runs</span></> : <>Busiest hour: <span data-field-tone="count">{count(grid.max)} runs</span></>} />
      <HourHeatmap label={`Runs by UTC hour ${selectedWindowLabel} (${rangeLabel}); busiest hour has ${count(grid.max)} runs`}
        rows={grid.days.map(day => ({ key: day, label: weekday(day) }))} counts={grid.counts} cellLabel={label} onInspect={setHover} />
    </ChartCard>
  );
}

function TaskMix({ runs }: { runs: InsightRun[] }) {
  const groups = countBy(runs, 'task');
  const max = Math.max(1, ...groups.map(group => group.runs));
  // Lakshman 2026-11-05 ("fix all", on the Tasks list): a list in columns, like a table. Each value has its own column
  // under a heading (runs, pass rate, verdicts), all reading from the left, so a long value never pushes a bar; the bar
  // is the task's share of the listed runs in a full track.
  return (
    <ChartCard title="Tasks" concept="task" note="Runs and pass rate" delay={180}>
      <div className="ins-task-head local-dashboard-caption" aria-hidden="true">
        <span /><span>Task</span><span>Share of runs</span><span>Runs</span><span>Pass rate</span><span>Verdicts</span>
      </div>
      <ul className="ins-list ins-task-list" aria-label="Tasks">
        {groups.map((group, index) => {
          const look = taskLook(group.key);
          const judged = group.passed + group.failed;
          const name = group.key === NOT_RECORDED ? NOT_RECORDED : readable(group.key);
          const pass = judged ? formatShare(group.passed / judged) : 'No verdicts';
          return (
            <li key={group.key} className="ins-list-row ins-task-row" style={{ '--ins-swatch': look.color } as CSSProperties}
              aria-label={`${name}: ${count(group.runs)} runs, pass rate ${pass}, ${verdictCoverage(judged, group.runs)}`}>
              <span className="ins-chip-icon" aria-hidden="true">{look.icon}</span>
              <span className="ins-list-name">{name}</span>
              <BarTrack share={group.runs / max} delay={index * 60} />
              <span className="ins-task-cell" data-field-tone="count">{count(group.runs)}</span>
              <span className="ins-task-cell" data-field-unavailable={!judged} data-pass-band={passBand(group.passed, judged)}>{pass}</span>
              {/* The unit is written ("3 of 4 runs"), as OMN-21166 honesty AC3 reads it. */}
              <span className="ins-task-cell ins-list-coverage" data-field-tone="basis" title={verdictCoverage(judged, group.runs)}>{`${count(judged)} of ${count(group.runs)} runs`}</span>
            </li>
          );
        })}
      </ul>
    </ChartCard>
  );
}

function DurationHistogram({ runs }: { runs: InsightRun[] }) {
  const edges = durationEdges();
  const { buckets, unrecorded } = durationBuckets(runs, edges);
  const [hover, setHover] = useState<number | null>(null);
  const name = (index: number) => durationBucketLabel(index);
  const median = summary(runs).medianLatency;
  return (
    <ChartCard title="How long runs take" concept="duration" note={`${count(unrecorded)} not measured`} delay={240}>
      <ChartReadout active={hover !== null} text={hover === null ? (median === null ? 'No durations recorded' : <>Median <span data-field-tone="duration">{duration(median)}</span></>) : <><span data-field-tone="duration">{name(hover)}</span> · <span data-field-tone="count">{count(buckets[hover]!)} runs</span></>} />
      <Histogram label="Duration buckets" hover={hover} onHover={setHover} color="var(--ds-field-duration)"
        buckets={buckets.map((runsInBucket, index) => ({ key: String(index), ariaLabel: `${name(index)}: ${runsWord(runsInBucket)}`, value: runsInBucket }))} />
      {/* The axis ends name whole units, as the chart axes do ("1 min+", not "1 min 0 s+"). */}
      <div className="ins-value-axis"><span>{duration(edges[0]!)}</span><span>{millisecondsAxisLabel(edges[edges.length - 2]!)}+</span></div>
    </ChartCard>
  );
}

function ModelScoreboard({ runs }: { runs: InsightRun[] }) {
  const modelColor = useModelColor();
  // OMN-21166 AC64: the pass rate per model as ranked bars; a model with no verdicts is drawn as not measured.
  const groups = countBy(runs, 'model');
  return (
    <ChartCard title="Model scoreboard" concept="quality-model" delay={300}>
      {/* A pass rate is a share, so each bar fills its slot against 100% (Lakshman 2026-11-05). */}
      <RankedBars label="Pass rate by model" unit="Pass rate of runs with a verdict · higher is better" order="desc" layout="vertical" ceiling={100}
        table={{ nameHeader: 'Model', valueHeader: 'Pass rate', valueFrom: 'display' }}
        items={groups.map(group => {
          const judged = group.passed + group.failed;
          const rate = judged ? (group.passed / judged) * 100 : null;
          return { key: group.key, name: group.key, model: group.key, value: rate, basis: 'measured' as const, color: modelColor(group.key),
            display: rate === null ? 'No verdicts' : formatShare(group.passed / judged), title: `${count(group.runs)} runs · ${verdictCoverage(judged, group.runs)}` };
        })}
        // Each model's verdict coverage in plain text under the bars, so keyboard and touch readers have it too.
        footnote={groups.map(group => `${group.key}: ${verdictCoverage(group.passed + group.failed, group.runs)}`).join(' · ')} />
      <TierLegend label="Model scoreboard tier colours" models={groups.map(group => group.key)} />
    </ChartCard>
  );
}

/** A cause's first or last seen, as UTC minutes ("2026-10-18 08:20 UTC"), with the exact served time kept. */
function SeenAt({ label, at }: { label: string; at: number | null }) {
  if (at === null) return <>{label} not recorded</>;
  const iso = new Date(at).toISOString();
  return <>{label} <time dateTime={iso} title={iso}>{`${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`}</time></>;
}

/**
 * OV-7 (OMN-19919 AC7): failed runs per cause, each with its count, first and last seen, and a link to Runs filtered
 * to status=failed and that cause. The cause is failureCauseOf's, the same one the filter and the Runs list key on.
 */
function FailureCauses({ runs, onInspectFailure, limit }: { runs: InsightRun[]; onInspectFailure?: (cause: string) => void; limit?: number }) {
  // OMN-21166 AC65: Overview shows the top causes only, ranked as Runs ranks them, with a link to the full list there.
  const all = causes(runs);
  const list = limit === undefined ? all : all.slice(0, limit);
  // On the Overview a cause filters the latest runs below (OMN-21166 approved mockup); alone it is a plain list.
  const shared = useSharedRunFilter();
  const max = Math.max(1, ...list.map(entry => entry.count));
  return (
    <ChartCard title="Why runs failed" concept="failures" delay={360}>
      {list.length === 0 ? <ChartEmpty>No failed runs in this window</ChartEmpty> : (
        <ul className="ins-list" aria-label="Failure causes">
          {list.map((entry, index) => (
            <li key={entry.cause} className="ins-list-row ins-list-row--plain" style={{ '--ins-swatch': [FAIL, 'var(--ds-chart-7)', 'var(--ds-chart-5)', 'var(--ds-chart-4)', 'var(--ds-chart-3)'][index % 5] } as CSSProperties}>
              {shared || onInspectFailure ? (
                <button type="button" className="ins-list-name ins-cause-button" data-failure-cause={entry.cause} aria-label={`Show runs failed by ${failureCauseLabel(entry.cause)}`}
                  aria-pressed={!onInspectFailure && shared?.filter.cause === entry.cause}
                  onClick={() => onInspectFailure ? onInspectFailure(entry.cause) : shared?.setFilter(shared.filter.cause === entry.cause ? { cause: null } : { result: 'failed', cause: entry.cause })}>
                  {failureCauseLabel(entry.cause)}
                </button>
              ) : <span className="ins-list-name" data-failure-cause={entry.cause}>{failureCauseLabel(entry.cause)}</span>}
              <BarTrack share={entry.count / max} delay={index * 60} />
              <span className="ins-list-value" data-field-tone="fail">{count(entry.count)}</span>
              <span className="ins-list-seen">
                <span><SeenAt label="First seen" at={entry.firstSeen} /> · <SeenAt label="Last seen" at={entry.lastSeen} /></span>
                <Link href={causeHref(entry.cause)} aria-label={`View runs failed by ${failureCauseLabel(entry.cause)}`}>View runs</Link>
              </span>
            </li>
          ))}
        </ul>
      )}
      {limit !== undefined && all.length > limit && <p className="local-dashboard-caption"><Link href="/runs?status=failed">{`All ${count(all.length)} causes on Runs`}</Link></p>}
    </ChartCard>
  );
}

/** A served failure category: the quality gate's failed checks of one kind (delegation.quality-gate.v1). */
export interface ServedFailureCategory { category: string; count: number }

/** The quality-gate row's failure_categories as served (an array, or its JSON text), or null when it serves none. */
export function servedFailureCategories(value: unknown): ServedFailureCategory[] | null {
  let parsed: unknown = value;
  if (typeof value === 'string') {
    try { parsed = JSON.parse(value); } catch { return null; }
  }
  if (!Array.isArray(parsed)) return null;
  return parsed.flatMap((item: unknown) => {
    if (item === null || typeof item !== 'object') return [];
    const { category, count } = item as { category?: unknown; count?: unknown };
    const served = typeof count === 'number' ? count : Number(count);
    return typeof category === 'string' && Number.isFinite(served) ? [{ category, count: served }] : [];
  });
}

/**
 * OMN-24616 AC1: Overview's failure list from the quality gate's served counts instead of counting the newest page of
 * rows. Those counts are failed quality CHECKS over all time (one served row), not failed runs in the Overview window,
 * so the card says so (review of #521, Lakshman 2026-11-17: "label it honestly"). A category opens every failed run.
 */
function ServedFailureCategories({ categories, limit }: { categories: readonly ServedFailureCategory[]; limit?: number }) {
  const ranked = [...categories].sort((a, b) => b.count - a.count || a.category.localeCompare(b.category));
  const list = limit === undefined ? ranked : ranked.slice(0, limit);
  const max = Math.max(1, ...list.map(entry => entry.count));
  return (
    <ChartCard title="Failed checks by category" concept="failures" note="all time" delay={360}>
      {list.length === 0 ? <ChartEmpty>No failed quality checks served</ChartEmpty> : (
        <ul className="ins-list" aria-label="Failure causes">
          {list.map((entry, index) => {
            const reason = escalationReason(entry.category);
            const name = reason.text.charAt(0).toUpperCase() + reason.text.slice(1);
            return (
              <li key={entry.category} className="ins-list-row ins-list-row--plain" style={{ '--ins-swatch': [FAIL, 'var(--ds-chart-7)', 'var(--ds-chart-5)', 'var(--ds-chart-4)', 'var(--ds-chart-3)'][index % 5] } as CSSProperties}>
                <span className="ins-list-name" data-failure-category={entry.category} title={reason.title}>{name}</span>
                <BarTrack share={entry.count / max} delay={index * 60} />
                <span className="ins-list-value" data-field-tone="fail">{count(entry.count)}</span>
                <span className="ins-list-seen"><Link href="/runs?status=failed" aria-label={`View failed runs (${name})`}>View failed runs</Link></span>
              </li>
            );
          })}
        </ul>
      )}
      <p className="local-dashboard-caption">Counts failed quality checks by category from the quality gate, all time; not limited to the selected window.</p>
    </ChartCard>
  );
}

/** A group of charts. Part 18 AC124: no visible group label (each chart names itself); the group keeps its name for assistive tech. */
function ChartSection({ title, children }: { title: string; concept?: string; children: ReactNode }) {
  return <section className="overview-chart-section" aria-label={title}><div className="overview-chart-row">{children}</div></section>;
}

export function TokensPerDay({ days }: { days: InsightDay[] }) {
  const [hover, setHover] = useState<number | null>(null);
  // The scale comes from the days that recorded tokens; a day without a count draws no bar.
  const max = Math.max(1, ...days.flatMap(day => [day.tokensIn, day.tokensOut]).filter((value): value is number => value !== null));
  const side = (value: number | null, missing: number, direction: 'in' | 'out') => `${value === null ? 'not measured' : formatFullCount(value)} ${direction}${value !== null && missing > 0 ? ` (partial: ${count(missing)} ${missing === 1 ? 'run' : 'runs'} not measured)` : ''}`;
  const label = (day: InsightDay) => `${dayLabel(day.day)}: ${side(day.tokensIn, day.tokensInUnmeasured, 'in')}, ${side(day.tokensOut, day.tokensOutUnmeasured, 'out')}`;
  const active = hover === null ? latestServed(days, day => day.tokensIn !== null || day.tokensOut !== null) : days[hover]!;
  const [location] = useLocation();
  const ticks = dayTicks(days, location === '/runs' ? 14 : 8);
  return (
    <ChartCard title="Tokens per day" concept="tokens-daily" delay={420}>
      <ChartReadout active={hover !== null} day={active?.day} text={active ? <>{dayLabel(active.day)}<Sep /><span data-field-tone="tokens-in" data-field-unavailable={active.tokensIn === null}>{side(active.tokensIn, active.tokensInUnmeasured, 'in')}</span>, <span data-field-tone="tokens-out" data-field-unavailable={active.tokensOut === null}>{side(active.tokensOut, active.tokensOutUnmeasured, 'out')}</span></> : ''} />
      <DayColumns label="Tokens per day" days={days.map((day, index) => ({
        key: day.day,
        ariaLabel: label(day),
        tick: ticks.has(index),
        values: [
          { key: 'in', value: day.tokensIn, color: 'var(--ds-field-tokens-in)', label: shortCount(day.tokensIn) },
          { key: 'out', value: day.tokensOut, color: 'var(--ds-field-tokens-out)', label: shortCount(day.tokensOut) },
        ],
      }))} max={max} hover={hover} onHover={setHover} dayLabel={dayLabel} />
      <SeriesLegend label="Token series" series={[
        { label: 'Tokens in', color: 'var(--ds-field-tokens-in)', tone: 'tokens-in' },
        { label: 'Tokens out', color: 'var(--ds-field-tokens-out)', tone: 'tokens-out' },
      ]} />
    </ChartCard>
  );
}

/** The Activity trends window, shared by its summary and the pass-rate sparkline. */

export type ActivityWindow = { kind: 'all' } | { kind: 'days'; days: number } | { kind: 'custom'; start: string; end: string };
export interface InsightsWindowValue { window: ActivityWindow; setWindow: (window: ActivityWindow) => void }
export const InsightsWindowContext = createContext<'all' | 'today' | InsightsWindowValue | null>(null);

/** The Overview's served decision rows, for the Quality hero's pass-rate line (OMN-21166 approved mockup). */
export const OverviewRunsContext = createContext<{ decisions: readonly unknown[]; now: number } | null>(null);

/**
 * The Quality hero's "Pass rate per day": the same chart the trends drew, moved into the hero as the mockup has it.
 * It follows the selected Activity trends window; with no page rows it draws nothing, so the Quality panel alone is unchanged.
 */
/**
 * The latest-runs pass rate: its headline line and delta, and its daily line. OMN-21166 part 13 lets Overview show the
 * headline in view and the daily line inside its closed "More quality detail" (`part`); both read the same runs.
 */
export function PassRateSparkline({ part = 'all' }: { part?: 'all' | 'headline' | 'trend' } = {}) {
  const context = useContext(OverviewRunsContext);
  const pageWindow = useContext(InsightsWindowContext);
  const [ownWindow] = useState<ActivityWindow>({ kind: 'all' });
  if (context === null) return null;
  const runs = toInsightRuns(context.decisions);
  if (runs.length === 0) return null;
  const window = windowFromContext(pageWindow, ownWindow);
  if (window.kind === 'custom' && (window.start === '' || window.end === '' || window.end < window.start)) return null;
  const currentRuns = selectedRuns(runs, context.now, window);
  const comparisonDays = window.kind === 'days' ? window.days : allTimeDays(runs, context.now);
  const comparison = window.kind === 'days' ? compareWindow(context.decisions, context.now, window.days) : null;
  const current = summary(currentRuns);
  const rate = current.passRate === null ? NOT_MEASURED : formatShare(current.passRate);
  const deltaText = comparison === null ? null
    : comparison.passRateDeltaPoints === null
      ? comparison.previousComplete
        ? `Previous ${comparisonDays === 1 ? 'day' : `${comparisonDays} days`} has no recorded verdicts to compare`
        : `Previous ${comparisonDays === 1 ? 'day' : `${comparisonDays} days`} not fully returned`
      : `${comparison.passRateDeltaPoints > 0 ? '▲' : comparison.passRateDeltaPoints < 0 ? '▼' : '—'} ${fmtFixed(Math.abs(comparison.passRateDeltaPoints), 1)} percentage points vs previous ${comparisonDays === 1 ? 'day' : `${comparisonDays} days`} (${verdictCoverage(comparison.previousVerdicts, comparison.previousRuns)})`;
  // OMN-21166 part 11: this rate is over the latest returned runs, not every check the meter above counts, so its
  // label names that population beside the figure.
  const trend = <PassRateTrend days={seriesForDays(currentRuns, plottedDays(runs, context.now, window))} />;
  if (part === 'trend') return trend;
  return <section className="ins-pass-headline" aria-label="Pass rate trend">
    <p className="local-dashboard-caption ins-pass-line"><span>Pass rate · latest returned runs</span> <strong data-field-unavailable={current.passRate === null}>{rate}</strong> <span className="ins-pass-coverage" data-field-tone="basis">{verdictCoverage(current.passed + current.failed, current.runs)}</span></p>
    {deltaText !== null && <p className="local-dashboard-caption ins-pass-delta" data-field-unavailable={comparison?.passRateDeltaPoints === null}>{deltaText}</p>}
    {part === 'all' && trend}
  </section>;
}

function windowFromContext(value: 'all' | 'today' | InsightsWindowValue | null, fallback: ActivityWindow): ActivityWindow {
  if (value === 'all') return { kind: 'all' };
  if (value === 'today') return { kind: 'days', days: 1 };
  return value?.window ?? fallback;
}

function customRangeDays(start: string, end: string): string[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) return [];
  const first = Date.parse(`${start}T00:00:00Z`);
  const last = Date.parse(`${end}T00:00:00Z`);
  if (!Number.isFinite(first) || !Number.isFinite(last) || last < first) return [];
  // OMN-24616 AC3: every day of the range, with no 30-day cap.
  const count = Math.floor((last - first) / 86_400_000) + 1;
  return Array.from({ length: count }, (_, index) => new Date(first + index * 86_400_000).toISOString().slice(0, 10));
}

function selectedRuns(runs: readonly InsightRun[], now: number, window: ActivityWindow): InsightRun[] {
  if (window.kind === 'all') return [...runs];
  if (window.kind === 'days') return windowRuns(runs, now, window.days);
  if (window.start === '' || window.end === '' || window.end < window.start) return [];
  return runs.filter(run => run.day !== null && run.day >= window.start && run.day <= window.end);
}

function plottedDays(runs: readonly InsightRun[], now: number, window: ActivityWindow, servedDays: readonly ServedDay[] | null = null): string[] {
  if (window.kind === 'days') return windowDays(now, window.days);
  if (window.kind === 'custom') return customRangeDays(window.start, window.end);
  // OMN-21970 AC2: with served per-day totals, All is every day from the oldest served day with runs to today, with no
  // 30-day cap, so the drawn runs add up to every served run (the measured store spans 35 days). Without them the
  // existing presentation cap stays, since the rows alone cannot show the whole history.
  const oldestServed = (servedDays ?? []).filter(day => day.runs > 0).map(day => day.day).sort()[0];
  if (oldestServed !== undefined) {
    const today = Date.parse(`${new Date(now).toISOString().slice(0, 10)}T00:00:00Z`);
    const span = Math.round((today - Date.parse(`${oldestServed}T00:00:00Z`)) / 86_400_000) + 1;
    return windowDays(now, Math.max(span, allTimeDays(runs, now)));
  }
  return windowDays(now, allTimeDays(runs, now));
}

/**
 * OMN-21970 AC2, AC4: each plotted day's runs, verdicts and tokens from the served per-day totals, which count every
 * run of the day; a day the totals do not list had no runs. Spend and duration stay counted from the page's rows.
 */
function withServedTotals(days: readonly InsightDay[], servedDays: readonly ServedDay[] | null): InsightDay[] {
  if (servedDays === null) return [...days];
  const byDay = new Map(servedDays.map(day => [day.day, day]));
  return days.map(day => {
    const served = byDay.get(day.day);
    if (!served) {
      return { ...day, runs: 0, passed: 0, failed: 0, unrecorded: 0, passRate: null,
        tokensIn: 0, tokensOut: 0, tokensInUnmeasured: 0, tokensOutUnmeasured: 0 };
    }
    return {
      ...day,
      runs: served.runs, passed: served.passed, failed: served.failed, unrecorded: served.unrecorded,
      // OMN-24616 AC2: a 0-1 share, as summary() holds it.
      passRate: served.passed + served.failed > 0 ? served.passed / (served.passed + served.failed) : null,
      tokensIn: served.tokensIn, tokensOut: served.tokensOut,
      tokensInUnmeasured: served.tokensInUnmeasured, tokensOutUnmeasured: served.tokensOutUnmeasured,
    };
  });
}

function seriesForDays(runs: readonly InsightRun[], days: readonly string[]) {
  return days.map(day => ({ day, ...summary(runs.filter(run => run.day === day)) }));
}

function windowCaption(window: ActivityWindow): string {
  if (window.kind === 'all') return 'All served dates';
  if (window.kind === 'days') return window.days === 1 ? '1 UTC day' : `last ${window.days} UTC days`;
  if (window.start === '' || window.end === '') return 'Custom UTC date range';
  if (window.end < window.start) return 'Invalid UTC date range';
  return `${window.start} through ${window.end} UTC`;
}

function ChartHeading({ title, concept, detail }: { title: string; concept: string; detail: string }) {
  return <div className="ins-card-head"><h3 className="ins-title"><ConceptIcon concept={concept} label={title} size={16} />{title}</h3><span className="ins-note">{detail}</span></div>;
}

function usd(value: number | null): string {
  return value === null ? NOT_MEASURED : formatDashboardUsd(value);
}

function delta(value: number | null, format: (value: number) => string): string {
  if (value === null) return 'Previous window unavailable';
  return `${value > 0 ? '+' : ''}${format(value)} vs previous window`;
}

function RunWindowKpis({ runs, decisions, label, comparisonEnabled, now, days, uncovered = false, readBackTo }: {
  runs: InsightRun[]; decisions: readonly unknown[]; label: string; comparisonEnabled: boolean; now: number; days: number;
  /** OMN-26665 AC5: the rows read do not reach the window's first day, so neither figure is the window's. */
  uncovered?: boolean;
  readBackTo?: string | null;
}) {
  const comparison = comparisonEnabled ? compareWindow(decisions, now, days, readBackTo) : null;
  const selectedLabel = label;
  const durationMissing = runs.filter(run => run.durationMs === null).length;
  const summaryNow = summary(runs);
  const runDelta = !comparisonEnabled ? null
    : comparison?.previousComplete && comparison.runsDelta !== null
      ? delta(comparison.runsDelta, value => `${value} runs`) : 'Previous window not fully returned';
  const medianDelta = !comparisonEnabled ? null
    : comparison?.previousComplete && comparison.medianLatencyDelta !== null
      ? delta(comparison.medianLatencyDelta, value => `${value < 0 ? '-' : ''}${duration(Math.abs(value))}`) : 'Previous window not fully returned';
  const median = uncovered || summaryNow.medianLatency === null ? NOT_MEASURED : duration(summaryNow.medianLatency);
  return (
    <section className="ins-window-kpis ins-window-kpis--runs" aria-label={`Runs in ${selectedLabel}`}>
      <KpiTile tone="count" label="Runs" value={uncovered ? NOT_MEASURED : count(summaryNow.runs)} unavailable={uncovered}><small>{uncovered ? NOT_MEASURED_FULL_WINDOW : `${selectedLabel} · counted from the returned decision rows`}</small>{!uncovered && runDelta !== null && <small>{runDelta}</small>}</KpiTile>
      <KpiTile tone="duration" label="Median duration" value={median} unavailable={uncovered || summaryNow.medianLatency === null}><small>{uncovered ? NOT_MEASURED_FULL_WINDOW : `${count(durationMissing)} duration values not measured`}</small>{!uncovered && medianDelta !== null && <small>{medianDelta}</small>}</KpiTile>
    </section>
  );
}

function MeteringWindowKpis({ current, previous, days, label, comparisonEnabled, unavailable }: {
  current: MeteringWindow; previous: MeteringWindow | null; days: number; label: string; comparisonEnabled: boolean; unavailable: string | null;
}) {
  // A window total is non-null only when every selected day has a served row (completeTotal in insight-aggregates, pinned
  // by a test), so a total alone shows the window is complete; windowComplete is read below only to word the note.
  const paidReady = unavailable === null && current.available && current.spend !== null;
  const savedReady = unavailable === null && current.available && current.saved !== null;
  const servedDayCount = current.days.filter(day => day.served).length;
  const savedPct = current.saved !== null && current.counterfactual !== null && current.counterfactual > 0
    ? `${fmtFixed((current.saved / current.counterfactual * 100), 1)}% below ${current.baseline ?? 'the served baseline'}` : 'Baseline comparison not measured';
  const paidNote = unavailable ?? current.reason ?? (!current.windowComplete
    ? `${servedDayCount} of ${days} daily rows served; the selected window is incomplete.`
    : current.spend === null ? 'One or more daily spend values are not measured; paid total unavailable.'
      : `${servedDayCount} served day rows.`);
  const savedNote = unavailable ?? current.reason ?? (!current.windowComplete
    ? `${servedDayCount} of ${days} daily rows served; the selected window is incomplete.`
    : current.saved === null ? 'One or more daily savings values are not measured; saved total unavailable.'
      : `${servedDayCount} served day rows · ${savedPct}`);
  const previousComplete = comparisonEnabled && unavailable === null && current.available && current.windowComplete
    && previous !== null && previous.available && previous.windowComplete;
  const paidDelta = !comparisonEnabled ? null
    : previousComplete && current.spend !== null && previous.spend !== null
      ? delta(current.spend - previous.spend, value => usd(value)) : 'Previous window not fully returned';
  const savedDelta = !comparisonEnabled ? null
    : previousComplete && current.saved !== null && previous.saved !== null
      ? delta(current.saved - previous.saved, value => usd(value)) : 'Previous window not fully returned';
  return <section className="ins-window-kpis ins-window-kpis--metering" aria-label={`Metered spend summary for ${label}`}>
    <KpiTile tone="cost" label="You paid" value={paidReady ? usd(current.spend) : NOT_MEASURED} unavailable={!paidReady}><small>{paidNote}</small>{paidDelta !== null && <small>{paidDelta}</small>}</KpiTile>
    <KpiTile tone="savings" label="Saved" value={savedReady ? usd(current.saved) : NOT_MEASURED} unavailable={!savedReady}><small>{savedNote}</small>{savedDelta !== null && <small>{savedDelta}</small>}</KpiTile>
  </section>;
}

/**
 * AC42 All window: the served all-time row's spend, as served; no day row is summed into it. No Saved figure here:
 * the Overview keeps one savings number, its headline card (Lakshman 2026-10-21 ~19:40Z, AC37).
 */
function MeteringAllTimeKpis({ rows, label, unavailable }: { rows: readonly unknown[]; label: string; unavailable: string | null }) {
  const total = meteringAllTimeTotals(rows);
  const reason = unavailable ?? total.reason;
  const paidReady = reason === null && total.spend !== null;
  const paidNote = reason ?? (total.spend === null ? 'The all-time spend total is not measured.' : 'All-time total, as served.');
  return <section className="ins-window-kpis ins-window-kpis--metering" aria-label={`Metered spend summary for ${label}`}>
    <KpiTile tone="cost" label="You paid" value={paidReady ? usd(total.spend) : NOT_MEASURED} unavailable={!paidReady}><small>{paidNote}</small></KpiTile>
  </section>;
}

function MoneyWindowCharts({ rows, now, days, unavailable }: { rows: readonly unknown[]; now: number; days: number; unavailable: string | null }) {
  const data = aggregateMeteringWindow(rows, now, days);
  const [activeSpend, setActiveSpend] = useState<number | null>(null);
  const [activeCumulative, setActiveCumulative] = useState<number | null>(null);
  if (unavailable !== null || !data.available) {
    return <div className="ins-money-unavailable" role="status">{unavailable ?? data.reason ?? 'Daily metering data is unavailable.'}</div>;
  }
  const servedMoneyValues = data.days.flatMap(day => [day.spend, day.saved, day.counterfactual])
    .filter((value): value is number => value !== null);
  const max = Math.max(0.01, ...servedMoneyValues);
  const cumulativeValues = data.cumulativeSaved.filter((value): value is number => value !== null);
  const cumulativeMax = Math.max(0.01, ...cumulativeValues);
  const selected = activeSpend === null ? null : data.days[activeSpend]!;
  const dateLabel = (day: string) => fmtLocaleDate(new Date(`${day}T00:00:00Z`), 'en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const detail = (day: typeof data.days[number]) => `${dateLabel(day.day)} · Paid ${usd(day.spend)} · Saved ${usd(day.saved)} · All-cloud ${usd(day.counterfactual)}`;
  return (
    <ChartSection concept="spend-daily" title="Daily paid vs all-cloud">
      <figure className="local-chart ins-money-chart" aria-label="Spend vs all-cloud">
        <ChartHeading concept="spend-daily" title="Spend vs all-cloud" detail={`${days === 1 ? 'Today (UTC)' : `Last ${days} UTC days`} · ${data.baseline ?? 'baseline not recorded'}`} />
        {selected && <p className="ins-readout" role="status">{detail(selected)}</p>}
        <SpendColumns label="Spend vs all-cloud by UTC day" max={max} onHover={setActiveSpend} days={data.days.map(day => ({
          key: day.day, ariaLabel: detail(day), dayText: dateLabel(day.day), spend: day.spend, saved: day.saved, baseline: day.counterfactual,
          valuesText: `${day.spend === null ? 'Paid not measured' : usd(day.spend)} · ${day.saved === null ? 'saved not measured' : `${usd(day.saved)} saved`}` }))} />
        <figcaption>Saved uses the served daily savings value. {data.windowComplete ? 'Returned rows cover the selected window.' : 'The returned rows do not cover the full selected window.'}{data.days.some(day => day.served && day.saved === null) ? ' At least one served day has no recorded savings value.' : ''}</figcaption>
      </figure>
      <figure className="local-chart ins-cumulative-chart" aria-label="Cumulative savings">
        <ChartHeading concept="savings" title="Cumulative savings" detail={`${days === 1 ? 'Today (UTC)' : `Last ${days} UTC days`} · ${data.baseline ?? 'baseline not recorded'}`} />
        <p className="ins-readout" role="status">{activeCumulative === null ? `${data.windowComplete && data.saved !== null ? 'Window total' : 'Served rows only · cumulative incomplete'}: ${usd(data.cumulativeSaved[data.cumulativeSaved.length - 1] ?? null)}` : `${dateLabel(data.days[activeCumulative]!.day)} · cumulative ${usd(data.cumulativeSaved[activeCumulative] ?? null)}${!data.days[activeCumulative]!.served ? ' · no served day row; total carried forward' : data.days[activeCumulative]!.saved === null ? ' · savings value not measured; cumulative unavailable' : ''}`}</p>
        <CumulativeColumns label="Cumulative savings by UTC day" max={cumulativeMax} onHover={setActiveCumulative}
          days={data.cumulativeSaved.map((value, index) => ({ key: data.days[index]!.day, value,
            ariaLabel: `${dateLabel(data.days[index]!.day)}: cumulative ${usd(value)}${!data.days[index]!.served ? ', no served day row; prior total carried forward' : data.days[index]!.saved === null ? ', savings value not measured' : ''}` }))} />
        <figcaption>Missing rows carry the prior total forward. A served row without a savings value makes the cumulative total unavailable from that day onward.</figcaption>
      </figure>
    </ChartSection>
  );
}

/** Savings figures in this child come only from the separately declared Overview metering binding. */
export function MeteringActivityInsights({ rows, now, unavailable, window, display = 'all' }: {
  rows: readonly unknown[]; now: number; unavailable: string | null; window: ActivityWindow; display?: 'all' | 'kpis' | 'charts';
}) {
  // OMN-24616 AC3: All time charts every served day, from the oldest served day row to today, with no 30-day cap.
  const days = window.kind === 'days' ? window.days : meteringSpanDays(rows, now);
  const label = windowCaption(window);
  // AC42 (Lakshman 2026-10-21 ~19:10Z, ~19:40Z): All shows the served all-time row's spend only; a custom range sums
  // its served day rows.
  // The daily charts draw the rolling windows and All time; a custom range shows its totals only.
  const chartUnavailable = window.kind !== 'custom' ? unavailable
    : 'Daily metering charts are drawn for the rolling windows and All time.';
  const kpis = () => {
    if (window.kind === 'all') return <MeteringAllTimeKpis rows={rows} label={label} unavailable={unavailable} />;
    if (window.kind === 'custom') {
      const range = aggregateMeteringRange(rows, window.start, window.end);
      return <MeteringWindowKpis current={range} previous={null} days={range.days.length} label={label} comparisonEnabled={false} unavailable={unavailable} />;
    }
    return <MeteringWindowKpis current={aggregateMeteringWindow(rows, now, days)} previous={aggregateMeteringWindow(rows, now - days * 86_400_000, days)}
      days={days} label={label} comparisonEnabled unavailable={unavailable} />;
  };
  return <div className="ins-metering-activity" aria-label="Metered activity details">
    {display !== 'charts' && kpis()}
    {display !== 'kpis' && <MoneyWindowCharts rows={rows} now={now} days={days} unavailable={chartUnavailable} />}
  </div>;
}

function allTimeDays(runs: readonly InsightRun[], now: number): number {
  const days = runs.flatMap(run => (run.day === null ? [] : [Date.parse(`${run.day}T00:00:00Z`)]));
  if (days.length === 0) return 7;
  const oldest = Math.min(...days);
  const today = Date.parse(`${new Date(now).toISOString().slice(0, 10)}T00:00:00Z`);
  return Math.max(7, Math.round((today - oldest) / 86_400_000) + 1);
}

/** OMN-24616 AC3: the UTC days from the oldest served metering day row to today, at least one. */
function meteringSpanDays(rows: readonly unknown[], now: number): number {
  const starts = rows.flatMap(row => {
    const start = row !== null && typeof row === 'object' ? (row as Record<string, unknown>).window_start : undefined;
    return typeof start === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(start) ? [Date.parse(`${start}T00:00:00Z`)] : [];
  });
  if (starts.length === 0) return 1;
  const today = Date.parse(`${new Date(now).toISOString().slice(0, 10)}T00:00:00Z`);
  return Math.max(1, Math.round((today - Math.min(...starts)) / 86_400_000) + 1);
}

/** OMN-21166 part 21 AC142: mirrors `limit: 500` on onex.snapshot.projection.delegation.decisions.v1 in omnimarket's
 * node_projection_delegation contract; a read that returns this many rows may have left older runs out. */
export const DECISIONS_READ_LIMIT = 500;

/**
 * OMN-21166 part 21 AC142: the line under an Overview chart, only when the chart does not draw every run. OMN-21970
 * AC3: the latest-500 notice is gone. OMN-22168 (Lakshman 2026-11-04, "remove the 500 runs line from Runs per day"): a
 * read that could not walk every page carries no read-limit line either; only runs with no date, which no chart can
 * draw, are named.
 */
export function chartLimitLine(undatedCount: number): string | null {
  const parts: string[] = [];
  if (undatedCount > 0) parts.push(undatedCount === 1 ? '1 run has no date and is not drawn' : `${count(undatedCount)} runs have no date and are not drawn`);
  return parts.length > 0 ? parts.join(' · ') : null;
}

export function InsightsSection({ decisions, now, view = 'all', onInspectFailure, more, servedDays = null, complete = false, readBackTo, olderLoaded = false, servedFailures = null }: {
  decisions: readonly unknown[]; now: number; view?: 'all' | 'summary' | 'analysis' | 'runs' | 'tokens' | 'failures'; onInspectFailure?: (cause: string) => void;
  /** OMN-21970 AC2: delegation.daily.v1's per-day totals; when served, the daily charts draw them instead of the rows. */
  servedDays?: readonly ServedDay[] | null;
  /** OMN-21970 AC3: true when the decisions read walked every page, so the rows are every served run. */
  complete?: boolean;
  /** OMN-28687: how far back a read that stopped early goes, whatever older runs were loaded from the oldest end. */
  readBackTo?: string | null;
  /** OMN-27474 AC53: runs from the oldest end are loaded too, so the rows are not the latest ones. */
  olderLoaded?: boolean;
  /** OMN-24616 AC1: the quality gate's served failure categories; when served, the failure list shows them. */
  servedFailures?: readonly ServedFailureCategory[] | null;
  /** OMN-21166 part 13: on the summary view, further detail shown inside the section's closed "More activity". */
  more?: ReactNode;
}) {
  const pageWindow = useContext(InsightsWindowContext);
  const [ownWindow, setOwnWindow] = useState<ActivityWindow>({ kind: 'all' });
  const window = windowFromContext(pageWindow, ownWindow);
  const setWindow = pageWindow !== null && typeof pageWindow === 'object' ? pageWindow.setWindow : setOwnWindow;
  const all = toInsightRuns(decisions);
  const runs = selectedRuns(all, now, window);
  const chartDaysList = plottedDays(all, now, window, servedDays);
  // OMN-26665 AC5: a figure drawn from the rows is the window's only when the rows reach its first day; served per-day
  // totals and served failure categories do not depend on the rows, so they are drawn whatever the rows reach.
  const rowsUncovered = !windowCoverage(all, window, now, complete, readBackTo).covered;
  const rowChartsUncovered = rowsUncovered && servedDays === null;
  const rowFailuresUncovered = rowsUncovered && servedFailures === null;
  const notFullWindow = <EmptyState className="ins-empty">{NOT_MEASURED_FULL_WINDOW}</EmptyState>;
  const chartRuns = all.filter(run => run.day !== null && chartDaysList.includes(run.day));
  const chartDays = withServedTotals(seriesForDays(chartRuns, chartDaysList), servedDays);
  // OMN-28688: with no run on any day there is no day to draw; the figures beside the charts still count the runs.
  const datedCount = all.filter(run => run.day !== null).length;
  const noDays = window.kind === 'all' && servedDays === null && datedCount === 0 ? <EmptyState className="ins-empty">No runs with a date</EmptyState> : null;
  // Each row-drawn chart below is gated by the one coverage test above; served totals and categories are drawn whatever the rows reach.
  const taskMix = rowsUncovered ? notFullWindow : <TaskMix runs={runs} />;
  const passRate = noDays ?? (rowChartsUncovered ? notFullWindow : <PassRateTrend days={chartDays} />);
  const failures = servedFailures !== null ? <ServedFailureCategories categories={servedFailures} /> : rowFailuresUncovered ? notFullWindow : <FailureCauses runs={runs} onInspectFailure={onInspectFailure} />;
  const duration = rowsUncovered ? notFullWindow : <DurationHistogram runs={runs} />;
  const models = rowsUncovered ? notFullWindow : <ModelScoreboard runs={runs} />;
  const hours = noDays ?? (rowsUncovered ? notFullWindow : <ActivityHeatmap runs={runs} days={chartDaysList} window={window} />);
  // The exposure returns only its latest rows. A calendar axis is not proof
  // that earlier days contain no runs; disclose the actual received span.
  // OMN-27474 AC52: the span is of the times that place the runs, as the charts beside it draw them.
  const times = asRecords(decisions).map(runPlacedAt).filter(Number.isFinite);
  const utcTime = (time: number) => new Date(time).toISOString().slice(0, 19).replace('T', ' ');
  const servedSpan = times.length === 0 ? 'No dated runs served' : `${utcTime(Math.min(...times))}–${utcTime(Math.max(...times))} UTC`;
  const servedCount = decisions.length;
  const undatedCount = servedCount - datedCount;
  const customIncomplete = window.kind === 'custom' && (window.start === '' || window.end === '');
  const customReversed = window.kind === 'custom' && window.start !== '' && window.end !== '' && window.end < window.start;
  // OMN-21970 AC3: a complete read is every served run, so the caption no longer calls them the latest ones.
  // OMN-27474 AC53: with runs from the oldest end loaded too, they are the loaded runs, neither the latest nor all.
  const partial = !complete && olderLoaded;
  const readRuns = `${count(servedCount)} ${partial ? 'loaded' : 'served'} runs`;
  const wholeRead = window.kind === 'all' ? runs.length === servedCount : window.kind === 'custom' && (customIncomplete || customReversed || runs.length === 0);
  const population = `${wholeRead ? `${complete || partial ? '' : 'Latest '}${readRuns}`
    : `${count(runs.length)} of the ${complete || partial ? '' : 'latest '}${readRuns}`} · ${windowCaption(window)}`;
  // OMN-28688: All time counts a run with no readable time, as the Runs table lists it; a window of days leaves it out.
  const undated = undatedCount > 0 ? ` · ${count(undatedCount)} undated ${undatedCount === 1 ? 'row' : 'rows'} ${window.kind === 'all' ? 'counted, on no day' : 'excluded'}` : '';
  const limitLine = chartLimitLine(undatedCount);
  const earlier = complete ? '' : partial ? ' · Runs not loaded are not included' : ' · Earlier activity is not included';
  // A panel that draws days only (the Overview's Runs and Tokens per day) has nothing to draw when no run has a day.
  const shownCount = window.kind === 'all' && (view === 'runs' || view === 'tokens') ? datedCount : runs.length;
  const emptyMessage = customIncomplete ? 'Choose both UTC dates for this range'
    : customReversed ? 'End date must be on or after the start date'
      : shownCount === 0 ? window.kind === 'custom' ? 'No runs in this date range'
        : window.kind === 'all' ? 'No runs in served data'
          : window.kind === 'days' && window.days === 1 ? 'No runs today' : `No runs in the last ${window.kind === 'days' ? window.days : chartDaysList.length} days`
        : null;
  // OMN-21166 Maple grid: a slice draws one piece in its own panel; the runs panel carries the window and the population.
  if (view === 'runs' || view === 'tokens' || view === 'failures') {
    return (
      <NamedByPanel.Provider value>
      <div className="ins-section ins-section--slice">
        {/* Live review 2026-10-25: the window presets moved to the page header (ChartWindowPresets); the panel keeps its population. */}
        {view === 'runs' && limitLine !== null && <div className="ins-slice-tools">
          <p className="local-dashboard-caption ins-sub" data-testid="insights-total">{limitLine}</p>
        </div>}
        {emptyMessage !== null ? <EmptyState className="ins-empty">{emptyMessage}</EmptyState>
          : view === 'runs' ? rowChartsUncovered ? notFullWindow : <><RunsPerDay days={chartDays} />
            {/* Live review 2026-10-25: no "More activity" on Overview; part 15 AC96: no "Explore" links, the sidebar reaches Runs and Usage. */}
            </>
            : view === 'tokens' ? rowChartsUncovered ? notFullWindow : <TokensPerDay days={chartDays} />
              : servedFailures !== null ? <ServedFailureCategories categories={servedFailures} limit={5} />
                : rowFailuresUncovered ? notFullWindow : <FailureCauses runs={runs} limit={5} onInspectFailure={onInspectFailure} />}
      </div>
      </NamedByPanel.Provider>
    );
  }
  return (
    <div className={`ins-section${view === 'summary' ? ' ins-section--summary' : ''}`} aria-label="Insights" role="group">
      {view !== 'analysis' && (
        <div className="local-dashboard-filters ins-range" role="group" aria-label="Activity window">
          <div className="ins-range-presets" role="group" aria-label="Quick ranges">
            <button type="button" data-window="all" aria-pressed={window.kind === 'all'} onClick={() => setWindow({ kind: 'all' })}>All</button>
            {RANGES.map(range => <button key={range.days} type="button" data-window={range.days} aria-pressed={window.kind === 'days' && window.days === range.days} onClick={() => setWindow({ kind: 'days', days: range.days })}>{range.label}</button>)}
          </div>
          <div className="ins-custom-range">
            <label><span>Start date (UTC)</span><input type="date" aria-label="Start date (UTC)" value={window.kind === 'custom' ? window.start : ''} onChange={event => setWindow({ kind: 'custom', start: event.target.value, end: window.kind === 'custom' ? window.end : '' })} /></label>
            <label><span>End date (UTC)</span><input type="date" aria-label="End date (UTC)" value={window.kind === 'custom' ? window.end : ''} onChange={event => setWindow({ kind: 'custom', start: window.kind === 'custom' ? window.start : '', end: event.target.value })} /></label>
          </div>
        </div>
      )}
      <p className="local-dashboard-caption ins-sub" data-testid="insights-total">{population}{undated}{view === 'summary' ? null : <> · Row timestamps: {servedSpan}{earlier}{window.kind === 'days' || view !== 'all' ? '' : ' · Comparisons with the previous window appear for 1, 7, 15 and 30 days'}</>}</p>
      {emptyMessage !== null ? <EmptyState className="ins-empty" aria-label="Insights">{emptyMessage}</EmptyState> : (
        <div className="overview-chart-sections">
          {view === 'all' && <RunWindowKpis readBackTo={readBackTo} runs={runs} decisions={decisions} now={now} days={window.kind === 'days' ? window.days : chartDaysList.length} label={windowCaption(window)} comparisonEnabled={window.kind === 'days'} uncovered={rowsUncovered} />}
          {view !== 'analysis' && <ChartSection concept="activity" title="Activity over time">{noDays ?? (rowChartsUncovered ? notFullWindow : <><RunsPerDay days={chartDays} /><TokensPerDay days={chartDays} /></>)}</ChartSection>}
          {view === 'summary' && <ChartSection concept="quality-outcomes" title={servedFailures !== null ? 'Failed checks by category' : 'Why runs failed'}>{servedFailures !== null
            ? <ServedFailureCategories categories={servedFailures} limit={3} /> : rowFailuresUncovered ? notFullWindow : <FailureCauses runs={runs} limit={3} />}</ChartSection>}
          {/* Lakshman 2026-11-05 ("run page should be fully organised and logically ... visually attractive"): on Runs the six
              analysis charts are one full-width row of tabs, one big chart at a time, as the run charts above them; each
              hint counts what that chart draws, never a computed figure. */}
          {view === 'analysis' && (() => {
            const plural = (value: number, word: string) => `${formatDashboardCount(value)} ${word}${value === 1 ? '' : 's'}`;
            const distinct = (pick: (run: InsightRun) => string | null) => new Set(runs.map(pick).filter((value): value is string => value !== null)).size;
            return <DashboardTabs label="Run analysis" param="insight" tabs={[
              { id: 'tasks', label: 'Tasks', tone: 'var(--ds-field-task)', icon: <ListChecks size={18} />,
                hint: rowsUncovered ? NOT_MEASURED : plural(distinct(run => run.task), 'task type'), panel: () => taskMix },
              { id: 'pass-rate', label: 'Pass rate per day', tone: 'var(--ds-field-pass-rate-daily)', icon: <CircleCheck size={18} />,
                hint: rowChartsUncovered ? NOT_MEASURED : plural(chartDays.length, 'day'), panel: () => passRate },
              { id: 'failures', label: 'Why runs failed', tone: 'var(--ds-field-failures)', icon: <TriangleAlert size={18} />,
                hint: rowsUncovered ? NOT_MEASURED : plural(runs.filter(run => run.status === 'failed').length, 'failed run'), panel: () => failures },
              { id: 'duration', label: 'How long runs take', tone: 'var(--ds-field-duration)', icon: <Timer size={18} />,
                hint: rowsUncovered ? NOT_MEASURED : `${formatDashboardCount(runs.filter(run => run.durationMs !== null).length)} timed`, panel: () => duration },
              { id: 'models', label: 'Model scoreboard', tone: 'var(--ds-field-quality-model)', icon: <Bot size={18} />,
                hint: rowsUncovered ? NOT_MEASURED : plural(distinct(run => run.model), 'model'), panel: () => models },
              { id: 'hours', label: 'When runs happen', tone: 'var(--ds-field-activity-hourly)', icon: <Clock3 size={18} />,
                hint: 'By UTC hour', panel: () => hours },
            ]} />;
          })()}
          {view === 'all' && <>
          {/* Part 18 AC119, AC121: runs by model and by tier are Overview's Model usage and Tier mix, and the outcome donut
              repeats the Runs headline cards, so none is drawn here. */}
          <ChartSection concept="routing-workload" title="Routing and workload">{taskMix}</ChartSection>
          <ChartSection concept="quality-outcomes" title="Quality and outcomes">{passRate}{failures}</ChartSection>
          <ChartSection concept="performance-model" title="Performance by model">{duration}{models}</ChartSection>
          <ChartSection concept="activity-hourly" title="Activity by UTC hour">{hours}</ChartSection>
          </>}
        </div>
      )}
      {view === 'summary' && emptyMessage === null && (
        <div className="local-more local-more--open" data-section="More activity">
          <p className="local-dashboard-caption ins-sub">{population}{undated} · Row timestamps: {servedSpan}{earlier}{window.kind === 'days' ? '' : ' · Comparisons with the previous window appear for 1, 7, 15 and 30 days'}</p>
          <RunWindowKpis readBackTo={readBackTo} runs={runs} decisions={decisions} now={now} days={window.kind === 'days' ? window.days : chartDaysList.length} label={windowCaption(window)} comparisonEnabled={window.kind === 'days'} uncovered={rowsUncovered} />
          {more}
        </div>
      )}
    </div>
  );
}
