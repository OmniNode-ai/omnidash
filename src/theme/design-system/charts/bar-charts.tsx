import { formatDashboardCount, formatFullCount } from '@/theme/format';
import { NOT_MEASURED } from '@/theme/format';
import { formatDashboardUsd } from '@/theme/format';
import { formatDuration } from '@/theme/format';
import { shortRunId } from '@/components/dashboard/event-dash/primitives';
import { useEffect, useId, useState } from 'react';
import { ChartEmpty, ChartHeading, ChartTable } from './frame';
import { SwatchToggles } from './legend';
import { Link, useLocation, useSearch } from 'wouter';
import { runsViewToCarry, workflowHref } from '@/navigation/workflow-url-state';
import { useThemeName } from '@/theme';
import { EChart } from './echarts-lazy';
import { tokenHex, tokenValue, type TokenName } from '@/theme/design-system/color';
import { localeDate as fmtLocaleDate, localeString as fmtLocaleString } from '@/theme/format';
import { exactMs, formatShortDay } from '@/theme/format';


/** Motion is a rendering preference, not a CSS-only effect: ECharts also obeys it. */
function useChartMotion() {
  const [reduced, setReduced] = useState(() => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    if (typeof matchMedia === 'undefined') return;
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReduced(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  // The aria module stays on for keyboard users; its generated description is off (the figure names the chart) and it draws
  // no decal, since bars are solid (part 28 AC180).
  return { reduced, option: { animation: !reduced, animationDuration: reduced ? 0 : 250, animationDurationUpdate: reduced ? 0 : 180,
    aria: { enabled: true, label: { enabled: false }, decal: { show: false } } } };
}

/**
 * OMN-21166 part 28 AC180 (Paradev and Entire): every bar is a solid flat fill in its series' colour, as the Overview bars
 * are drawn; no hatch.
 */
export function flatBar(colour: string, borderRadius: readonly number[]) {
  return { color: colour, borderColor: colour, borderWidth: 0, borderRadius: [...borderRadius] };
}

/**
 * OMN-22168: every chart bar rounds its end by one token, --ds-radius-bar, so no chart picks its own corners. A column
 * rounds its top two corners; a horizontal bar rounds its right two. Outside a browser the token's 3px is used.
 */
export function barRadius(direction: 'vertical' | 'horizontal' = 'vertical'): number[] {
  const read = typeof document === 'undefined' ? NaN : parseFloat(tokenValue('--ds-radius-bar'));
  const r = Number.isFinite(read) ? read : 3;
  return direction === 'horizontal' ? [0, r, r, 0] : [r, r, 0, 0];
}

/**
 * Lakshman 2026-11-05 ("use all places this type of bargraph like water filled"): every bar stands in a track that runs
 * the plot's full height (or length), in the line colour, so a bar reads as a fill against the whole. ECharts draws it
 * behind each bar from the same radius.
 */
function barTrack(direction: 'vertical' | 'horizontal' = 'vertical') {
  return { showBackground: true, backgroundStyle: { color: tone('--ds-line'), borderRadius: barRadius(direction) } };
}

/** A served UTC day (YYYY-MM-DD) as every day axis names it, e.g. Oct 13 (part 28 AC185); any other text is kept. */
export function dayAxisLabel(day: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(day)
    ? fmtLocaleDate(new Date(`${day}T00:00:00Z`), 'en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
    : day;
}

function RunInspector({ runs, describe }: { runs: readonly ListedRun[]; describe?: (run: ListedRun) => string }) {
  const [selected, setSelected] = useState('');
  // OMN-24616 AC7: opened from a chart on Runs, the run page leads back to that Runs view (review 517 finding 11).
  const [path] = useLocation();
  const backTo = runsViewToCarry(path, useSearch());
  const id = useId();
  const run = runs.find(item => item.id === selected);
  // The full identity, never a bar index, survives a refresh. A removed run clears selection.
  useEffect(() => { if (!runs.some(item => item.id === selected)) setSelected(''); }, [runs, selected]);
  return <div className="local-chart-inspector">
    <label htmlFor={id}>Inspect run</label><select id={id} value={run ? selected : ''} onChange={event => setSelected(event.target.value)}>
      <option value="">Choose a listed run</option>
      {/* The short id the run table shows (the whole id is the option's value and title, and is in the detail once
          chosen), so the list stays as narrow as its control (Lakshman 2026-11-05). */}
      {runs.filter(item => item.id !== null).map((item, index) => <option key={`${item.id}-${index}`} value={item.id!} title={item.id!}>{shortRunId(item.id!)} · {item.model}</option>)}
    </select>
    {run && <div className="local-chart-detail" role="status"><span><strong>{run.model}</strong><span className="local-chart-detail-id">{run.id}</span></span>
      <span>{describe ? describe(run) : `${run.status} · ${point(run.duration).served === null ? NOT_MEASURED : formatDuration(point(run.duration).served)}`}</span>
      <Link href={workflowHref(run.id!, backTo)} className="local-chart-open">Open run</Link></div>}
  </div>;
}

type Row = Record<string, unknown>;

/** What a day row with no baseline model is grouped under; the table beside the chart uses the same words. */
export const UNRESOLVED_BASELINE = 'an unresolved baseline';

/** A column the page declares for the panel: the chart plots the declared money columns and names no field itself. */
export interface DeclaredChartColumn {
  key: string;
  header: string;
  format?: string | null;
}

export interface ServedSeries {
  /** The declared column this series plots. */
  key: string;
  /** The declared column's header. */
  name: string;
  /** One entry per served day row: the served decimal as a number, or null where the row carries no figure. */
  values: Array<number | null>;
  /** The served text of each value, for the tooltip; null where the row carries no figure. */
  served: Array<string | null>;
}

export interface SpendByDayGroup {
  baseline: string;
  /** window_start of each served day row, in the order served. */
  days: string[];
  series: ServedSeries[];
}

function isRow(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Text for a tooltip. The chart library puts a tooltip formatter's result into the page as HTML, so every piece of
 * text a formatter writes goes through here first: a served run id, model, day or figure, and a declared header, are
 * shown as the text they are and never become elements. The library's own series marker is HTML and is not passed in.
 */
function asText(value: unknown): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * A served decimal as a point: its number and its served text. Anything that is not a finite number is a gap. Only a
 * number or a decimal written as text is read: a list or an object is not a figure, even though a list holding one
 * number turns into that number's text.
 */
function point(value: unknown): { value: number | null; served: string | null } {
  if (typeof value !== 'number' && typeof value !== 'string') return { value: null, served: null };
  const served = String(value).trim();
  const number = served === '' ? Number.NaN : Number(served);
  return Number.isFinite(number) ? { value: number, served } : { value: null, served: null };
}

/**
 * metering-summary.v1's day rows shaped for a chart (OMN-21015 U2): one group per baseline model, each day row a
 * point, in the order served. Nothing is summed, sorted or filled in: the all-time row is not a day, a figure the row
 * does not carry is a gap, and two baselines are never joined, because their modelled figures are priced differently.
 *
 * Which figures are plotted is the page's declaration, not this module's choice: one series per declared column whose
 * format is currency, in declared order, under its declared header. So this code names no figure (the OMN-19980 guard
 * allows a savings field to be read only through a contract), and a column the page does not declare is never drawn.
 */
export function spendByDayGroups(columns: readonly DeclaredChartColumn[], rows: readonly unknown[]): SpendByDayGroup[] {
  const plotted = columns.filter((column) => column.format === 'currency');
  if (plotted.length === 0) return [];
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    if (!isRow(row) || row.window_kind !== 'day') continue;
    const baseline = row.baseline_model === null || row.baseline_model === undefined || row.baseline_model === ''
      ? UNRESOLVED_BASELINE
      : String(row.baseline_model);
    groups.set(baseline, [...(groups.get(baseline) ?? []), row]);
  }
  return [...groups.entries()].map(([baseline, days]) => ({
    baseline,
    days: days.map((row) => String(row.window_start ?? '')),
    series: plotted.map(({ key, header }) => {
      const points = days.map((row) => point(row[key]));
      return { key, name: header, values: points.map((p) => p.value), served: points.map((p) => p.served) };
    }),
  }));
}

/** A theme colour as the hex a chart library can animate; the token stays the source (src/theme/design-system/color.ts). */
function tone(token: string): string {
  return tokenHex(token as TokenName);
}

/**
 * OMN-22168: every chart tooltip in the page's theme. The chart library draws a white box by default, which stayed
 * white in the dark theme (live review 2026-11-04).
 */
export function tooltipSkin() {
  return { backgroundColor: tone('--ds-surface'), borderColor: tone('--ds-line-strong'), textStyle: { color: tone('--ds-ink') } };
}

/**
 * One colour per plotted series, by its place among the plotted columns, unless the panel says which of the four
 * colours each takes (`places`, 1 to 4). A panel says so when it plots a figure another panel also plots, so the
 * figure is one colour on every page: Savings is the third colour on Overview and is given the third on Usage, where
 * it is the only series. Hiding a series moves no other's colour. The colours are the theme's chart colours (blue,
 * orange-red, teal, yellow), which differ in hue.
 */
function seriesColours(count: number, places: readonly number[] | undefined): string[] {
  // Place 5 is the savings identity colour, the colour of the Savings headline card (OMN-21166 live review 2026-10-25).
  const palette = [tone('--ds-chart-1'), tone('--ds-chart-4'), tone('--ds-chart-2'), tone('--ds-chart-3'),
    tone('--ds-field-savings')];
  return Array.from({ length: count }, (_, index) => {
    const place = places?.[index];
    // The default cycle is the four chart colours; the savings colour is only ever asked for by place.
    const chosen = typeof place === 'number' && Number.isInteger(place) && place >= 1 && place <= palette.length ? place - 1 : index % 4;
    return palette[chosen]!;
  });
}

/**
 * A tick of the value axis. The origin carries no label: on these pages a zero is something a reader must be able to
 * trust as measured, and an axis origin is not a figure. The baseline the bars stand on is still drawn.
 */
export function valueAxisLabel(value: number): string {
  return value === 0 ? '' : formatDashboardUsd(value);
}

/** The option for the series that are shown. The chart draws no legend: the legend is the row of buttons above it. */
function optionFor(group: SpendByDayGroup, shown: ReadonlyArray<{ series: ServedSeries; colour: string }>) {
  const text = tone('--ds-ink-2');
  const line = tone('--ds-line');
  // The chart draws its own text; without the page's font it falls back to the browser's serif.
  const fontFamily = typeof document === 'undefined' ? '' : getComputedStyle(document.body).fontFamily;
  return {
    animationDuration: 250,
    ...(fontFamily ? { textStyle: { fontFamily } } : {}),
    grid: { left: 64, right: 20, top: 16, bottom: 28 },
    tooltip: {
      ...tooltipSkin(),
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      // The tooltip shows the served text of each figure, not the number the axis needed. The chart numbers the
      // series it was handed, so the index is looked up among the shown series, not among all of them.
      formatter: (params: Array<{ seriesIndex: number; dataIndex: number; marker: string; seriesName: string }>) => {
        const index = params[0]?.dataIndex ?? 0;
        const lines = params.map((p) => {
          const served = shown[p.seriesIndex]?.series.served[index];
          return `${p.marker}${asText(p.seriesName)}: ${served === null || served === undefined ? 'Not measured' : asText(formatDashboardUsd(served))}`;
        });
        return [asText(group.days[index] ?? ''), ...lines].join('<br/>');
      },
    },
    xAxis: {
      type: 'category',
      data: group.days,
      axisLine: { lineStyle: { color: line } },
      axisTick: { show: false },
      axisLabel: { color: text, formatter: dayAxisLabel },
    },
    // (The value axis starts at the library's own zero for bars; no minimum is set here.)
    yAxis: {
      type: 'value',
      axisLabel: { color: text, formatter: valueAxisLabel },
      splitLine: { lineStyle: { color: line, type: 'dashed' } },
    },
    // A bar per served day and series, side by side. A day is one figure, not a point on a slope, so nothing is drawn
    // between two days; and the series are never stacked, because their sum is no figure the runtime serves. A day
    // with no figure has no bar.
    series: shown.map(({ series, colour }) => ({
      name: series.name,
      type: 'bar',
      data: series.values,
      barMaxWidth: 36, ...barTrack(),
      itemStyle: flatBar(colour, barRadius()),
      emphasis: { focus: 'series' },
    })),
  };
}

export const EVERY_SERIES_HIDDEN = 'Every series is hidden. Turn one on to draw the chart.';

/**
 * One baseline's chart with its legend (OMN-21015 U4). The legend is a row of buttons, one per plotted series, so it
 * is reached with Tab and worked with Enter or Space; each says whether its series is shown. What is hidden is kept
 * by the series' declared column, so a refresh of the served rows changes the points and not the reader's choice.
 */
function SpendChartFigure({ group, title, colourPlaces }: { group: SpendByDayGroup; title: string; colourPlaces?: readonly number[] }) {
  const motion = useChartMotion();
  const [day, setDay] = useState('');
  const dayId = useId();
  const selectedDay = day !== '' && group.days[Number(day)] !== undefined ? Number(day) : null;
  const dayIdentity = JSON.stringify(group.days);
  useEffect(() => setDay(''), [dayIdentity]);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const colours = seriesColours(group.series.length, colourPlaces);
  const all = group.series.map((series, index) => ({ series, colour: colours[index]! }));
  const shown = all.filter(({ series }) => !hidden.has(series.key));
  const toggle = (key: string) => setHidden((current) => {
    const next = new Set(current);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  return (
    <figure className="local-chart" aria-label={`${title} vs ${group.baseline}`} data-motion={motion.reduced ? 'reduced' : 'full'}>
      {/* Part 16 AC99: a chart of modelled figures (savings, baseline cost) says so in its unit line; measured spend does not. */}
      <ChartHeading concept="spend-daily" title="Daily comparison"
        detail={group.series.length > 0 && group.series.every(series => /savings|counterfactual/i.test(series.key))
          ? `Daily values · modelled saving against ${group.baseline}` : `Daily values · ${group.baseline}`} />
      <SwatchToggles label="Series shown" onToggle={toggle}
        series={all.map(({ series, colour }) => ({ key: series.key, label: series.name, color: colour, shown: !hidden.has(series.key) }))} />
      {shown.length === 0
        ? <ChartEmpty status>{EVERY_SERIES_HIDDEN}</ChartEmpty>
        : <ChartTable label={`${title} vs ${group.baseline}`} shape="columns" columns={['Day', ...group.series.map(series => series.name)]}
            rows={group.days.map((day, index) => [day, ...group.series.map(series => point(series.served[index]).value)])}>
            <EChart option={{ ...optionFor(group, shown), ...motion.option }} />
          </ChartTable>}
      <div className="local-chart-inspector"><label htmlFor={dayId}>Inspect day</label>
        <select id={dayId} value={selectedDay === null ? '' : day} onChange={event => setDay(event.target.value)}>
          <option value="">Choose a served day</option>
          {/* OMN-23330 AC10: days in the short form the other pages use. */}
          {group.days.map((value, index) => <option key={`${value}-${index}`} value={index}>{formatShortDay(value)}</option>)}
        </select>
        {selectedDay !== null && <div className="local-chart-detail" role="status"><strong title={group.days[selectedDay]}>{formatShortDay(group.days[selectedDay] ?? '')}</strong>
          {group.series.map(series => <span key={series.key}>{series.name}: {series.served[selectedDay] == null ? 'Not measured' : formatDashboardUsd(series.served[selectedDay])}</span>)}
        </div>}
      </div>
      <figcaption>{`${group.series.map((series) => series.name).join(', ')} per served day, against ${group.baseline}`}</figcaption>
    </figure>
  );
}

/**
 * OMN-21015 U2: baseline against actual spend per UTC day, as bars, one chart per baseline model. It draws exactly the points
 * `spendByDayGroups` shapes from the served day rows; the table under it carries the same rows as text.
 */
export function SpendByDayChart({ rows, columns, title = 'Spend per day', colourPlaces }: {
  rows: readonly unknown[];
  columns: readonly DeclaredChartColumn[];
  title?: string;
  /** Which of the four chart colours each plotted column takes, in plotted order (1 to 4); by place when left out. */
  colourPlaces?: readonly number[];
}) {
  // Re-read the theme's colours when the theme changes.
  useThemeName();
  const groups = spendByDayGroups(columns, rows);
  if (groups.length === 0) return null;
  return (
    <>
      {groups.map((group) => <SpendChartFigure group={group} title={title} colourPlaces={colourPlaces} key={group.baseline} />)}
    </>
  );
}

/** One of a run's timings, as the page hands it over: the label its tile carries and the value the run's row serves. */
export interface RunTiming {
  key: string;
  label: string;
  value: unknown;
}

export interface RunTimingBar {
  label: string;
  value: number;
  served: string;
  /** The timing's place among the timings handed over, so it keeps its colour when another is not measured. */
  place: number;
}

/**
 * A run's served timings shaped for bars (OMN-21015): one bar per timing whose served value is a duration, in the
 * order handed over. A timing the row does not carry, or one that is no duration, gets no bar and is named instead;
 * a served zero is a figure and keeps its place. Nothing is added up: the runtime serves no sum of these.
 */
export function runTimingBars(timings: readonly RunTiming[]): { bars: RunTimingBar[]; unmeasured: string[] } {
  const bars: RunTimingBar[] = [];
  const unmeasured: string[] = [];
  timings.forEach((timing, index) => {
    const { value, served } = point(timing.value);
    if (value === null || served === null || value < 0) unmeasured.push(timing.label);
    else bars.push({ label: timing.label, value, served, place: index + 1 });
  });
  return { bars, unmeasured };
}

/** A tick of the milliseconds axis, read as "5.0 s" (OMN-21166 AC55); the origin carries no label, as on the money axis. */
export function millisecondsAxisLabel(value: number): string {
  // An axis tick names whole units only: "3 min" and "30 s", never "3 min 0 s" or "30.0 s" (Lakshman 2026-11-05). A
  // tick between whole units (rare: the axis steps in round values) keeps the readout's form.
  if (value === 0) return '';
  if (value < 1000) return `${Math.round(value)} ms`;
  const seconds = value / 1000;
  if (seconds < 60 && Number.isInteger(seconds)) return `${seconds} s`;
  if (seconds >= 60 && seconds < 3600 && Number.isInteger(seconds)) {
    const minutes = Math.floor(seconds / 60);
    const rest = seconds % 60;
    return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`;
  }
  return formatDuration(value);
}

function timingOption(bars: readonly RunTimingBar[], colours: readonly string[], compact = false) {
  const text = tone('--ds-ink-2');
  const line = tone('--ds-line');
  const fontFamily = typeof document === 'undefined' ? '' : getComputedStyle(document.body).fontFamily;
  // The tooltip writes the exact duration to the whole millisecond (OMN-23330 AC9, superseding OMN-21166 AC55's raw
  // served text); the label at a bar's end reads it as a duration.
  const servedText = (index: number) => exactMs(bars[index]?.served) ?? NOT_MEASURED;
  const labelText = (index: number) => formatDuration(bars[index]?.served);
  return {
    animationDuration: 250,
    ...(fontFamily ? { textStyle: { fontFamily } } : {}),
    grid: { left: compact ? 60 : 96, right: compact ? 64 : 84, top: 6, bottom: 24 }, // room for the longest label ("1 min 10 s") at 390px
    tooltip: {
      ...tooltipSkin(),
      trigger: 'item',
      formatter: (param: { dataIndex: number; name: string; marker: string }) => `${param.marker}${asText(param.name)}: ${asText(servedText(param.dataIndex))}`,
    },
    xAxis: {
      type: 'value',
      axisLabel: { color: text, formatter: millisecondsAxisLabel, hideOverlap: true },
      splitLine: { lineStyle: { color: line, type: 'dashed' } },
    },
    // The first timing is the top row, as the tiles above read left to right.
    yAxis: {
      type: 'category',
      inverse: true,
      data: bars.map((bar) => bar.label),
      axisLine: { lineStyle: { color: line } },
      axisTick: { show: false },
      axisLabel: { color: text },
    },
    // One bar per measured timing, side by side and never stacked: the runtime serves no sum of them.
    series: [{
      type: 'bar',
      barMaxWidth: 18, ...barTrack('horizontal'),
      data: bars.map((bar, index) => ({ value: bar.value, itemStyle: flatBar(colours[index]!, barRadius('horizontal')) })),
      label: { show: true, position: 'right', color: text, ...(compact ? { width: 50, overflow: 'break', distance: 4 } : {}), formatter: (param: { dataIndex: number }) => labelText(param.dataIndex) },
    }],
  };
}

/**
 * OMN-21015: where one run's time went, as bars. A second way of showing the timings the run summary's tiles carry as
 * text; it draws exactly the bars `runTimingBars` shapes, and nothing when no timing is measured.
 */
export function RunTimingChart({ timings, title = 'Run timing', compact = false }: { timings: readonly RunTiming[]; title?: string; compact?: boolean }) {
  const motion = useChartMotion();
  // Re-read the theme's colours when the theme changes.
  useThemeName();
  const { bars, unmeasured } = runTimingBars(timings);
  if (bars.length === 0) return null;
  // Each timing its own series colour, by its place among the timings handed over (operator 2026-11-11, "use good
  // colors"): the shades of the card's one accent read as one thing, and the field palette's timing colours are one
  // brown family, so the series palette, made to be told apart in both themes, is used.
  const palette = seriesColours(timings.length, undefined);
  const colours = bars.map(bar => palette[bar.place - 1]!);
  return (
    <figure className="local-chart local-chart--timing" aria-label={title}>
      <ChartTable label={title} shape="bars" columns={['Timing', 'Duration']} rows={bars.map(bar => [bar.label, formatDuration(bar.value)])}
        rowColors={colours} rowInkColumns={[1]}>
        <EChart option={{ ...timingOption(bars, colours, compact), ...motion.option }} />
      </ChartTable>
      <figcaption>
        {`${bars.map((bar) => bar.label).join(', ')} of this run, ${bars.length === 1 ? 'as served.' : 'each as served, side by side and not added together.'}`}
        {unmeasured.length > 0 && ` No measured value to draw for: ${unmeasured.join(', ')}.`}
      </figcaption>
    </figure>
  );
}

/** One listed run, as the Runs page hands it over: who it is and the values its row serves. */
export interface ListedRun {
  /** The run's id, or null when its row records none; such a run has a bar and opens nothing. */
  id: string | null;
  status: string;
  model: string;
  duration: unknown;
  tokensIn: unknown;
  tokensOut: unknown;
  cost?: unknown;
  score?: unknown;
}

/** A run's name under its bar and in the chart's table: its short id, as its row in the Runs table shows it (OMN-27474). */
function runLabel(run: ListedRun): string {
  return run.id === null ? 'Not recorded' : shortRunId(run.id);
}

/** The same name as drawn under a bar: on two lines, so it is hardly wider than the first 8 characters alone. */
function runAxisLabel(name: string): string {
  return name.replace('…', '…\n');
}

/** The colour of a run's status, the same the status pill in its row carries. */
// OMN-22168 (Lakshman 2026-11-05, "each unique thing has a unique colour and vice versa"): a passed or failed run is the
// same pass and fail concept the Pass rate and Failed cards wear, not a second green and red.
function statusColour(status: string): string {
  if (status === 'passed') return tone('--ds-field-pass');
  if (status === 'failed') return tone('--ds-field-fail');
  return tone('--ds-ink-3');
}

/** A tick of a count axis; the origin carries no label, as on the money axis. */
export function countAxisLabel(value: number): string {
  // Axis coordinates can be fractional even when every recorded count is an integer.
  return value === 0 ? '' : fmtLocaleString(value, 'en-US');
}

/** What both run charts share: the page's text colours and font, the runs along the bottom, the value axis. */
function runChartFrame(runs: readonly ListedRun[], axisLabel: (value: number) => string) {
  const text = tone('--ds-ink-2');
  const line = tone('--ds-line');
  const fontFamily = typeof document === 'undefined' ? '' : getComputedStyle(document.body).fontFamily;
  return {
    animationDuration: 250,
    ...(fontFamily ? { textStyle: { fontFamily } } : {}),
    grid: { left: 64, right: 16, top: 12, bottom: 42 },
    xAxis: {
      type: 'category',
      data: runs.map(runLabel),
      axisLine: { lineStyle: { color: line } },
      axisTick: { show: false },
      axisLabel: { color: text, formatter: runAxisLabel },
    },
    yAxis: {
      type: 'value',
      axisLabel: { color: text, formatter: axisLabel },
      splitLine: { lineStyle: { color: line, type: 'dashed' } },
    },
  };
}

/** The first lines of a run's tooltip: which run it is, in full, then its status and model, each as text. */
function runTooltipHead(run: ListedRun | undefined): string[] {
  if (run === undefined) return [];
  return [asText(run.id ?? 'Not recorded'), `${asText(run.status)} · ${asText(run.model)}`];
}

/** A bar opens its own run on Workflow, as the run id in its row does; a run with no recorded id opens nothing. */
function openOnClick(runs: readonly ListedRun[], onOpen: (id: string) => void) {
  return {
    click: (param: { dataIndex?: number }) => {
      const id = typeof param.dataIndex === 'number' ? runs[param.dataIndex]?.id : null;
      if (typeof id === 'string') onOpen(id);
    },
  };
}

/**
 * OMN-21015: the listed runs' durations as bars, one per run in the order handed over, coloured by the run's status.
 * A run whose row carries no duration has no bar. The key above the chart is a row of buttons, one per status among
 * the listed runs; turning one off takes that status's bars out of the drawing and nothing else: the other bars keep
 * their place and colour, and the table under the chart is not filtered by it.
 */
export function RunDurationChart({ runs, onOpen, title = 'Duration per run' }: { runs: readonly ListedRun[]; onOpen: (id: string) => void; title?: string }) {
  useThemeName();
  const motion = useChartMotion();
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const points = runs.map((run) => point(run.duration));
  if (points.every(({ value }) => value === null)) return null;
  const statuses = [...new Set(runs.map((run) => run.status))];
  const toggle = (status: string) => setHidden((current) => {
    const next = new Set(current);
    if (!next.delete(status)) next.add(status);
    return next;
  });
  const option = {
    ...runChartFrame(runs, millisecondsAxisLabel),
    ...motion.option,
    tooltip: {
      ...tooltipSkin(),
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      formatter: (params: Array<{ dataIndex: number; marker: string }>) => {
        const index = params[0]?.dataIndex ?? 0;
        const served = points[index]?.served;
        return [...runTooltipHead(runs[index]), `${params[0]?.marker ?? ''}Duration: ${served === null || served === undefined ? NOT_MEASURED : exactMs(served) ?? NOT_MEASURED}`].join('<br/>');
      },
    },
    series: [{
      name: 'Duration',
      type: 'bar',
      barMaxWidth: 28, ...barTrack(),
      data: runs.map((run, index) => ({
        value: hidden.has(run.status) ? null : points[index]!.value,
        itemStyle: flatBar(statusColour(run.status), barRadius()),
      })),
    }],
  };
  return (
    <figure className="local-chart local-chart--runs" aria-label={title} data-motion={motion.reduced ? 'reduced' : 'full'}>
      <ChartHeading title={title} concept="duration" />
      <SwatchToggles label="Statuses shown" onToggle={toggle}
        series={statuses.map(status => ({ key: status, label: status, color: statusColour(status), shown: !hidden.has(status),
          tone: status === 'passed' ? 'pass' : status === 'failed' ? 'fail' : undefined }))} />
      {statuses.every((status) => hidden.has(status))
        ? <ChartEmpty status>{EVERY_SERIES_HIDDEN}</ChartEmpty>
        : <ChartTable label={title} shape="columns" columns={['Run', 'Status', 'Duration']}
          rows={runs.map(run => [runLabel(run), run.status, point(run.duration).value === null ? null : formatDuration(run.duration)])}>
          <EChart option={option} onEvents={openOnClick(runs, onOpen)} />
        </ChartTable>}
      <RunInspector runs={runs} />
      {/* OMN-23330 AC9: the axis reads ms, s or min as the values need, so the caption names the axis, not one unit. */}
      <figcaption>Duration of each listed run, in the list&apos;s order, in the units on the axis. A bar opens its run.</figcaption>
    </figure>
  );
}

const RUN_TOKEN_SERIES: ReadonlyArray<{ key: 'tokensIn' | 'tokensOut'; name: string }> = [
  { key: 'tokensIn', name: 'Tokens in' },
  { key: 'tokensOut', name: 'Tokens out' },
];

/**
 * OMN-21015: the listed runs' tokens in and out as bars, side by side per run and never stacked: a run's row serves
 * the two counts and no sum of them. The legend works as the spend chart's does.
 */
export function RunTokensChart({ runs, onOpen, title = 'Tokens per run' }: { runs: readonly ListedRun[]; onOpen: (id: string) => void; title?: string }) {
  useThemeName();
  const motion = useChartMotion();
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  // Keep input/output identities consistent with daily charts and run metadata.
  // OMN-21970 AC8: the fallbacks are the light theme's concept colours, so a test without CSS sees the card colours.
  const colours = [tone('--ds-field-tokens-in'), tone('--ds-field-tokens-out')];
  const all = RUN_TOKEN_SERIES.map((series, index) => ({ ...series, colour: colours[index]!, points: runs.map((run) => point(run[series.key])) }));
  if (all.every((series) => series.points.every(({ value }) => value === null))) return null;
  const shown = all.filter((series) => !hidden.has(series.key));
  const toggle = (key: string) => setHidden((current) => {
    const next = new Set(current);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  const option = {
    ...runChartFrame(runs, countAxisLabel),
    ...motion.option,
    tooltip: {
      ...tooltipSkin(),
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      formatter: (params: Array<{ dataIndex: number; seriesIndex: number; marker: string; seriesName: string }>) => {
        const index = params[0]?.dataIndex ?? 0;
        const lines = params.map((param) => {
          const served = shown[param.seriesIndex]?.points[index]?.served;
          return `${param.marker}${asText(param.seriesName)}: ${served === null || served === undefined ? NOT_MEASURED : asText(formatFullCount(served))}`;
        });
        return [...runTooltipHead(runs[index]), ...lines].join('<br/>');
      },
    },
    series: shown.map((series) => ({
      name: series.name,
      type: 'bar',
      barMaxWidth: 18, ...barTrack(),
      data: series.points.map(({ value }) => value),
      itemStyle: flatBar(series.colour, barRadius()),
      emphasis: { focus: 'series' },
    })),
  };
  return (
    <figure className="local-chart local-chart--runs" aria-label={title} data-motion={motion.reduced ? 'reduced' : 'full'}>
      <ChartHeading title={title} concept="tokens" />
      <SwatchToggles label="Series shown" onToggle={toggle}
        series={all.map(series => ({ key: series.key, label: series.name, color: series.colour, tone: series.key === 'tokensIn' ? 'tokens-in' : 'tokens-out', shown: !hidden.has(series.key) }))} />
      {shown.length === 0
        ? <ChartEmpty status>{EVERY_SERIES_HIDDEN}</ChartEmpty>
        : <ChartTable label={title} shape="columns" columns={['Run', 'Tokens in', 'Tokens out']}
          rows={runs.map(run => [runLabel(run), point(run.tokensIn).value, point(run.tokensOut).value])}>
          <EChart option={option} onEvents={openOnClick(runs, onOpen)} />
        </ChartTable>}
      <RunInspector runs={runs} />
      <figcaption>Tokens in and out of each listed run, in the list&apos;s order, as served. A bar opens its run.</figcaption>
    </figure>
  );
}

/** Raw per-run measures share the table's order and never aggregate or fill missing points. */
export function RunMetricChart({ runs, onOpen, metric }: {
  runs: readonly ListedRun[]; onOpen: (id: string) => void; metric: 'cost' | 'score';
}) {
  useThemeName();
  const motion = useChartMotion();
  const cost = metric === 'cost';
  const title = cost ? 'Cost per run' : 'Quality score per run';
  const label = cost ? 'Cost' : 'Score';
  const points = runs.map(run => point(run[metric]));
  const measured = points.some(p => p.value !== null);
  const recordedCount = points.filter(p => p.value !== null).length;
  const allRecordedZero = measured && points.every(p => p.value === null || p.value === 0);
  const color = tone(cost ? '--ds-run-cost-accent' : '--ds-run-score-accent');
  const valueText = (run: ListedRun) => {
    const served = point(run[metric]).served;
    return `${label}: ${served === null ? NOT_MEASURED : cost ? formatDashboardUsd(served) : served}`;
  };
  const option = {
    ...runChartFrame(runs, value => value === 0 ? '' : cost ? formatDashboardUsd(value) : String(value)),
    ...motion.option,
    tooltip: {
      ...tooltipSkin(),
      trigger: 'axis', axisPointer: { type: 'shadow' },
      formatter: (params: Array<{ dataIndex: number }>) => {
        const run = runs[params[0]?.dataIndex ?? 0];
        return [...runTooltipHead(run), run ? asText(valueText(run)) : 'Not measured'].join('<br/>');
      },
    },
    series: [{ name: label, type: 'bar', barMaxWidth: 28, ...barTrack(),
      data: points.map(p => p.value), itemStyle: flatBar(color, barRadius()),
      emphasis: { focus: 'self', itemStyle: { opacity: 1 } },
    }],
  };
  return <figure className={`local-chart local-chart--runs local-chart--${metric}`} aria-label={title} data-motion={motion.reduced ? 'reduced' : 'full'}>
    <ChartHeading title={title} detail={cost ? 'Recorded cost · USD' : 'Recorded quality score · original scale'} concept={cost ? 'cost' : 'score'} />
    <div className="local-chart-coverage">
      <span>{formatDashboardCount(recordedCount)} of {formatDashboardCount(runs.length)} recorded</span>
      {recordedCount < runs.length && <span>{formatDashboardCount(runs.length - recordedCount)} not measured</span>}
      {allRecordedZero && <strong>{cost ? 'Recorded costs are $0.00' : 'Recorded scores are 0'}</strong>}
    </div>
    {measured ? <ChartTable label={title} shape="columns" columns={['Run', label]} rows={runs.map(run => [runLabel(run), point(run[metric]).value])}>
        <EChart option={option} onEvents={openOnClick(runs, onOpen)} />
      </ChartTable>
      : <p className="local-dashboard-empty local-chart-unmeasured">No recorded values for these runs</p>}
    <RunInspector runs={runs} describe={valueText} />
    <figcaption>{cost ? 'Session cost when served, otherwise the run’s recorded cost. USD, with no estimates.' : 'The run’s recorded score, without averaging or inferring a pass threshold.'} Current table page and filters; missing values remain gaps.</figcaption>
  </figure>;
}
