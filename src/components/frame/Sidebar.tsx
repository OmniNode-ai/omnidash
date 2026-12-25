// SOURCE: Claude Design prototype
//   React:   src/app.jsx:339-422
//   Styling: OmniDash.html:93-240
// Deviations from source:
//   - Rename in-place handled via local `renamingId` state rather than lifted to App.
//   - Wired to Zustand store (dashboards, activeDashboardId, createDashboard, renameDashboard,
//     deleteDashboard, setActiveDashboardById) instead of receiving all as props.
//   - OMN-47: CSS ported verbatim to src/styles/sidebar.css; TSX rewritten to use prototype class names.
//   - Post-OMN-48: "Platform Eng" workspace chip removed — it was static markup with no behavior
//     wired, and the product has no workspaces concept yet.
//   - Widget-menu infrastructure (PositionedMenu) is also used here for the dashboard kebab,
//     keeping the menu pattern consistent with the prototype across the whole app.

import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { useLocation } from 'wouter';
import { SlidersHorizontal, ChevronsLeft, ChevronsRight, Copy, Edit, Key, KeyRound, MoreHorizontal, Plus, Trash2 } from '@/theme/design-system/icons';
// Grid3x3 removed from import while Instruction Eval nav entry is commented out (OMN-12833 A4).
import type { AppPage } from '@/store/types';
import {
  PositionedMenu,
  MenuItem,
  MenuSeparator,
  usePositionedMenu,
} from '@/components/ui/positioned-menu';
import { Text } from '@/components/ui/typography';
import { useFrameStore } from '@/store/store';
import { DeleteDashboardDialog } from './DeleteDashboardDialog';
import { pageForPath, pagePath } from '@/navigation/page-routes';
import { DestinationIcon } from '@/navigation/destination-icons';
import { environmentLabel } from './environment-label';
import { useAccountSite, useHostedConfirmed, useHostedDashboard } from '@/hooks/useHostedDashboard';
import { ACCOUNT_PAGES, accountPageHref, type AccountPage } from '@/components/frame/account-pages';
import { AccountMenu } from './AccountMenu';

/** The local pages in the required order; Settings holds API Keys and Credentials (OMN-21166 part 26). */
const LOCAL_PAGES: ReadonlyArray<{ page: AppPage; label: string; icon: React.ReactNode }> = [
  { page: 'local-overview', label: 'Overview', icon: <DestinationIcon page="local-overview" /> },
  { page: 'local-runs', label: 'Runs', icon: <DestinationIcon page="local-runs" /> },
  { page: 'local-workflow', label: 'Workflow', icon: <DestinationIcon page="local-workflow" /> },
  { page: 'local-usage', label: 'Usage', icon: <DestinationIcon page="local-usage" /> },
  { page: 'local-settings', label: 'Settings', icon: <DestinationIcon page="local-settings" /> },
];

// Deferred from the default MVP surface; the legacy implementation and stores
// stay intact. Developer tools never enable custom dashboard editing.
const SHOW_CUSTOM_DASHBOARDS = false;

/** OMN-28324 AC1: the web app's key pages, drawn in the hosted menu as ordinary rows (names and paths from the one table). */
const KEY_ROWS: ReadonlyArray<{ page: AccountPage; icon: React.ReactNode }> = [
  { page: 'omninode-keys', icon: <Key className="destination-icon" data-destination="omninode-keys" size={16} aria-hidden="true" /> },
  { page: 'provider-keys', icon: <KeyRound className="destination-icon" data-destination="provider-keys" size={16} aria-hidden="true" /> },
];
const DEVELOPER_PAGES: ReadonlyArray<{ page: AppPage; label: string; icon: React.ReactNode }> = [
  { page: 'experiments', label: 'Experimentation', icon: <DestinationIcon page="experiments" /> },
  { page: 'sea-control', label: 'Agent Workbench', icon: <DestinationIcon page="sea-control" /> },
  { page: 'event-bus', label: 'Event Bus', icon: <DestinationIcon page="event-bus" /> },
  { page: 'lab', label: 'Lab', icon: <DestinationIcon page="lab" /> },
];

interface RenameInputProps {
  initialValue: string;
  onCommit: (value: string) => void;
  onCancel: () => void;
}

