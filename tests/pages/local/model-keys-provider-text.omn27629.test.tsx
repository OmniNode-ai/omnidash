// @vitest-environment jsdom
// OMN-27629 (ruling 12-06: provider text is never shown; the page shows onex's own plain line). A /models error response
// carries a `detail` the server took from the provider. It must reach neither the client's error nor any page text.
// Failure modes:
//   P1  the client passes the response's detail through in the thrown error (models-api);
//   P2  the page renders that detail, with no keys served (the notice body);
//   P3  the page renders that detail, with keys served (the line below the keys table);
//   P4  a hosted page does the same (the hint must not be the only thing that changes).
import { render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ModelKeys } from '@/pages/local/model-keys';
import { listModelKeys } from '@/services/models-api';

vi.mock('@/data-source/projection-base-url', () => ({ resolveCommandBaseUrl: () => '' }));

const SECRET = 'SYNTHETIC_PROVIDER_DETAIL';
const KEYS = [{ provider: 'gemini', name: 'llm.gemini.api_key', fingerprint: 'bd161cac', set_at: '2026-10-14T08:24:11Z', revoked_at: null }];
const respond = (status: number) =>
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ error: 'upstream', detail: `${SECRET} from the provider` }), { status }));
const at = (host: string) => vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, hostname: host, host } as Location);

afterEach(() => { vi.restoreAllMocks(); });

describe.each([502, 503])('a /models answer of HTTP %i', (status) => {
  it('P1: the client error says only onex\'s own line', async () => {
    respond(status);
    const error = await listModelKeys().catch((e: Error) => e);
    expect((error as Error).message).not.toContain(SECRET);
    expect((error as Error).message).toBe(`The dashboard answered HTTP ${status}.`);
  });
  it('P2: no keys served: the page names the status and none of the provider text', async () => {
    respond(status);
    const { container } = render(<ModelKeys keys={[]} />);
    await screen.findByText(`The dashboard answered HTTP ${status}.`);
    expect(container.textContent).not.toContain(SECRET);
  });
  it('P3: keys served: the line below the table has none of the provider text', async () => {
    respond(status);
    const { container } = render(<ModelKeys keys={KEYS} />);
    await screen.findByText(`The dashboard answered HTTP ${status}.`);
    expect(container.textContent).not.toContain(SECRET);
    expect(within(screen.getByRole('region', { name: 'Model providers' })).getByRole('table', { name: 'Provider key references' })).toBeInTheDocument();
  });
  it('P4: hosted page: the same', async () => {
    at('dev.dash.omninode.ai'); respond(status);
    const { container } = render(<ModelKeys keys={KEYS} />);
    await screen.findByText(`The dashboard answered HTTP ${status}.`);
    expect(container.textContent).not.toContain(SECRET);
  });
});
