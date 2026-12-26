import express from 'express';
import compression from 'compression';
import rateLimit from 'express-rate-limit';
import http from 'http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import routes, { checkProjectionReachable, createLifecycle, isHostedServer } from './routes.js';
import { authMiddleware } from './auth-middleware.js';
import { getSessionMiddleware, getStore } from './session.js';
import { getKeycloak } from './keycloak.js';
import { servedAccountSite } from '../src/handlers/account-site.js';
import { endedSessionGuard } from '../src/handlers/sign-in-session.js';
import {
  normalizeOidcIssuerQuery,
  shouldProtectBrowserNavigation,
} from './auth-navigation.js';
import {
  loadAuthConfig,
  primeContractStoreSecrets,
  loadCapabilityHeartbeatConfig,
  loadOnboardingConfig,
} from './data-source-contract.js';
import { buildOnboardingRouter } from './onboarding/bootstrap.js';
import {
  startCapabilityHeartbeat,
  type CapabilityHeartbeatHandle,
  type CapabilityDeclarationEnvelope,
} from './renderer-capability-producer.js';
import { webRendererCapability } from '../shared/types/web-renderer-capability.js';
import { invokeRuntimeCommand } from './runtime-skill-client.js';

const PORT = parseInt(process.env.PORT ?? '3002', 10);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const ALLOWED_ORIGINS: ReadonlySet<string> = (() => {
  const origins = new Set<string>(['http://localhost:3000', 'http://localhost:5173', 'http://localhost:4173']);
  const base = process.env.OMNIDASH_BASE_URL;
  if (base) origins.add(base.replace(/\/$/, ''));
  return origins;
})();

// Public paths that bypass JWT auth.
const PUBLIC_PATHS = new Set(['/api/health-probe', '/api/runtime-config']);

export const app = express();

// The cluster ingress terminates TLS and forwards plain HTTP to this pod, so
// req.protocol reports "http" unless the X-Forwarded-* headers are trusted.
// keycloak-connect builds its OAuth redirect_uri from req.protocol, so without
// this it sends Keycloak an http:// callback, which is not a registered redirect
// URI on the omnidash client, and login fails with 400 before the SPA ever loads.
// 1 = trust exactly one hop (the ingress); do not widen this without a reason,
// since a blanket trust lets clients spoof X-Forwarded-For.
app.set('trust proxy', 1);

// Keycloak adds an RFC 9207 `iss` query parameter to authorization responses,
// but keycloak-connect 26.1.1 leaves it in the browser URL. Validate the issuer
// before removing it so the adapter receives a canonical callback and expired
// sessions cannot accumulate duplicate issuer parameters across login retries.
app.use((req, res, next) => {
  const normalization = normalizeOidcIssuerQuery(
    req.originalUrl || req.url,
    process.env.KEYCLOAK_ISSUER ?? '',
  );
  if (normalization.kind === 'rejected') {
    res.status(400).json({ error: 'invalid_oidc_issuer' });
    return;
  }
  if (normalization.kind === 'normalized') {
    req.url = normalization.url;
    req.originalUrl = normalization.url;
  }
  next();
});

// Health probe — registered before auth so k8s liveness/readiness checks never require a token.
// OMN-26665 AC2: the probe is real. 503 until the built bundle exists and the projection API answers,
// and again while the pod drains on SIGTERM.
const SHUTDOWN_GRACE_MS = parseInt(process.env.OMNIDASH_SHUTDOWN_GRACE_MS ?? '25000', 10);
let capabilityHeartbeat: CapabilityHeartbeatHandle | null = null;
const lifecycle = createLifecycle({
  distDir: path.resolve(__dirname, '..', 'dist'),
  checkProjection: checkProjectionReachable,
  graceMs: SHUTDOWN_GRACE_MS,
  stopHeartbeat: () => capabilityHeartbeat?.stop(),
  exit: (code) => process.exit(code),
});
app.use(lifecycle.middleware);
app.get('/api/health-probe', lifecycle.readinessHandler);

