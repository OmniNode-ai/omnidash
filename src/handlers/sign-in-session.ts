/**
 * OMN-28324 AC8: is the sign-in behind this dashboard session still open?
 *
 * The dashboard keeps its own session, and a log out on the web app ends the session at the sign-in server, not here.
 * Only the sign-in server knows the session has ended, so it is asked, with the token it issued, at its standard
 * userinfo endpoint. A 401 is a session that has ended. Anything that is not a 200 or a 401 (no answer in time, an
 * error, a redirect) says nothing about the session: it is kept, as before this check, so a sign-in server that is
 * down does not sign everybody out, and the token still expires within minutes.
 *
 * Mounted after keycloak-connect has read the session and before anything is protected, on the hosted dashboard that
 * shares its menu with the web app (OMNIWEB_BASE_URL) and nowhere else.
 */
import { decodeJwt } from 'jose';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

type Verdict = { state: 'live' | 'ended' } | { state: 'unknown'; reason: string };

const TIMEOUT_MS = 2_000;
/** How long one answer serves the reads of an open page. Opening a page always asks again. */
const SHARED_MS = 5_000;
/** A token refused this soon after it was issued: signing in again would only be refused again. */
const FRESH_SECONDS = 10;
const GRANT = 'keycloak-token';

/** What express-session and keycloak-connect put on a request, as far as this file touches it. */
interface SignedInRequest {
  session?: Record<string, unknown>;
  kauth?: { grant?: unknown };
}

async function ask(issuer: string, accessToken: string): Promise<Verdict> {
  try {
    const response = await fetch(`${issuer.replace(/\/+$/, '')}/protocol/openid-connect/userinfo`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    // Only the status is read; the body is the person's profile and is dropped unread.
    await response.body?.cancel();
    if (response.status === 200) return { state: 'live' };
    if (response.status === 401) return { state: 'ended' };
    return { state: 'unknown', reason: `status ${response.status}` };
  } catch (err) {
    // The error's name only: a message can carry the address.
    return { state: 'unknown', reason: err instanceof Error ? err.name : 'no answer' };
  }
}

function sessionAccessToken(session: Record<string, unknown> | undefined): string | null {
  const raw = session?.[GRANT];
  if (typeof raw !== 'string') return null;
  try {
    const grant: unknown = JSON.parse(raw);
    if (typeof grant !== 'object' || grant === null || !('access_token' in grant)) return null;
    return typeof grant.access_token === 'string' && grant.access_token !== '' ? grant.access_token : null;
  } catch {
    return null;
  }
}

/** True for a token issued a moment ago, and for one whose issue time cannot be read. */
function isFresh(accessToken: string): boolean {
  try {
    const { iat } = decodeJwt(accessToken);
    return typeof iat !== 'number' || Date.now() / 1000 - iat < FRESH_SECONDS;
  } catch {
    return true;
  }
}

const REFUSED_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Signed out</title></head>
<body><h1>You are signed out</h1><p>Your session has ended. Sign in again to continue.</p><p><a href="/">Sign in</a></p></body></html>`;

/** Read the session again from its store. False when it is gone, or cannot be read. */
function reloadSession(req: Request): Promise<boolean> {
  return new Promise((done) => req.session.reload((err: unknown) => done(!err)));
}

/** `isPageOpen` tells the opening of a page, which may start a sign-in, from a read made by an open page. */
export function endedSessionGuard(issuer: string, isPageOpen: (req: Request) => boolean): RequestHandler {
  const answers = new Map<string, { at: number; verdict: Promise<Verdict> }>();

  function verdictFor(accessToken: string, reuse: boolean): Promise<Verdict> {
    const now = Date.now();
    for (const [token, { at }] of answers) if (now - at >= SHARED_MS) answers.delete(token);
    const known = answers.get(accessToken);
    if (reuse && known) return known.verdict;
    const verdict = ask(issuer, accessToken);
    answers.set(accessToken, { at: now, verdict });
    return verdict;
  }

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const signedIn = req as unknown as SignedInRequest;
    const accessToken = sessionAccessToken(signedIn.session);
    if (!accessToken) return next();
    const openingPage = isPageOpen(req);
    const verdict = await verdictFor(accessToken, !openingPage);
    if (verdict.state === 'live') return next();
    if (verdict.state === 'unknown') {
      console.error(`[omnidash auth] The sign-in server could not confirm the session (${verdict.reason}); keeping it until its token expires`);
      return next();
    }
    if (signedIn.kauth) delete signedIn.kauth.grant;
    // The answer took a moment. A sign-in finished meanwhile in another tab is in the store, not in this request's
    // copy: it is kept, and the page is asked for again with it.
    const newer = (await reloadSession(req)) && sessionAccessToken(signedIn.session) !== accessToken;
    if (newer && sessionAccessToken(signedIn.session)) {
      if (openingPage) return res.redirect(303, req.originalUrl);
      return next();
    }
    // Forget the session here. A page then starts a sign-in and a data read gets the usual 401.
    delete signedIn.session?.[GRANT];
    if (openingPage && isFresh(accessToken)) {
      res.status(401).type('html').send(REFUSED_PAGE);
      return;
    }
    next();
  };
}
