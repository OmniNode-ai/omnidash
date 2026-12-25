// @vitest-environment node
/**
 * OMN-27474 AC6: the dashboard settings answer says whether this dashboard is hosted.
 *
 * The pages hide the sections nothing writes in the cloud (src/hooks/useHostedDashboard.ts), and they learn that they
 * are on the hosted dashboard from GET /api/settings/dashboard. The server is hosted when it signs customers in
 * (auth.tenant_mode 'required'); the local dashboard runs with it disabled. AC20 adds the deployed base URL
 * (tests/server/settings-hosted-base-url.omn27474.test.ts): dev.dash runs with tenant mode disabled.
 *
 * Failure modes this file is written against:
 * - the answer carries no hosted field, so every page falls back to the host-name guess;
 * - hosted follows something other than the sign-in mode, so a local dashboard hides its own sections;
 * - adding hosted drops the work figures setting the Overview already reads.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

async function buildApp() {
  vi.resetModules();
  const routes = (await import('../../server/routes.js')).default;
  const app = express();
  app.use(express.json());
  app.use(routes);
  return app;
}

afterEach(() => {
  delete process.env.OMNIDASH_TENANT_AUTH_MODE;
  delete process.env.OMNIDASH_OIDC_ISSUER_URL;
  delete process.env.OMNIWEB_BASE_URL;
});

describe('OMN-27474 AC6: /api/settings/dashboard says whether the dashboard is hosted', () => {
  it('settings_hosted: a server that signs customers in answers hosted true, with the work figures off by default', async () => {
    process.env.OMNIDASH_TENANT_AUTH_MODE = 'required';
    process.env.OMNIDASH_OIDC_ISSUER_URL = 'http://127.0.0.1:9/realms/omninode';
    const res = await request(await buildApp()).get('/api/settings/dashboard');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ show_work_figures: false, hosted: true, account_site: null });
  });

  it('settings_local: the local dashboard answers hosted false, with the work figures on by default', async () => {
    process.env.OMNIDASH_TENANT_AUTH_MODE = 'disabled';
    const res = await request(await buildApp()).get('/api/settings/dashboard');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ show_work_figures: true, hosted: false, account_site: null });
  });
});
