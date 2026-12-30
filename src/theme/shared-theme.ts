// OMN-28734: the hosted dev dashboard and its account pages sit at two addresses under one menu, and a browser keeps
// each address's storage apart. So the theme on screen is also left in one cookie on the parent domain they share. It
// holds only "light" or "dark". Its name says dev, and only the hosted dev dashboard writes it: production, staging and
// a local dashboard keep the choice in their own storage alone.
import { environmentLabel } from '@/components/frame/environment-label';

const COOKIE = 'omnidash-dev-theme';
const YEAR_SECONDS = 365 * 24 * 60 * 60;

export function shareTheme(theme: string, host: string = window.location.hostname): void {
  if (environmentLabel(host) !== 'DEV' || (theme !== 'light' && theme !== 'dark')) return;
  const parent = host.split('.').slice(-2).join('.');
  try {
    document.cookie = `${COOKIE}=${theme}; Domain=${parent}; Path=/; Max-Age=${YEAR_SECONDS}; Secure; SameSite=Lax`;
  } catch { /* A browser that refuses the write, as in a sandboxed frame, still draws the page in this theme. */ }
}
