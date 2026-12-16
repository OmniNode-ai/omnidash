// OMN-27629 item 3: the Workflow page names a run's backend once. The top (summary and routing flow) and the lower
// "Answering backend" fact read the same field, so a run served with only answering_backend is not "Not recorded" above
// and "byok-openrouter" below.
import { describe, it, expect } from 'vitest';
import { render, within } from '@testing-library/react';
import { RunSummary } from '@/pages/local/page-workflow';
import { WorkflowRecordDetails, WorkflowRoutingFlow } from '@/pages/local/workflow-analysis';

const base = { correlation_id: 'c1', task_type: 'research', model_name: 'm', outcome: 'completed', terminal_ok: 1 };
const backendTexts = (decision: Record<string, unknown>) => {
  const { container } = render(<>
    <RunSummary decision={decision} />
    <WorkflowRoutingFlow decision={decision} outcome="completed" />
    <WorkflowRecordDetails decision={decision} />
  </>);
  const summary = within(container).getAllByText('Backend', { selector: 'dt, dt *' })[0].closest('div')!;
  const flow = container.querySelector('[data-flow-kind="backend"] strong')!.textContent;
  const lower = container.querySelector('[aria-label="Route and cost"]')!.textContent ?? '';
  return { summary: summary.textContent ?? '', flow, lower };
};

describe('Workflow page backend (OMN-27629)', () => {
  it('a run served only with answering_backend shows it at the top as well as below', () => {
    const t = backendTexts({ ...base, backend_id: null, answering_backend: 'byok-openrouter' });
    expect(t.flow).toBe('byok-openrouter');
    expect(t.summary).toContain('byok-openrouter');
    expect(t.lower).toContain('byok-openrouter');
    expect(t.summary).not.toContain('Not recorded');
  });
  it('a run served with backend_id shows it in every place', () => {
    const t = backendTexts({ ...base, backend_id: 'local-llama', answering_backend: null });
    expect(t.flow).toBe('local-llama');
    expect(t.summary).toContain('local-llama');
  });
  it('a run with neither says Not recorded at the top, and no lower backend fact', () => {
    const t = backendTexts({ ...base, backend_id: null, answering_backend: null });
    expect(t.flow).toBe('Not recorded');
    expect(t.lower).not.toContain('Answering backend');
  });
  it('the two never disagree when both are served and differ: backend_id wins everywhere', () => {
    const t = backendTexts({ ...base, backend_id: 'local-llama', answering_backend: 'byok-openrouter' });
    expect(t.flow).toBe('local-llama');
    expect(t.lower).toContain('local-llama');
    expect(t.lower).not.toContain('byok-openrouter');
  });
});
