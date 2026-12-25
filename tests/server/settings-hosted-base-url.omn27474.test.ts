// @vitest-environment node
/**
 * OMN-27474 AC20: the deployed dashboard answers hosted true.
 *
 * dev.dash.omninode.ai signs customers in through its session login, but its auth.tenant_mode is 'disabled' (no cloud
 * overlay sets OMNIDASH_TENANT_AUTH_MODE), so AC6's rule (hosted only when tenant mode is 'required') answered
 * hosted false there and the hosted-only behaviour (AC6 hidden sections, AC12 dropped empty columns) never switched on
 * in the cloud. The server now also counts as hosted when its OMNIDASH_BASE_URL, which every cloud overlay sets, names
 * a host that is not a loopback address: the same rule the page's own first guess uses (environmentLabel).
 *
 * Failure modes this file is written against:
 * - F1 the dev.dash server (base URL https://dev.dash.omninode.ai, tenant mode disabled) answers hosted false;
 * - F2 a host the label table does not know (prod's https://dash.omninode.ai) answers hosted false;
 * - F3 (guard) a developer's server on a loopback base URL starts hiding its own sections;
 * - F4 (guard) a malformed base URL throws instead of answering local;
 * - F5 (guard) hosted true loses the work figures default (off on hosted unless the store says otherwise).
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

async function answer(baseUrl: string | undefined) {
  process.env.OMNIDASH_TENANT_AUTH_MODE = 'disabled';
  if (baseUrl === undefined) delete process.env.OMNIDASH_BASE_URL;
  else process.env.OMNIDASH_BASE_URL = baseUrl;
  const res = await request(await buildApp()).get('/api/settings/dashboard');
  expect(res.status).toBe(200);
  return res.body;
}

afterEach(() => {
  delete process.env.OMNIDASH_TENANT_AUTH_MODE;
  delete process.env.OMNIDASH_BASE_URL;
});

describe('OMN-27474 AC20: the deployed dashboard is hosted', () => {
  it('F1 + F5: the dev.dash server answers hosted true, with the work figures off by default', async () => {
    expect(await answer('https://dev.dash.omninode.ai')).toEqual({ show_work_figures: false, hosted: true, account_site: null });
  });

  it('F2: a public host the label table does not name is hosted too', async () => {
    expect((await answer('https://dash.omninode.ai/')).hosted).toBe(true);
  });

  it('F3: a loopback base URL stays local', async () => {
    for (const base of ['http://localhost', 'http://127.0.0.1:5173/', 'http://[::1]:8080']) {
      expect(await answer(base)).toEqual({ show_work_figures: true, hosted: false, account_site: null });
    }
  });

  it('F4: a malformed or empty base URL answers local and never fails', async () => {
    for (const base of ['not a url', '   ', '']) {
      expect(await answer(base)).toEqual({ show_work_figures: true, hosted: false, account_site: null });
    }
  });
});
