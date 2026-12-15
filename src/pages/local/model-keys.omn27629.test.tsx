// OMN-27629 item 2: when the provider list cannot be read, the line under it fits where the page is open. A hosted user is
// not told to use a terminal command; keys are managed in the OmniNode app. Local keeps a line with no terminal command.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ModelKeys } from '@/pages/local/model-keys';
import { ModelKeysError } from '@/services/models-api';

const failing = { list: async () => { throw new ModelKeysError(503, 'unavailable', 'The model list returned 503.'); } };
const key = { provider: 'openrouter', name: 'llm.openrouter.api_key', fingerprint: '0123abcd', set_at: '2026-10-07T07:30:00+00:00', revoked_at: null };

function openAt(host: string) {
  vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, hostname: host, host } as Location);
}
afterEach(() => vi.restoreAllMocks());

describe.each([
  ['no key is served', []],
  ['a key is served', [key]],
])('provider list unreadable, %s', (_label, keys) => {
  it.each(['dev.dash.omninode.ai', 'staging.dash.omninode.ai', 'dash.omninode.ai'])('%s: names the OmniNode app, not the terminal', async (host) => {
    openAt(host);
    const { container } = render(<ModelKeys client={failing} keys={keys} />);
    await screen.findByText(/503/);
    expect(container.textContent).not.toMatch(/onex models list|terminal/i);
    expect(container.textContent).toMatch(/OmniNode app/);
  });

  it('127.0.0.1: keeps a line, with no terminal command', async () => {
    openAt('127.0.0.1');
    const { container } = render(<ModelKeys client={failing} keys={keys} />);
    await screen.findByText(/503/);
    expect(container.textContent).not.toMatch(/onex models list|terminal/i);
    expect(container.textContent).not.toMatch(/OmniNode app/);
    expect(container.textContent).toMatch(/Refresh/);
  });
});
