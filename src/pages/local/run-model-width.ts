// OMN-28701: how the Model column of the Runs table gives way. Split from page-runs.tsx, which holds the other widths.

/** Room for 13 characters of the monospace face and the cell's 24px of padding, so "model-35B-A3B" keeps one line. */
const MODEL_COLUMN_FLOOR_PX = 127;

/**
 * The Model column gives way where the default columns do not fit the panel, and only there: it takes the room the others
 * leave it, never under its floor and never over its own width. A longer name then wraps at its joins, and a part that is
 * still too long breaks inside the word (editorial.css). `others` is the sum of the other default columns: the added ones
 * are not counted, so Model keeps its width when they are switched on. A panel not measured yet, or not laid out (0px),
 * changes nothing.
 */
export function modelWidthInPanel(width: number, panelWidth: number | null, others: number): number {
  if (panelWidth === null || panelWidth === 0) return width;
  return Math.min(width, Math.max(MODEL_COLUMN_FLOOR_PX, Math.floor(panelWidth) - others));
}
