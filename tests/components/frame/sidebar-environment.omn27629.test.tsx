// OMN-27629 item 1: the sidebar group title follows the page's own host name (rendered, not just the helper).
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render } from '@testing-library/react';
import { Providers } from '@/providers/Providers';
import { RegistryProvider } from '@/registry/RegistryProvider';
import { Sidebar } from '@/components/frame/Sidebar';
import { useFrameStore } from '@/store/store';
import type { RegistryManifest } from '@/registry/types';

const minimalManifest: RegistryManifest = { manifestVersion: '1.0', generatedAt: '2026-10-02T00:00:00Z', components: {} };
function Wrapper({ children }: { children: React.ReactNode }) {
  return (
    <Providers>
      <RegistryProvider manifest={minimalManifest}>{children}</RegistryProvider>
    </Providers>
  );
}

describe('Sidebar environment title (OMN-27629)', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
    useFrameStore.setState({ dashboards: [], activeDashboardId: null, activeDashboard: null, sidebarCollapsed: false, showDeveloperTools: false, activePage: 'local-overview' });
  });
  const titleAt = (host: string) => {
    const spy = vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, hostname: host, host } as Location);
    try {
      render(<Sidebar />, { wrapper: Wrapper });
      return document.querySelector('.sidebar-bottom-title')?.textContent ?? null;
    } finally { spy.mockRestore(); }
  };
  it.each([['127.0.0.1', 'Local'], ['dev.dash.omninode.ai', 'DEV'], ['staging.dash.omninode.ai', 'STAGING']])('%s shows %s', (host, text) => {
    expect(titleAt(host)).toBe(text);
  });
  it('shows no title on prod', () => {
    expect(titleAt('dash.omninode.ai')).toBeNull();
  });
});