function RenameInput({ initialValue, onCommit, onCancel }: RenameInputProps) {
  const inputRef = useRef<HTMLInputElement>(null);

  // Focus + select after React has finished applying defaultValue but before the
  // browser paints. Doing this in the callback ref raced against React's value
  // assignment; `useLayoutEffect` guarantees the value string is in place.
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, []);

  // Commit only on genuine user "click outside" — a real pointerdown whose target
  // is outside this input. This avoids committing on spurious blur events caused
  // by Radix's DropdownMenu focus-management teardown.
  useEffect(() => {
    const handler = (e: PointerEvent) => {
      const input = inputRef.current;
      if (!input) return;
      if (e.target instanceof Node && input.contains(e.target)) return;
      onCommit(input.value);
    };
    document.addEventListener('pointerdown', handler);
    return () => document.removeEventListener('pointerdown', handler);
  }, [onCommit]);

  return (
    <input
      ref={inputRef}
      defaultValue={initialValue}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onCommit(e.currentTarget.value);
        if (e.key === 'Escape') onCancel();
      }}
      style={{
        background: 'var(--ds-surface)',
        border: '1px solid var(--ds-brand)',
        borderRadius: 4,
        outline: 'none',
        color: 'var(--ds-ink)',
        font: 'inherit',
        width: '100%',
        padding: '2px 6px',
        margin: '-2px -6px',
      }}
    />
  );
}

