import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { ConceptIcon } from '@/components/dashboard/FieldIcon';
import { DestinationIcon } from '@/navigation/destination-icons';
import { LocalDashboardPage, type LocalDashboardCache } from './LocalDashboardPage';
import { HostedAccess, HostedSystemStatus } from './hosted-settings';
import { AccountPageLinks } from '@/components/frame/AccountPageLinks';
import type { AccountPage } from '@/components/frame/account-pages';
import { useHostedDashboard } from '@/hooks/useHostedDashboard';

// OMN-21970 AC10 (Lakshman 2026-11-02, "yes best way", after a review of how leading AI products lay out settings):
// Settings has a section menu down its left side and shows the chosen section beside it, as Linear, Vercel and
// OpenRouter settings do. This replaces OMN-21166 part 26's one long page with no section handling (AC154). The chosen
// section is the URL hash (#access), so a link opens it and a reload keeps it; no hash, or one no section has, opens
// Model providers. Every section stays rendered and only the chosen one is visible, so each embedded page keeps its own
// panels, states and served reads (AC156) and switching sections reads nothing again. Model providers come first, then
// Access, Pricing and routing, and System status last, since service health is watched, not set (AC158).
// /api-keys and /credentials stay retired (AC155); there is still no Appearance section (AC169a).
export const SETTINGS_SECTIONS = [
  { id: 'settings-model-providers', hash: 'providers', page: 'credentials', title: 'Model providers', icon: 'credentials', single: true,
    description: 'The AI provider accounts OmniNode can use for your delegations.' },
  { id: 'settings-access', hash: 'access', page: 'api-keys', title: 'Access', icon: 'local-access', single: false,
    description: 'Your local identity and how this dashboard is protected.' },
  { id: 'settings-pricing', hash: 'pricing', page: 'pricing', title: 'Pricing and routing', icon: 'baseline', single: true,
    description: 'The baseline model your savings are measured against, and its pricing version.' },
  { id: 'settings-system-status', hash: 'system', page: 'status', title: 'System status', icon: 'host', single: true,
    description: 'Whether the OmniNode services on this machine are running.' },
] as const;

type SectionHash = (typeof SETTINGS_SECTIONS)[number]['hash'];

/**
 * OMN-27474 r7 AC34/AC35 (AC6 amended, operator ruling 2026-12-23): the hosted dashboard has the same four
 * sections. Its Access and System status are the cloud's (src/pages/hosted-settings.tsx), since the local pages describe
 * this machine, and they read as the cloud's.
 */
const HOSTED_DESCRIPTIONS: Partial<Record<SectionHash, string>> = {
  access: 'Who is signed in and how this dashboard is protected.',
  system: 'Whether the OmniNode cloud services this dashboard reads are answering.',
};

/** OMN-28324 AC9: the web app page that owns what a hosted section shows; the section names it (hosted only). */
const SECTION_ACCOUNT_PAGE: Partial<Record<SectionHash, { lead: string; page: AccountPage }>> = {
  providers: { lead: 'Add or change keys on', page: 'provider-keys' },
  access: { lead: 'Manage your account on', page: 'account' },
};

function SectionBody({ hash, page, hosted, navigationCache }: {
  hash: SectionHash; page: (typeof SETTINGS_SECTIONS)[number]['page']; hosted: boolean; navigationCache: LocalDashboardCache;
}) {
  if (hosted && hash === 'access') return <HostedAccess />;
  if (hosted && hash === 'system') return <HostedSystemStatus />;
  return <LocalDashboardPage pageName={page} embedded navigationCache={navigationCache} />;
}

