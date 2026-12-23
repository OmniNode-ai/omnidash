// @vitest-environment jsdom
/**
 * OMN-27474 r7 AC32/AC34/AC35/AC36 (AC6 amended): hosted Settings has the local dashboard's four sections, and its
 * Access and System status are the cloud's.
 *
 * dev.dash Settings showed Model providers and Pricing and routing only, where the local dashboard shows four sections
 * (read 2026-12-23 13:00Z). The local Access and System status describe this machine, so the hosted dashboard shows
 * cloud versions read from GET /api/hosted/access and GET /api/hosted/system-status.
 *
 * Failure modes, each with a test below:
 *   U1  hosted Settings offers fewer than four sections, or a link to Access or System status opens another section
 *   U2  hosted Access shows this machine's page, misses one of the four served facts, or says "this machine"
 *   U3  hosted System status shows this machine's services, reads a service state wrongly, or has no newest-run time
 *   U4  the local Access and System status change, or read the hosted answers
 *   U5  a served setup note or test note is not what the provider row shows, an opened cloud row that is set up names
 *       the terminal command, or the key caption names the terminal
 */
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

vi.mock('echarts-for-react/lib/core', () => ({ default: () => <div data-testid="served-chart" /> }));
vi.mock('@/theme', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useTheme: () => ({ theme: 'light', setTheme: () => {}, availableThemes: ['light', 'dark'] }),
}));
vi.mock('@/data-source/data-source-override', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveEffectiveDataSource: () => ({ mode: 'http' }),
}));
vi.mock('@/data-source/projection-tenant', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveTenantFor: async () => ({ kind: 'unscoped' }),
}));
const RUNS = [
  { correlation_id: 'run-older', created_at: '2026-12-23T13:00:00Z', model_name: 'example-vendor/model-alpha' },
  { correlation_id: 'run-newest', created_at: '2026-12-23T13:40:00Z', model_name: 'example-vendor/model-alpha' },
];
vi.mock('@/data-source/authed-fetch', () => ({
  authedFetch: async (url: string) => new Response(JSON.stringify({
    rows: url.includes('delegation.decisions') ? RUNS : [],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
}));

import { HostedReaderContext } from '@/hooks/useHostedDashboard';
import { SettingsPage } from '@/pages/SettingsPage';
import { ModelKeys } from '@/pages/local/model-keys';
import type { ModelProviderRow } from '@/services/models-api';
import { readableTime } from '@/theme/format';

const as = (hosted: boolean) => function Hosted({ children }: { children: ReactNode }) {
  return <HostedReaderContext.Provider value={async () => hosted}>{children}</HostedReaderContext.Provider>;
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const ACCESS = { signed_in_as: 'Example User', company: 'example-co', protection: 'OmniNode sign-in', session_ends_at: '2026-12-23T22:00:00.000Z' };
const STATUS = { services: [
  { name: 'Dashboard data', state: 'running', checked_at: '2026-12-23T14:00:00.000Z' },
  { name: 'OmniNode API', state: 'not_answering', checked_at: '2026-12-23T14:00:00.000Z' },
] };
const fetched: string[] = [];

beforeEach(() => {
  fetched.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    fetched.push(url);
    if (url.endsWith('/api/hosted/access')) return json(ACCESS);
    if (url.endsWith('/api/hosted/system-status')) return json(STATUS);
    if (url.endsWith('/models')) return json({ providers: [] });
    return json({ rows: [] });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

function renderSettings(hosted: boolean, hash: string) {
  window.history.replaceState(null, '', `/settings#${hash}`);
  const Wrapper = as(hosted);
  render(<Wrapper><SettingsPage navigationCache={{ context: null, snapshots: new Map() }} /></Wrapper>);
}

const factValue = (scope: HTMLElement, term: string) =>
  within(scope).getAllByRole('term').find(node => node.textContent === term)?.nextElementSibling?.textContent ?? null;

describe('OMN-27474 r7: hosted Settings has four sections, two of them the cloud\'s', () => {
  it.each(['access', 'system'])('U1: hosted Settings offers all four sections, and #%s opens its own section', async (hash) => {
    renderSettings(true, hash);
    // The page starts from the host-name guess (local here) and settles on the server's hosted answer: wait for it.
    await waitFor(() => expect(document.body.textContent).toContain('Who is signed in and how this dashboard is protected.'));
    const menu = screen.getByRole('navigation', { name: 'Settings sections' });
    const names = within(menu).getAllByRole('link').map(link => link.textContent?.replace(/^\d+/, ''));
    expect(names).toEqual(['Model providers', 'Access', 'Pricing and routing', 'System status']);
    const open = within(menu).getAllByRole('link').find(link => link.getAttribute('aria-current') === 'page');
    expect(open?.textContent).toContain(hash === 'access' ? 'Access' : 'System status');
  });

  it('U2: hosted Access names the user, the company, the protection and the session end, and never this machine', async () => {
    renderSettings(true, 'access');
    const section = document.getElementById('settings-access')!;
    await waitFor(() => expect(factValue(section, 'Signed in as')).toBe('Example User'));
    expect(factValue(section, 'Company')).toBe('example-co');
    expect(factValue(section, 'Protected by')).toBe('OmniNode sign-in');
    expect(factValue(section, 'Session ends')).toBe(readableTime(ACCESS.session_ends_at));
    expect(section.textContent).toContain('Who is signed in and how this dashboard is protected.');
    expect(section.textContent).not.toMatch(/this machine|\bLocal\b|local identity/i);
  });

  it('U3: hosted System status says which cloud service answers, when each was checked, and the newest run', async () => {
    renderSettings(true, 'system');
    const section = document.getElementById('settings-system-status')!;
    await waitFor(() => expect(factValue(section, 'Dashboard data')).toContain('Running'));
    expect(factValue(section, 'Dashboard data')).toContain(readableTime(STATUS.services[0]!.checked_at)!);
    expect(factValue(section, 'OmniNode API')).toContain('Not answering');
    await waitFor(() => expect(factValue(section, 'Newest run')).toBe(readableTime('2026-12-23T13:40:00.000Z')));
    expect(section.textContent).toContain('Whether the OmniNode cloud services this dashboard reads are answering.');
    expect(section.textContent).not.toMatch(/this machine|\bLocal\b/);
  });

  it('U4: the local Access and System status keep their own pages and never read the hosted answers', async () => {
    renderSettings(false, 'access');
    const access = document.getElementById('settings-access')!;
    const system = document.getElementById('settings-system-status')!;
    await waitFor(() => expect(access.textContent).toContain('Your local identity and how this dashboard is protected.'));
    expect(system.textContent).toContain('Whether the OmniNode services on this machine are running.');
    expect(within(access).queryByText('Signed in as')).toBeNull();
    expect(fetched.some(url => url.includes('/api/hosted/'))).toBe(false);
  });
});

describe('OMN-27474 r7 AC32/AC36: the provider list shows the cloud\'s own sentences', () => {
  const cloudRows: ModelProviderRow[] = [
    { provider: 'openrouter', set_up: true, models: ['example-vendor/model-alpha'], last_test: null, tried_first: null,
      first_model: 'example-vendor/model-alpha', setup_note: null, test_note: 'The cloud does not record key tests yet' },
    { provider: 'anthropic', set_up: false, models: [], last_test: null, tried_first: null, first_model: null,
      setup_note: 'Add its key on the Provider API Keys page in the OmniNode app.', test_note: null },
    { provider: 'local', set_up: false, models: [], last_test: null, tried_first: null, first_model: null,
      setup_note: 'Used from onex on your own computer; the cloud does not use it yet.', test_note: null },
  ];

  it('U5: a served setup note replaces the terminal command, a served test note replaces "Not tested", and the caption names the app', async () => {
    render(<ModelKeys client={{ list: async () => cloudRows }} refreshMs={60_000} />);
    const openrouter = await screen.findByRole('article', { name: 'OpenRouter' });
    expect(openrouter.textContent).toContain('The cloud does not record key tests yet');
    expect(openrouter.textContent).not.toContain('Not tested');
    expect(openrouter.textContent).not.toContain('not tested yet');
    // The opened row of a set-up cloud provider names no terminal command: its key is managed in the app.
    expect(openrouter.textContent).not.toContain('onex models add');
    const anthropic = screen.getByRole('article', { name: 'anthropic' });
    expect(anthropic.textContent).toContain('Add its key on the Provider API Keys page in the OmniNode app.');
    expect(anthropic.textContent).not.toContain('onex models add');
    expect(screen.getByRole('article', { name: 'local' }).textContent).toContain('Used from onex on your own computer');
    const page = document.body.textContent ?? '';
    expect(page).toContain('Keys are added, replaced and removed on the Provider API Keys page in the OmniNode app');
    expect(page).not.toContain('in the terminal with onex models add');
  });

  it('U5: local rows, which carry no notes, keep the terminal command, "Not tested" and the terminal caption', async () => {
    const localRows: ModelProviderRow[] = [
      { provider: 'openrouter', set_up: true, models: ['example-vendor/model-alpha'], last_test: null },
      { provider: 'anthropic', set_up: false, models: [], last_test: null },
    ];
    render(<ModelKeys client={{ list: async () => localRows }} refreshMs={60_000} />);
    const openrouter = await screen.findByRole('article', { name: 'OpenRouter' });
    expect(openrouter.textContent).toContain('Not tested');
    expect(openrouter.textContent).toContain('Set up, not tested yet');
    expect(openrouter.textContent).toContain('onex models add openrouter');
    expect(screen.getByRole('article', { name: 'anthropic' }).textContent).toContain('onex models add anthropic');
    expect(document.body.textContent).toContain('in the terminal with onex models add');
  });
});
