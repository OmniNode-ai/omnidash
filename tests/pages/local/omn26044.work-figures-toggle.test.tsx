// @vitest-environment jsdom
// OMN-26044: the Running and Done chips show or hide by one injected setting; off is never an error.
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ServedCountCard, WorkFigures, WorkFiguresGate } from '@/pages/local/served-count-card';

const chips = (reader: () => Promise<boolean>) => render(
  <WorkFiguresGate reader={reader}><WorkFigures>
    <ServedCountCard label="Done" pending={false} rows={[{ id: 1 }]} failure={null} count={1} truncated={false} />
    <ServedCountCard label="Running" pending={false} rows={[{ id: 1 }]} failure={null} count={1} truncated={false} />
  </WorkFigures></WorkFiguresGate>);
afterEach(cleanup);

describe('OMN-26044 Running and Done toggle', () => {
  it('renders both figures when the setting is on', async () => {
    const { container } = chips(async () => true);
    await waitFor(() => expect(container.textContent).toContain('Done'));
    expect(container.textContent).toContain('Running');
  });
  it('renders neither figure, with no error and no console error, when the setting is off', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const reader = vi.fn(async () => false);
    const { container } = chips(reader);
    await waitFor(() => expect(reader).toHaveBeenCalled());
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(container.textContent).not.toContain('Done');
    expect(container.textContent).not.toContain('Running');
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });
  it('keeps the local default (on) with no console error when the setting is unreadable', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { container } = chips(async () => { throw new Error('unreadable'); });
    await waitFor(() => expect(container.textContent).toContain('Done'));
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });
});