/** The section a hash names, or Model providers for no hash or one no section has. */
export function sectionFromHash(hash: string): SectionHash {
  const wanted = hash.replace(/^#/, '');
  return SETTINGS_SECTIONS.find(section => section.hash === wanted)?.hash ?? 'providers';
}

function useSectionHash(): SectionHash {
  const read = () => sectionFromHash(typeof window === 'undefined' ? '' : window.location.hash);
  const [current, setCurrent] = useState<SectionHash>(read);
  useEffect(() => {
    const update = () => setCurrent(read());
    window.addEventListener('hashchange', update);
    return () => window.removeEventListener('hashchange', update);
  }, []);
  return current;
}

/**
 * OMN-23330 AC12: a section tab is a "#access" link that no element carries as its id, so switching sections kept the
 * scroll, and when the page was scrolled the new section opened with its top under the stuck tabs. On a switch, a section
 * whose top sits above the tabs' bottom is brought to just below them; one already in view is left where it is.
 */
function useSectionInView(current: SectionHash) {
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    const menu = document.querySelector('.local-settings-menu');
    const section = document.getElementById(SETTINGS_SECTIONS.find(entry => entry.hash === current)!.id);
    if (!menu || !section) return;
    const tabs = menu.getBoundingClientRect();
    if (section.getBoundingClientRect().top >= tabs.bottom) return;
    section.style.scrollMarginTop = `${tabs.height + 12}px`;
    section.scrollIntoView?.({ block: 'start' });
  }, [current]);
}

export function SettingsPage({ navigationCache }: { navigationCache: LocalDashboardCache }) {
  const current = useSectionHash();
  // OMN-27474 r7 AC34/AC35: every section on both dashboards; the hosted Access and System status are the cloud's.
  const hosted = useHostedDashboard();
  const sections = SETTINGS_SECTIONS;
  useSectionInView(current);
  return <main data-destination="local-settings" aria-label="Settings page" className="local-dashboard-page local-dashboard-page--settings">
    <header className="local-dashboard-header">
      <div className="local-dashboard-title">
        <span className="local-dashboard-page-icon" aria-hidden="true"><DestinationIcon page="local-settings" size={20} /></span>
        <div><h1>Settings</h1></div>
      </div>
    </header>
    <div className="local-settings-layout">
      <nav className="local-settings-menu" aria-label="Settings sections">
        <p className="local-settings-menu-label">Sections</p>
        <ol>{sections.map((section, index) => {
          const active = section.hash === current;
          return <li key={section.id}>
            {/* Overview's stat tabs (Lakshman 2026-11-05, "Settings ... like runs, overview"): each section in its concept colour,
                its glyph in a tinted chip; the chosen one a tinted card with a border in that colour. */}
            <a className="local-settings-link" href={`#${section.hash}`} aria-current={active ? 'page' : undefined} data-active={active ? 'true' : undefined}
              style={{ '--tab-tone': `var(--ds-field-${section.icon})` } as CSSProperties}>
              <span className="local-settings-index mono" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
              {/* The section's concept icon from the registry, so it carries the same glyph and colour wherever the concept appears. */}
              <span className="local-settings-chip ins-chip-icon" aria-hidden="true" data-identity-decoration="tab-chip"><ConceptIcon concept={section.icon} label={section.title} size={16} /></span><span>{section.title}</span>
            </a>
          </li>;
        })}</ol>
      </nav>
      <div className="local-settings-content">
        {/* A section takes no landmark name, so the "Model providers" region stays the provider list's own (OMN-20816). */}
        {sections.map((section, index) => <section key={section.id} id={section.id} hidden={section.hash !== current}
          className={`local-settings-section${section.single ? ' local-settings-section--single' : ''}`}>
          <p className="local-settings-eyebrow mono" aria-hidden="true">{`Section ${String(index + 1).padStart(2, '0')} of ${String(sections.length).padStart(2, '0')}`}</p>
          <h2 id={`${section.id}-heading`}>{section.title}</h2>
          <p className="local-settings-description">{(hosted ? HOSTED_DESCRIPTIONS[section.hash] : undefined) ?? section.description}</p>
          {SECTION_ACCOUNT_PAGE[section.hash] && <AccountPageLinks lead={SECTION_ACCOUNT_PAGE[section.hash]!.lead} pages={[SECTION_ACCOUNT_PAGE[section.hash]!.page]} />}
          <SectionBody hash={section.hash} page={section.page} hosted={hosted} navigationCache={navigationCache} />
        </section>)}
      </div>
    </div>
  </main>;
}
