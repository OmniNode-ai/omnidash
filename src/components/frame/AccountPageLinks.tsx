// OMN-28324 AC9: a pointer from a hosted dashboard page to the web app page that owns the thing (keys, the account).
// One component draws every such pointer outside the menu, from the one table, so a name or a path is spelled once.
// It draws nothing on the local dashboard, and nothing when the server served no usable web app address.
import { Fragment } from 'react';
import { useAccountSite, useHostedConfirmed } from '@/hooks/useHostedDashboard';
import { ACCOUNT_PAGES, accountPageHref, type AccountPage } from './account-pages';

interface AccountPageLinksProps {
  /** The words before the links. */
  lead: string;
  pages: readonly AccountPage[];
  /** A next step ("Add a provider key") on a page with nothing to show yet, rather than a page named in a sentence. */
  offer?: boolean;
}

export function AccountPageLinks({ lead, pages, offer = false }: AccountPageLinksProps) {
  // Only once the server has said so: a host-name guess never draws a link to the web app.
  const hosted = useHostedConfirmed();
  const site = useAccountSite();
  if (!hosted) return null;
  const links = pages.flatMap((page) => {
    const href = accountPageHref(site, page);
    return href === null ? [] : [{ page, href, text: offer ? ACCOUNT_PAGES[page].offer : ACCOUNT_PAGES[page].label }];
  });
  if (links.length === 0) return null;
  if (offer) {
    return (
      <div className="account-offers" role="group" aria-label="Get started">
        <span className="account-offers-lead">{lead}</span>
        {links.map(({ page, href, text }) => <a key={page} className="account-offer" href={href}>{text}</a>)}
      </div>
    );
  }
  return (
    <p className="account-page-links">
      {lead}{' '}
      {links.map(({ page, href, text }, index) => <Fragment key={page}>{index > 0 && ' or '}<a href={href}>{text}</a></Fragment>)}.
    </p>
  );
}
