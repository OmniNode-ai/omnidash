import { formatFullCount } from '@/theme/format';
import { type Row, isMissing } from '@/pages/local/page-shared';
import { pricingLabel } from '@/pages/local/page-headline';

/**
 * OMN-27474 AC2: the one sentence a Saved or Measured tile gives when it has no figure, naming the input the served row
 * lacks. Read from the row's own run classes (runs_total, runs_measured, runs_unknown_spend, runs_unknown_tokens);
 * null when the tile has a figure or the row serves no class to name.
 */
export function tileReason(componentId: string, row: Row, hasFigure: boolean): string | null {
  const num = (value: unknown) => (isMissing(value) || !Number.isFinite(Number(value)) ? null : Number(value));
  const runs = (n: number) => `${formatFullCount(String(n))} ${n === 1 ? 'run' : 'runs'}`;
  const unknownSpend = num(row.runs_unknown_spend);
  const unknownTokens = num(row.runs_unknown_tokens);
  const price = isMissing(row.pricing_manifest_version) ? 'the pricing manifest' : `pricing ${pricingLabel(row.pricing_manifest_version)}`;
  if (componentId === 'overview-savings') {
    if (hasFigure) return null;
    if (unknownSpend !== null && unknownSpend > 0) return `Saved is not measured: ${runs(unknownSpend)} used a model with no price in ${price}.`;
    if (unknownTokens !== null && unknownTokens > 0) return `Saved is not measured: ${runs(unknownTokens)} recorded no token counts to price.`;
    return 'Saved is not measured: the metering summary served no savings figure for this window.';
  }
  if (componentId === 'overview-measured') {
    const measured = num(row.runs_measured);
    if (measured === null || measured > 0) return null;
    if (unknownSpend !== null && unknownSpend > 0) return `No run is measured: ${runs(unknownSpend)} has no spend because its model has no price.`;
    if (unknownTokens !== null && unknownTokens > 0) return `No run is measured: ${runs(unknownTokens)} recorded no token counts.`;
    return null;
  }
  return null;
}