// OMN-17188 (CodeQL #8 js/missing-rate-limiting): broad flood control for every
// handler below, including the static `dist/` middleware and the SPA
// history-fallback `sendFile`. Deliberately generous -- the dashboard is a
// polling SPA (many panels, auto-refresh down to 5s, plus static subresources),
// so this is a ceiling on abuse, not a per-user quota. It is mounted AFTER the
// `/api/health-probe` route above so k8s liveness/readiness probes can never be
// throttled into restarting a healthy pod.
//
// `trust proxy` is already 1 (the ingress), so `req.ip` is the real client
// address and each client gets its own bucket rather than all traffic
// collapsing into the ingress IP.
const GENERAL_WINDOW_MS = 60_000;
const GENERAL_MAX_REQUESTS = 1_200;
app.use(
  rateLimit({
    windowMs: GENERAL_WINDOW_MS,
    limit: GENERAL_MAX_REQUESTS,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'too_many_requests' },
  }),
);

// OMN-14152: gzip/deflate every response (JSON reads + the static SPA bundle alike).
app.use(compression());

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.header('Access-Control-Allow-Origin', origin);
    res.header('Vary', 'Origin');
  }
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') {
    res.sendStatus(204);
    return;
  }
  next();
});
app.use(express.json());

// Session middleware — must run before keycloak and auth so req.session is
// populated when authMiddleware checks for a session-stored Keycloak grant.
const sessionMiddleware = getSessionMiddleware();
app.use(sessionMiddleware);

// Keycloak middleware — handles OAuth callback, /logout, and backchannel
// /k_logout. Must run after session middleware.
// OMN-25104: read store: secret refs from the settings store before keycloak is built.
await primeContractStoreSecrets();
const keycloak = getKeycloak(getStore());
app.use(keycloak.middleware({ logout: '/logout' }));

// OMN-28324 AC8: a session the sign-in server has ended (a log out on the web app this dashboard shares its menu
// with) is refused here too. Only where that web app is named; local, and a cloud without the setting, never ask.
if (servedAccountSite(isHostedServer(), process.env.OMNIWEB_BASE_URL) !== null) {
  const refuseEndedSession = endedSessionGuard(process.env.KEYCLOAK_ISSUER ?? '', shouldProtectBrowserNavigation);
  app.use((req, res, next) => (PUBLIC_PATHS.has(req.path) ? next() : refuseEndedSession(req, res, next)));
}

// Only top-level SPA document navigations may initiate Keycloak login. Protecting
// projection reads, favicon requests, or static subresources creates competing
// authorization-code flows in the same session and overwrites the saved callback
// URI. Non-document requests fall through to the normal 401/403 auth boundary.
keycloak.redirectToLogin = shouldProtectBrowserNavigation;
const protectBrowserNavigation = keycloak.protect();
app.use((req, res, next) => {
  if (PUBLIC_PATHS.has(req.path) || !shouldProtectBrowserNavigation(req)) return next();
  return protectBrowserNavigation(req, res, next);
});

const authConfig = loadAuthConfig();
// OMN-10875: self-service onboarding routes mount BEFORE the auth boundary —
// a brand-new user's session has no tenant claim yet, and the boundary would 403
// exactly the users onboarding exists for.
app.use(buildOnboardingRouter(loadOnboardingConfig(), authConfig));
// Single authoritative auth/tenant boundary: checks the confidential
// server-side session first (browser), then Bearer token (API clients), attaches
// req.tenant, and threads that verified identity through AsyncLocalStorage.
// Keeping this as one boundary avoids requiring a browser session to also carry
// a Bearer token before its session can be evaluated.
// OMN-17188 (CodeQL #7 js/missing-rate-limiting): the auth boundary below runs
// session lookup and `jose` JWT verification on every non-public request, on a
// public-facing host. Unthrottled, that is a credential-stuffing and
// session-probing oracle -- and it sits in front of the session store tracked
// by OMN-16702.
//
// `skipSuccessfulRequests` is the important part: only requests that end 4xx/5xx
// count against the bucket, so a legitimately authenticated user polling
// projections is never throttled no matter how many panels are open, while an
// attacker replaying credentials burns the budget on their own failures.
const AUTH_FAILURE_WINDOW_MS = 15 * 60_000;
const AUTH_FAILURE_MAX = 100;
app.use(
  rateLimit({
    windowMs: AUTH_FAILURE_WINDOW_MS,
    limit: AUTH_FAILURE_MAX,
    skipSuccessfulRequests: true,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'too_many_failed_auth_attempts' },
  }),
);
app.use((req, res, next) => {
  if (PUBLIC_PATHS.has(req.path)) return next();
  return authMiddleware(req, res, next);
});

