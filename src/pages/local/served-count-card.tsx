// OMN-25104 AC3, OMN-25103 AC2/AC3: a headline figure that is a count of the rows one served projection holds.
// The figure comes from the served rows alone; the card keeps no list or count of its own. A read that failed, or
// served no rows, shows Not measured with the reason, never 0: an unread or empty store is not a measured zero.
import { useFrameStore } from '@/store/store';
import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import type { WorkFiguresReader } from '@/services/feature-flag-service';
import { NOT_MEASURED } from '@/theme/format';
import { Flag, Zap } from '@/theme/design-system/icons';
import { ColumnTip } from '@/theme/design-system/components';

export type ServedRows = readonly Record<string, unknown>[];

function hasText(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

/** Done items served by done-items.v1: one row per ticket, so the figure is the row count (null if none or a row is unkeyed). */
export function doneItemsCount(rows: ServedRows): number | null {
  return rows.length > 0 && rows.every(row => hasText(row.ticket)) ? rows.length : null;
}

/**
 * Changes running, from floor-integration-rows.v1: one row per merged change, so the figure is the number of rows
 * whose state is running (null if none were served or a row has no state). Served rows with none running are a measured 0.
 */
export function runningRowsCount(rows: ServedRows): number | null {
  return rows.length > 0 && rows.every(row => hasText(row.state)) ? rows.filter(row => row.state === 'running').length : null;
}

/**
 * One figure as a chip on Overview's status line (OMN-25104 AC10, AC15). The chip is a button: what it counts, and why it
 * is not measured, are in its accessible name, and the kit tooltip shows them on hover, keyboard focus and tap.
 */
const IDENTITY = {
  Done: { id: 'overview-done', tone: 'completion', Icon: Flag, counts: 'Counts tickets the work ledger records as done. A merge alone does not count.' },
  Running: { id: 'overview-running', tone: 'execution', Icon: Zap, counts: 'Counts merged changes whose newest reading says running.' },
} as const;

/** The chip's accessible name already holds what the tooltip says, so the tooltip's own description is dropped: said once. */
function ChipButton({ 'aria-describedby': _said, ...rest }: ComponentProps<'button'>) {
  return <button type="button" {...rest} />;
}

export function ServedCountCard({ label, rows, failure, count, pending = false, emptyCaption = 'The read returned no rows.', truncated = false }: {
  label: keyof typeof IDENTITY;
  rows: ServedRows;
  failure: { reason: string } | null;
  count: number | null;
  pending?: boolean;
  emptyCaption?: string;
  /** The exposure said this read is one page of a longer list: a count of its rows would be short, so none is shown. */
  truncated?: boolean;
}) {
  const { id, tone, Icon, counts } = IDENTITY[label];
  // OMN-27474 spec r5 AC13: one plain sentence for a failed read; the technical reason only with developer tools on.
  const developer = useFrameStore((state) => state.showDeveloperTools);
  const reason = pending ? null : failure
    ? `This figure could not be read just now.${developer && failure.reason.trim() !== '' ? ` Technical detail: ${failure.reason.trim().replace(/\.+$/, '')}.` : ''}`
    : truncated
      ? 'The read returned one page of a longer list, so a count of it would be short.'
      : rows.length === 0
        ? emptyCaption
        : count === null
          ? 'A served row is missing the field the count needs.'
          : null;
  const figure = pending ? 'loading…' : reason === null ? String(count) : NOT_MEASURED;
  const explain = reason === null ? counts : `${reason} ${counts}`;
  return (
    <span className="local-work-figure" data-component={id} aria-busy={pending}>
      <ColumnTip tone={tone} tip={explain}>
        <ChipButton className="local-status-chip" data-tone={tone} data-measured={!pending && reason === null}
          aria-label={`${label}: ${figure}${/[.…]$/.test(figure) ? '' : '.'} ${explain}`}>
          <Icon size={14} aria-hidden="true" data-semantic-concept={`status:${tone}`} />
          <span>
            <span>{`${label}:`}</span>{' '}
            <span data-part="figure" data-measured={!pending && reason === null}>{figure}</span>
          </span>
          {reason !== null && <>{' '}<span className="local-visually-hidden" data-part="reason">{reason}</span></>}
        </ChipButton>
      </ColumnTip>
    </span>
  );
}

/**
 * The work figures after the run facts (OMN-25104 AC15). The divider is drawn only while both stand on one line; it takes
 * no room of its own, so drawing it can never move the chips to another line.
 */
export function WorkFigures({ children }: { children: ReactNode }) {
  const group = useRef<HTMLDivElement>(null);
  const [oneLine, setOneLine] = useState(false);
  useLayoutEffect(() => {
    const own = group.current;
    const facts = own?.previousElementSibling;
    if (!own || !facts) return;
    const read = () => {
      const last = facts.lastElementChild?.getBoundingClientRect();
      const first = own.querySelector('.local-status-chip')?.getBoundingClientRect();
      setOneLine(!!last && !!first && first.left > last.right && Math.abs(last.top - first.top) < 4);
    };
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(read);
    for (const node of [own, facts, own.parentElement!]) observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={group} className="local-work-figures" role="group" aria-label="Work figures">
      {oneLine && <span className="local-work-divider" data-part="divider" aria-hidden="true" />}
      {children}
    </div>
  );
}

/**
 * OMN-26044: the work figures show or hide by one setting. Absent while the setting is being read, and when it is off;
 * an unreadable setting leaves the local default (on), never an error, and nothing else on the page moves.
 */
export function WorkFiguresGate({ reader, children }: { reader: WorkFiguresReader; children: ReactNode }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    let live = true;
    reader().then(value => live && setVisible(value), () => live && setVisible(true));
    return () => { live = false; };
  }, [reader]);
  return visible ? <>{children}</> : null;
}
