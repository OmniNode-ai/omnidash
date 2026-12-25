// @vitest-environment jsdom
/**
 * OMN-28324 AC1, AC2: the two reads behind the menu, against the answers the server really gives.
 *
 * Every component test supplies its own reader, so none of them would notice the real readers looking at the wrong
 * field: the menu would show no key rows, or an account button with no name, in production only.
 *
 * Failure modes, each with a test below:
 *   R1  the web app address is read from the wrong field of /api/settings/dashboard, or from a second request
 *   R2  an answer with no address, an empty one or one that is not text is taken as an address
 *   R3  a failed settings read is remembered, so the menu never gets its rows without a reload
 *   R4  the name or the email is read from the wrong field of the account answer
 *   R5  an account answer that is not served, or holds blanks, names somebody
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const access = vi.hoisted(() => ({ read: async (): Promise<unknown> => ({ status: 'served', body: {} }) }));
vi.mock('@/services/onboarding-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/onboarding-api')>()),
  readHostedAccess: () => access.read(),
}));

const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const fresh = async () => {
  vi.resetModules();
  return import('./useHostedDashboard');
};

describe('OMN-28324 AC2: the web app address is read from the settings answer the page already reads', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('R1: hosted and the address come from one request to /api/settings/dashboard', async () => {
    fetchMock.mockImplementation(async () => answer({ show_work_figures: false, hosted: true, account_site: 'https://app.example.test' }));
    const { readAccountSite, readHostedSetting } = await fresh();
    expect(await readHostedSetting()).toBe(true);
    expect(await readAccountSite()).toBe('https://app.example.test');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/settings/dashboard');
  });

  it.each([
    ['no address field', { show_work_figures: true, hosted: false }],
    ['a null address', { show_work_figures: true, hosted: false, account_site: null }],
    ['an empty address', { show_work_figures: false, hosted: true, account_site: '' }],
    ['an address that is not text', { show_work_figures: false, hosted: true, account_site: { href: 'https://app.example.test' } }],
  ])('R2: %s reads as no address', async (_name, body) => {
    fetchMock.mockImplementation(async () => answer(body));
    const { readAccountSite } = await fresh();
    expect(await readAccountSite()).toBeNull();
  });

  it('R3: a failed read is asked again the next time', async () => {
    fetchMock.mockImplementationOnce(async () => answer({ error: 'x' }, 500));
    fetchMock.mockImplementation(async () => answer({ show_work_figures: false, hosted: true, account_site: 'https://app.example.test' }));
    const { readAccountSite } = await fresh();
    await expect(readAccountSite()).rejects.toThrow();
    expect(await readAccountSite()).toBe('https://app.example.test');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('OMN-28324 AC1: the account button reads the name and email the account answer serves', () => {
  it('R4: signed_in_as is the name and email is the email', async () => {
    access.read = async () => ({ status: 'served', body: { signed_in_as: ' Example User ', email: 'user@example.test', company: 'Example Co' } });
    const { readAccountPerson } = await import('@/components/frame/AccountMenu');
    expect(await readAccountPerson()).toEqual({ name: 'Example User', email: 'user@example.test' });
  });

  it.each([
    ['an answer that is not served', { status: 'signed-out' }],
    ['a served answer with no body', { status: 'served', body: null }],
    ['blank and missing fields', { status: 'served', body: { signed_in_as: '   ', name: 'Somebody Else', user: 'x' } }],
    ['fields that are not text', { status: 'served', body: { signed_in_as: 7, email: ['user@example.test'] } }],
  ])('R5: %s names nobody', async (_name, read) => {
    access.read = async () => read;
    const { readAccountPerson } = await import('@/components/frame/AccountMenu');
    expect(await readAccountPerson()).toEqual({ name: null, email: null });
  });
});