interface DashboardKebabProps {
  dashboardName: string;
  onRename: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

/** Per-row kebab menu. Hook state must be per-row so each menu positions from its own trigger. */
function DashboardKebab({ dashboardName, onRename, onDuplicate, onDelete }: DashboardKebabProps) {
  const menu = usePositionedMenu();
  return (
    <>
      <button
        aria-label={`Dashboard options for ${dashboardName}`}
        className="dash-kebab"
        onClick={menu.open}
      >
        <MoreHorizontal size={14} />
      </button>
      {menu.isOpen && (
        <PositionedMenu anchor={menu.anchor} onClose={menu.close} placement="right-start">
          <MenuItem onSelect={menu.select(onRename)}>
            <Edit size={14} /> Rename
          </MenuItem>
          <MenuItem onSelect={menu.select(onDuplicate)}>
            <Copy size={14} /> Duplicate
          </MenuItem>
          <MenuSeparator />
          <MenuItem variant="danger" onSelect={menu.select(onDelete)}>
            <Trash2 size={14} /> Delete
          </MenuItem>
        </PositionedMenu>
      )}
    </>
  );
}

export function Sidebar() {
  const {
    dashboards,
    activeDashboardId,
    createDashboard,
    renameDashboard,
    deleteDashboard,
    duplicateDashboard,
    setActiveDashboardById,
  } = useFrameStore();
  const collapsed = useFrameStore((s) => s.sidebarCollapsed);
  const environment = environmentLabel(window.location.hostname);
  // OMN-27474 AC6: the hosted dashboard is a customer's account, not this machine.
  const hosted = useHostedDashboard();
  // OMN-28324 AC2: null on the local dashboard, before the server answers, and when it served no usable address.
  const accountSite = useAccountSite();
  // The cloud parts of the menu (key rows, account button, Log out) wait for the server's own word that this is the
  // hosted dashboard. `hosted` above starts from a host-name guess, which a local dashboard opened by a LAN name fails.
  const hostedConfirmed = useHostedConfirmed();
  const keyRows = hostedConfirmed
    ? KEY_ROWS.flatMap(({ page, icon }) => {
        const href = accountPageHref(accountSite, page);
        return href === null ? [] : [{ page, icon, href, label: ACCOUNT_PAGES[page].label }];
      })
    : [];
  const toggleCollapsed = useFrameStore((s) => s.toggleSidebarCollapsed);
  const showDeveloperTools = useFrameStore((s) => s.showDeveloperTools);
  const setShowDeveloperTools = useFrameStore((s) => s.setShowDeveloperTools);
  const [location] = useLocation();
  const activePage = pageForPath(location);
  const setActivePage = useFrameStore((s) => s.setActivePage);
  const setSidebarCollapsed = useFrameStore((s) => s.setSidebarCollapsed);
  // OMN-21166 part 27 (Codex's review): the store reads the width once at start, so narrowing a desktop window to phone
  // width left the sidebar open over a 56px page. Crossing the 1024px line folds it (or opens it again on the way
  // back); a manual toggle within either width is kept until the next crossing.
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const narrow = window.matchMedia('(max-width: 1024px)');
    const follow = (event: MediaQueryListEvent) => setSidebarCollapsed(event.matches);
    narrow.addEventListener('change', follow);
    return () => narrow.removeEventListener('change', follow);
  }, [setSidebarCollapsed]);

  // Preserve native modified clicks/new tabs; ordinary clicks stay within the app.
  const followPage = (event: MouseEvent<HTMLAnchorElement>, page: AppPage) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    setActivePage(page);
  };

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [pendingDeletionId, setPendingDeletionId] = useState<string | null>(null);

  const handleCreate = () => {
    // If the user creates a dashboard while the sidebar is collapsed,
    // there's no rename input visible to type into. Auto-expand so the
    // user actually sees the inline rename appear.
    if (collapsed) toggleCollapsed();
    const nd = createDashboard('Untitled Dashboard');
    setActivePage('dashboard');
    setRenamingId(nd.id);
  };

  const handleRenameCommit = (id: string, value: string) => {
    renameDashboard(id, value);
    setRenamingId(null);
  };

  const handleRenameCancel = (id: string) => {
    setRenamingId(null);
    void id;
  };

  const renderNavItem = ({ page, label, icon }: {
    page: AppPage; label: string; icon: React.ReactNode;
  }) => (
    <a
      key={page}
      href={pagePath(page)}
      data-testid={`nav-${page}`}
      data-nav-page={page}
      data-destination={page}
      className={`dash-item mvp-nav-item${activePage === page ? ' active' : ''}`}
      aria-label={label}
      title={collapsed ? label : undefined}
      aria-current={activePage === page ? 'page' : undefined}
      onClick={(event) => followPage(event, page)}
    >
      <span className="dash-marker" aria-hidden="true">{icon}</span>
      {!collapsed && <span className="dash-name">{label}</span>}
    </a>
  );

  return (
    <aside className={`sidebar${collapsed ? ' collapsed' : ''}`}>
      {/* Brand block. OmniNode icon on the left, OmniDash product label
          on the right (kept per client direction — branding guideline
          covers logo + font only, OmniDash text stays). */}
      <div className="brand">
        <img
          src="/brand/logo-icon.svg"
          alt="OmniNode"
          className="brand-mark"
        />
        {!collapsed && (
          <div className="brand-name">
            <span className="primary">
              Omni<em>Dash</em>
            </span>
            <span className="parent">An OmniNode Product</span>
          </div>
        )}
        <button
          type="button"
          className="sidebar-toggle"
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-pressed={collapsed}
          onClick={toggleCollapsed}
        >
          {collapsed ? <ChevronsRight size={14} /> : <ChevronsLeft size={14} />}
        </button>
      </div>

      {/* The six local pages stay first. Availability is shown by each page's
          data states, rather than by a hardcoded navigation badge. */}
      <nav aria-label={hosted ? 'Dashboard' : 'Local'} className="local-nav">
        {!collapsed && environment !== null && (
          <div className="sidebar-bottom-title" style={{ padding: '4px 12px 2px' }}>
            {/* Section labels as the page draws them (editorial look, sans 500); OMN-23330 AC30 put that in the props, where
                a stylesheet had overridden the monospace with !important. */}
            <Text size="xs" color="tertiary" transform="uppercase" weight="medium" family="sans">
              {environment}
            </Text>
          </div>
        )}
        {LOCAL_PAGES.map(renderNavItem)}
      </nav>

      {SHOW_CUSTOM_DASHBOARDS && <>
      {/* Section header */}
      <div className="nav-section">
        {!collapsed && <span className="nav-section-title">Dashboards</span>}
        <button
          aria-label="New dashboard"
          title="New dashboard"
          onClick={handleCreate}
          className="nav-new"
        >
          <Plus size={14} strokeWidth={2.4} />
        </button>
      </div>

      {/* Dashboard list */}
      <div className="dash-list">
        {dashboards.map((d, i) => {
          const isActive = activePage === 'dashboard' && d.id === activeDashboardId;
          return (
            <div
              key={d.id}
              data-testid={`dash-item-${d.id}`}
              className={`dash-item${isActive ? ' active' : ''}`}
              onClick={() => { setActiveDashboardById(d.id); setActivePage('dashboard'); }}
              // Show the dashboard name on hover when the sidebar is
              // collapsed — otherwise users have no way to read it.
              title={collapsed ? d.name : undefined}
            >
              {/* Marker */}
              <span className="dash-marker">
                {isActive ? '▸' : String(i + 1).padStart(2, '0')}
              </span>

              {/* Name or inline rename — hidden when collapsed. */}
              {!collapsed && (renamingId === d.id ? (
                <RenameInput
                  initialValue={d.name}
                  onCommit={(val) => handleRenameCommit(d.id, val)}
                  onCancel={() => handleRenameCancel(d.id)}
                />
              ) : (
                <span
                  className="dash-name"
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    setRenamingId(d.id);
                  }}
                >
                  {d.name}
                </span>
              ))}

              {/* Kebab menu (PositionedMenu — prototype pattern). Hidden
                  when collapsed; rename / duplicate / delete are still
                  reachable after expanding. */}
              {!collapsed && (
                <DashboardKebab
                  dashboardName={d.name}
                  onRename={() => setRenamingId(d.id)}
                  onDuplicate={() => duplicateDashboard(d.id)}
                  onDelete={() => setPendingDeletionId(d.id)}
                />
              )}
            </div>
          );
        })}

        {dashboards.length === 0 && !collapsed && (
          <Text
            as="div"
            size="md"
            leading="loose"
            align="center"
            style={{ padding: '20px 12px', color: 'var(--ds-ink-3)' }}
          >
            No dashboards yet.
            <br />
            <button
              onClick={handleCreate}
              style={{ color: 'var(--ds-brand)', textDecoration: 'underline', marginTop: '4px' }}
            >
              Create your first one →
            </button>
          </Text>
        )}
      </div>

      </>}

      {/* OMN-28324 AC1: the key pages live on the web app. The two sites show one menu, so these are ordinary rows:
          the same tab, no mark at the end, never the current page here. Hosted only, and only with a served address. */}
      {keyRows.length > 0 && (
        <nav aria-label="Keys" className="local-nav evidence-nav keys-nav">
          {!collapsed && <div className="mvp-nav-title"><Text size="xs" color="tertiary" transform="uppercase" weight="medium" family="sans">Keys</Text></div>}
          {keyRows.map(({ page, icon, href, label }) => (
            <a
              key={page}
              href={href}
              data-testid={`nav-${page}`}
              data-destination={page}
              className="dash-item mvp-nav-item"
              aria-label={label}
              title={collapsed ? label : undefined}
            >
              <span className="dash-marker" aria-hidden="true">{icon}</span>
              {!collapsed && <span className="dash-name">{label}</span>}
            </a>
          ))}
        </nav>
      )}

      <nav aria-label="Evidence" className="local-nav evidence-nav">
        {!collapsed && <div className="mvp-nav-title"><Text size="xs" color="tertiary" transform="uppercase" weight="medium" family="sans">Evidence</Text></div>}
        {renderNavItem({ page: 'delegation-evidence', label: 'Delegation Evidence', icon: <DestinationIcon page="delegation-evidence" /> })}
      </nav>

      {showDeveloperTools && (
        <nav id="developer-navigation" aria-label="Developer" className="local-nav developer-nav">
          {!collapsed && <div className="mvp-nav-title"><Text size="xs" color="tertiary" transform="uppercase" weight="medium" family="sans">Developer</Text></div>}
          {DEVELOPER_PAGES.map(renderNavItem)}
        </nav>
      )}

      <div className={hostedConfirmed ? 'sidebar-settings with-account' : 'sidebar-settings'}>
        <button
          type="button"
          role="checkbox"
          aria-label="Show developer tools"
          aria-checked={showDeveloperTools}
          aria-controls={showDeveloperTools ? 'developer-navigation' : undefined}
          title="Show developer tools"
          className="developer-toggle"
          onClick={() => setShowDeveloperTools(!showDeveloperTools)}
        >
          <SlidersHorizontal size={16} aria-hidden="true" />
          {!collapsed && <><span>Show developer tools</span><span className="developer-switch" aria-hidden="true" /></>}
        </button>
        {/* OMN-28324 AC1: the account button the web app already has, pinned below everything. Hosted only. */}
        {hostedConfirmed && <AccountMenu collapsed={collapsed} accountHref={accountPageHref(accountSite, 'account')} />}
      </div>

      <DeleteDashboardDialog
        dashboardName={
          pendingDeletionId
            ? (dashboards.find((d) => d.id === pendingDeletionId)?.name ?? null)
            : null
        }
        onConfirm={() => {
          if (pendingDeletionId) deleteDashboard(pendingDeletionId);
          setPendingDeletionId(null);
        }}
        onCancel={() => setPendingDeletionId(null)}
      />
    </aside>
  );
}
