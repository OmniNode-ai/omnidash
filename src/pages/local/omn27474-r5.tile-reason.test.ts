// OMN-27474 spec r5 AC9 and AC10: the not-measured sentence on Overview's Saved and Measured tiles.
// Failure modes written before the fix (each fails on aa1ff2d5):
//   F1 "1 runs" / "13 runs has … its model": number agreement.
//   F2 the reason blames only "no price" when the route rule is what keeps the run unmeasured.
//   F3 unknown spend and unknown tokens both present: only one cause named.
//   F4 a count that is missing, null, negative, fractional or not a number: never "NaN runs" or "-2 runs".
import { describe, expect, it } from 'vitest';
import { tileReason } from '@/pages/local/tile-reason';

const base = { pricing_manifest_version: '1.0.0', runs_total: '19', runs_measured: '0' };
const saved = (row: Record<string, unknown>) => tileReason('overview-savings', { ...base, ...row }, false);
const measured = (row: Record<string, unknown>) => tileReason('overview-measured', { ...base, ...row }, false);

const ROUTE = 'their route is not one the routing settings count as free';

describe('F1 number agreement', () => {
  it('one run reads "1 run has … its model … its route"', () => {
    expect(saved({ runs_unknown_spend: '1', runs_unknown_tokens: '0' }))
      .toBe('Saved is not measured: 1 run has no price for its model in pricing v1.0.0, and its route is not one the routing settings count as free.');
    expect(measured({ runs_unknown_spend: '1', runs_unknown_tokens: '0' }))
      .toBe('No run is measured: 1 run has no price for its model, and its route is not one the routing settings count as free.');
  });
  it('many runs read "13 runs have … their model … their route"', () => {
    expect(measured({ runs_unknown_spend: '13', runs_unknown_tokens: '0' }))
      .toBe(`No run is measured: 13 runs have no price for their model, and ${ROUTE}.`);
  });
  it('one run without tokens reads "1 run recorded"', () => {
    expect(measured({ runs_unknown_spend: '0', runs_unknown_tokens: '1' })).toBe('No run is measured: 1 run recorded no token counts.');
  });
});

describe('F2 the route rule is named', () => {
  it('Saved names the price list and the route rule, never the old price-only sentence', () => {
    const text = saved({ runs_unknown_spend: '13', runs_unknown_tokens: '0' })!;
    expect(text).toBe(`Saved is not measured: 13 runs have no price for their model in pricing v1.0.0, and ${ROUTE}.`);
    expect(text).not.toContain('used a model with no price');
  });
  it('an unnamed price list reads "the pricing manifest"', () => {
    expect(saved({ runs_unknown_spend: '2', runs_unknown_tokens: '0', pricing_manifest_version: null }))
      .toBe(`Saved is not measured: 2 runs have no price for their model in the pricing manifest, and ${ROUTE}.`);
  });
});

describe('F3 both causes are named', () => {
  it('dev.dash today: 13 without a price and 6 without token counts', () => {
    expect(measured({ runs_unknown_spend: '13', runs_unknown_tokens: '6' }))
      .toBe(`No run is measured: 13 runs have no price for their model, and ${ROUTE}; 6 runs recorded no token counts.`);
    expect(saved({ runs_unknown_spend: '13', runs_unknown_tokens: '6' }))
      .toBe(`Saved is not measured: 13 runs have no price for their model in pricing v1.0.0, and ${ROUTE}; 6 runs recorded no token counts to price.`);
  });
});

describe('F4 counts that are not a usable count', () => {
  for (const bad of [undefined, null, '', 'abc', '-2', '1.5', 'NaN', 'Infinity']) {
    it(`a spend count of ${JSON.stringify(bad)} is treated as absent`, () => {
      const text = saved({ runs_unknown_spend: bad, runs_unknown_tokens: '0' });
      expect(text).toBe('Saved is not measured: the metering summary served no savings figure for this window.');
      expect(measured({ runs_unknown_spend: bad, runs_unknown_tokens: '0' })).toBeNull();
    });
  }
  it('a bad spend count does not hide a good token count', () => {
    expect(measured({ runs_unknown_spend: '-1', runs_unknown_tokens: '3' })).toBe('No run is measured: 3 runs recorded no token counts.');
  });
  it('thousands are grouped', () => {
    expect(measured({ runs_unknown_spend: '1200', runs_unknown_tokens: '0' }))
      .toBe(`No run is measured: 1,200 runs have no price for their model, and ${ROUTE}.`);
  });
});

describe('unchanged: a tile with a figure, or a measured run, gives no reason', () => {
  it('Saved with a figure', () => {
    expect(tileReason('overview-savings', { ...base, runs_unknown_spend: '13' }, true)).toBeNull();
  });
  it('Measured when some run is measured', () => {
    expect(measured({ runs_measured: '4', runs_unknown_spend: '13' })).toBeNull();
  });
  it('another tile', () => {
    expect(tileReason('overview-spend', { ...base, runs_unknown_spend: '13' }, false)).toBeNull();
  });
});