app.use(routes);

// OMN-14152: co-locate the built SPA on this server so one process serves the
// dashboard HTML, the /api/* routes, and /projection/* reads — same-origin, no
// CORS, no second static host to deploy. `dist/` is produced by `npm run build`
// and is gitignored; in a checkout without a build it is simply empty and this
// middleware serves nothing (routes above still work).
const distDir = path.resolve(__dirname, '..', 'dist');
app.use(express.static(distDir));
// SPA history-fallback: any GET that isn't an API/projection read and didn't
// match a static asset above falls through to index.html so client-side
// routing (wouter) can resolve the path. API/projection misses must still 404
// normally rather than being masked by the app shell.
app.use((req, res, next) => {
  // OMN-18159: '/projections' is named explicitly -- it does not match the
  // '/projection/' prefix -- so a miss 404s like every other data read instead
  // of being masked by the app shell, which would hand the client HTML where it
  // expects the exposure catalogue.
  if (
    req.method !== 'GET'
    || req.path.startsWith('/api/')
    || req.path.startsWith('/projection/')
    || req.path === '/projections'
  ) {
    next();
    return;
  }
  res.sendFile(path.join(distDir, 'index.html'), (err) => {
    if (err) next(err);
  });
});

const httpServer = http.createServer(app);
// OMN-14152: explicit, generous socket timeouts. Traffic to this box can ride
// a lossy/relayed network path (e.g. a Tailscale DERP hop with real packet
// loss), so a slow-but-progressing download must not be cut mid-transfer.
// Node's own default `server.timeout` is already 0 (no timeout) as of
// Node 13+, but stating it here removes any doubt and documents intent —
// this is not an accident of the runtime default. keepAliveTimeout only
// bounds IDLE time between requests on a persistent connection (unrelated to
// an in-flight response), left at Node's default.
httpServer.timeout = 0;

// OMN-12969: the `/ws` WebSocket invalidation bridge was removed. It accepted
// connections and exposed a `broadcast()` helper, but nothing ever called
// `broadcast()` (no Kafka consumer was ever wired to it), so it never delivered
// an INVALIDATE frame. The deployed dashboard targets the FastAPI projection
// backend for live data, which has no `/ws` route — so the browser's upgrade was
// rejected (403). Panels are poll-only via useProjectionQuery; this Express
// process now serves HTTP projection reads and the generic runtime HTTP edge only.
// Reintroducing a client-side socket is guarded by local/no-projection-websocket.

// Only start listening when this file is the entrypoint — importing it from
// a test or another module must not bind to a port. ESM equivalent of the
// `require.main === module` idiom.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // OMN-14974: capability declarations use the generic runtime edge. The
  // runtime resolves the contract topic and owns the broker/IAM lifecycle.
  const heartbeatConfig = loadCapabilityHeartbeatConfig();
  if (heartbeatConfig.enabled) {
    capabilityHeartbeat = startCapabilityHeartbeat({
      intervalMs: heartbeatConfig.intervalMs,
      input: { capability: webRendererCapability() },
      deps: {
        publish: async (_topic, value) => {
          const envelope = value as CapabilityDeclarationEnvelope;
          await invokeRuntimeCommand({
            commandName: 'node_renderer_capability_projection',
            payload: envelope.payload,
            correlationId: envelope.correlation_id,
            timeoutMs: 10_000,
          });
        },
      },
    });
    console.log(
      `[omnidash server] renderer capability heartbeat started through runtime edge (every ${heartbeatConfig.intervalMs}ms)`,
    );
  }

  lifecycle.attach(httpServer);
  const shutdown = () => { void lifecycle.shutdown(); };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  httpServer.listen(PORT, () => {
    console.log(`[omnidash server] Listening on port ${PORT}`);
  });
}
