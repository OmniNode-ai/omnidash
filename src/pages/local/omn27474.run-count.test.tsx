// @vitest-environment jsdom
// OMN-27474 AC1: the Overview run count, the Runs table row count and the JSON export row count are equal for the same
// window, and the page names what it leaves out when they differ (recorded: Overview 16, export 17).
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { OverviewStatusStrip } from '@/pages/local/page-overview';
import { runsToJson } from '@/pages/local/runs-sort-export';

const NOW = Date.parse('2026-12-11T12:00:00Z');
const decisions = Array.from({ length: 17 }, (_, i) => ({
  correlation_id: `corr-${i}`, created_at: '2026-12-11T10:00:00Z', model_name: 'qwen', cost_usd: null,
}));
const meteringRows = [{ window_kind: 'all', window_start: '', as_of: '2026-12-11T09:00:00Z', baseline_model: 'm',
  pricing_manifest_version: '1', baseline_state: 'resolved', runs_total: '16', runs_measured: '0',
  runs_unknown_tokens: '16', runs_unknown_spend: '16', tokens_in: '0', tokens_out: '0' }];
afterEach(cleanup);

describe('OMN-27474 AC1 run count agrees across Overview, Runs and export', () => {
  it('shows the Runs table count (17) when the complete read holds more rows than the metering summary (16), and names the gap', () => {
    const { container } = render(<OverviewStatusStrip env={null} decisions={decisions} routing={null} now={NOW}
      window="all" metering={meteringRows} complete />);
    const text = container.textContent ?? '';
    expect(text).toContain('17 runs');
    expect(text).not.toMatch(/\b16 runs\b/);
    expect(text).toContain('metering summary counts 16');
    expect(JSON.parse(runsToJson(decisions))).toHaveLength(17);
  });
  it('names nothing extra when the counts agree', () => {
    const { container } = render(<OverviewStatusStrip env={null} decisions={decisions.slice(0, 16)} routing={null} now={NOW}
      window="all" metering={meteringRows} complete />);
    expect(container.textContent).toContain('16 runs');
    expect(container.textContent).not.toContain('metering summary counts');
  });
  it('keeps the metering count when the read is not complete', () => {
    const { container } = render(<OverviewStatusStrip env={null} decisions={decisions.slice(0, 5)} routing={null} now={NOW}
      window="all" metering={meteringRows} complete={false} />);
    expect(container.textContent).toContain('16 runs');
  });
});
