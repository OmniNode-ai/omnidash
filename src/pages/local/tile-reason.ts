import { formatFullCount } from '@/theme/format';
import { type Row, isMissing } from '@/pages/local/page-shared';
import { pricingLabel } from '@/pages/local/page-headline';

/**
 * OMN-27474 AC2: the one sentence a Saved or Measured tile gives when it has no figure, naming the input the served row
 * lacks. Read from the row's own run classes (runs_total, runs_measured, runs_unknown_spend, runs_unknown_tokens);
 * null when the tile has a figure or the row serves no class to name.
 *
 * Spec r5 AC9 and AC10: the sentence agrees in number ("1 run has its", "13 runs have their"), names every cause the row
 * counts (no price, no token counts), and names the route rule that keeps an unpriced run unmeasured: a run counts as
 * $0 only on a route the routing settings declare free or local (Jonah 2026-12-18). A count that is not a whole number
 * of runs above zero is no count.
 */
export function tileReason(componentId: string, row: Row, hasFigure: boolean): string | null {
  const count = (value: unknown): number | null => {
    if (isMissing(value)) return null;
    const n = Number(value);
    return Number.isInteger(n) && n > 0 ? n : null;
  };
  const words = (n: number) => n === 1
    ? { runs: `${formatFullCount(String(n))} run`, have: 'has', their: 'its' }
    : { runs: `${formatFullCount(String(n))} runs`, have: 'have', their: 'their' };
  const unknownSpend = count(row.runs_unknown_spend);
  const unknownTokens = count(row.runs_unknown_tokens);
  const price = isMissing(row.pricing_manifest_version) ? 'the pricing manifest' : `pricing ${pricingLabel(row.pricing_manifest_version)}`;
  const noPrice = (n: number, where: string) => {
    const w = words(n);
    return `${w.runs} ${w.have} no price for ${w.their} model${where}, and ${w.their} route is not one the routing settings count as free`;
  };
  const noTokens = (n: number, suffix: string) => `${words(n).runs} recorded no token counts${suffix}`;
  if (componentId === 'overview-savings') {
    if (hasFigure) return null;
    const causes = [
      unknownSpend !== null ? noPrice(unknownSpend, ` in ${price}`) : null,
      unknownTokens !== null ? noTokens(unknownTokens, ' to price') : null,
    ].filter((cause): cause is string => cause !== null);
    if (causes.length > 0) return `Saved is not measured: ${causes.join('; ')}.`;
    return 'Saved is not measured: the metering summary served no savings figure for this window.';
  }
  if (componentId === 'overview-measured') {
    const measured = isMissing(row.runs_measured) || !Number.isFinite(Number(row.runs_measured)) ? null : Number(row.runs_measured);
    if (measured === null || measured > 0) return null;
    const causes = [
      unknownSpend !== null ? noPrice(unknownSpend, '') : null,
      unknownTokens !== null ? noTokens(unknownTokens, '') : null,
    ].filter((cause): cause is string => cause !== null);
    return causes.length > 0 ? `No run is measured: ${causes.join('; ')}.` : null;
  }
  return null;
}
