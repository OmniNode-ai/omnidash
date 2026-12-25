// OMN-28324 AC1: the account button pinned at the bottom of the hosted dashboard's menu. It is the button the web app
// already has (an initial, the name, the email), so the two sites read as one product: it opens Account, a page on the
// web app, and Log out, which goes through the dashboard's own sign-out address. The local dashboard never renders it.
import { createContext, useContext, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ChevronDown, ChevronUp, IdCard, LogOut, UserRound } from '@/theme/design-system/icons';
import { MenuSeparator, PositionedMenu, usePositionedMenu } from '@/components/ui/positioned-menu';
import { ACCOUNT_PAGES } from '@/components/frame/account-pages';
import { readHostedAccess } from '@/services/onboarding-api';

/** The dashboard's own sign-out address (server/index.ts hands it to the sign-in middleware). */
export const LOG_OUT_PATH = '/logout';

export interface AccountPerson {
  name: string | null;
  email: string | null;
}

export type AccountReader = () => Promise<AccountPerson>;

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);

/** Who is signed in, from the read hosted Settings already makes; anything else reads as nobody named. */
export const readAccountPerson: AccountReader = async () => {
  const read = await readHostedAccess();
  if (read.status !== 'served' || typeof read.body !== 'object' || read.body === null) return { name: null, email: null };
  const body = read.body as Record<string, unknown>;
  return { name: text(body.signed_in_as), email: text(body.email) };
};

/** Tests and other hosts supply their own reader. */
export const AccountReaderContext = createContext<AccountReader>(readAccountPerson);

function useAccountPerson(): AccountPerson {
  const reader = useContext(AccountReaderContext);
  const [person, setPerson] = useState<AccountPerson>({ name: null, email: null });
  useEffect(() => {
    let live = true;
    reader().then((value) => { if (live) setPerson(value); }, () => { /* unreadable: the button stays unnamed */ });
    return () => { live = false; };
  }, [reader]);
  return person;
}

/**
 * The first whole character of a name, upper case. A name may start with an emoji or a letter built from several code
 * points: its first character is that whole cluster, never the first half of it.
 */
export function initialOf(name: string): string {
  const first = typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(name)[Symbol.iterator]().next().value?.segment
    : Array.from(name)[0];
  return (first ?? '').toLocaleUpperCase();
}

interface AccountMenuProps {
  collapsed: boolean;
  /** The web app's Account page, or null when the dashboard was served no web app address. */
  accountHref: string | null;
}

export function AccountMenu({ collapsed, accountHref }: AccountMenuProps) {
  const person = useAccountPerson();
  const menu = usePositionedMenu();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const itemsRef = useRef<HTMLDivElement>(null);
  // A press on the button while the menu is open is, to the menu, a press outside itself: it closes. The click that
  // follows the same press must then leave it closed, not open it again.
  const pressedWhileOpen = useRef(false);
  // Null while the account is not read, when the read fails and when the token names nobody: the button then shows a
  // person icon and the word Account, never a letter that reads as somebody's initial.
  const shown = person.name ?? person.email;
  // The email is the second line only when it is not already the first.
  const second = shown !== null && person.email !== null && person.email !== shown ? person.email : null;
  const close = () => {
    menu.close();
    buttonRef.current?.focus();
  };

  // Opening moves the focus to the first entry: the menu is drawn at the end of the page, so Tab from the button would
  // otherwise walk the whole page before reaching it.
  useEffect(() => {
    if (menu.isOpen) itemsRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [menu.isOpen]);

  const onMenuKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = [...(itemsRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    if (items.length === 0) return;
    const at = items.indexOf(document.activeElement as HTMLElement);
    const go = (index: number) => {
      event.preventDefault();
      items[(index + items.length) % items.length]?.focus();
    };
    if (event.key === 'ArrowDown') go(at + 1);
    else if (event.key === 'ArrowUp') go(at <= 0 ? items.length - 1 : at - 1);
    else if (event.key === 'Home') go(0);
    else if (event.key === 'End') go(items.length - 1);
    else if (event.key === 'Tab') {
      event.preventDefault();
      close();
    }
  };

  return (
    <div className="sidebar-account">
      <button
        ref={buttonRef}
        type="button"
        className="account-button"
        aria-haspopup="menu"
        aria-expanded={menu.isOpen}
        aria-label={shown === null ? 'Account menu' : `Account menu for ${shown}`}
        title={collapsed ? shown ?? 'Account' : undefined}
        onPointerDown={() => { pressedWhileOpen.current = menu.isOpen; }}
        onClick={(event) => {
          // A click made by the keyboard has detail 0 and no press before it, so an old note from a press that ended
          // somewhere else does not count. The note is not cleared when the pointer leaves: a finger "leaves" the
          // button between its press and its click.
          const closing = menu.isOpen || (event.detail !== 0 && pressedWhileOpen.current);
          pressedWhileOpen.current = false;
          if (closing) close();
          else menu.open(event);
        }}
      >
        <span className="account-initial" aria-hidden="true">
          {shown === null ? <UserRound size={16} aria-hidden="true" /> : initialOf(shown)}
        </span>
        {!collapsed && (
          <span className="account-lines">
            <span className="account-name">{shown ?? 'Account'}</span>
            {second !== null && <span className="account-email">{second}</span>}
          </span>
        )}
        {!collapsed && (menu.isOpen ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronUp size={14} aria-hidden="true" />)}
      </button>
      {menu.isOpen && (
        <PositionedMenu anchor={menu.anchor} onClose={close} placement={collapsed ? 'right-end' : 'top-start'} minWidth={212}>
          <div ref={itemsRef} className="account-menu" onKeyDown={onMenuKey}>
            {/* The one place the whole name and email can be read: the button cuts a long one short, this wraps it. */}
            {shown !== null && (
              <>
                <div className="account-menu-head">
                  <span className="account-name">{shown}</span>
                  {second !== null && <span className="account-email">{second}</span>}
                </div>
                <MenuSeparator />
              </>
            )}
            {accountHref !== null && (
              <>
                <a role="menuitem" className="menu-item" href={accountHref}>
                  <IdCard size={14} aria-hidden="true" /> {ACCOUNT_PAGES.account.label}
                </a>
                <MenuSeparator />
              </>
            )}
            <form method="get" action={LOG_OUT_PATH} className="account-log-out">
              <button type="submit" role="menuitem" className="menu-item danger">
                <LogOut size={14} aria-hidden="true" /> Log out
              </button>
            </form>
          </div>
        </PositionedMenu>
      )}
    </div>
  );
}
