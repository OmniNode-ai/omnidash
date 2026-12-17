// OMN-27474 AC6 H4: the hosted dashboard's sidebar is not named "Local". The hosted dashboard is a customer's account
// on dev.dash.omninode.ai and its siblings, not this machine; the local dashboard keeps its name.
import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { Providers } from '@/providers/Providers';
import { RegistryProvider } from '@/registry/RegistryProvider';
import { HostedReaderContext } from '@/services/hosted-dashboard';
import { Sidebar } from './Sidebar';
import { useFrameStore } from '@/store/store';
import type { RegistryManifest } from '@/registry/types';

const manifest: RegistryManifest = { manifestVersion: '1.0', generatedAt: '2026-12-17T00:00:00Z', components: {} };

function wrapper(hosted: boolean) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <Providers>
        <RegistryProvider manifest={manifest}>
          <HostedReaderContext.Provider value={async () => hosted}>{children}</HostedReaderContext.Provider>
        </RegistryProvider>
      </Providers>
    );
  };
}

describe('OMN-27474 AC6: the sidebar on the hosted dashboard', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
    useFrameStore.setState({ dashboards: [], activeDashboardId: null, activeDashboard: null, sidebarCollapsed: false,
      showDeveloperTools: false, activePage: 'local-overview' });
  });

  it.each([true, false])('H4: hosted %s names the page navigation for where it runs', async (hosted) => {
    render(<Sidebar />, { wrapper: wrapper(hosted) });
    await waitFor(() => expect(screen.getByRole('navigation', { name: hosted ? 'Dashboard' : 'Local' })).toBeTruthy());
    expect(screen.queryByRole('navigation', { name: hosted ? 'Local' : 'Dashboard' })).toBeNull();
  });
});
