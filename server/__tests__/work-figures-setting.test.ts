/**
 * OMN-26044 — the Running and Done figures show or hide by one store setting, read live through an injected reader.
 * Exemplar: secret-store-ref.omn25104.test.ts (store reads with an injected fetch).
 */
import { describe, it, expect } from 'vitest';
import {
  WORK_FIGURES_SETTING,
  parseToggle,
  resolveWorkFiguresVisible,
  readStoreSetting,
} from '../work-figures-setting.js';

const BOOT = {
  OMNIDASH_SECRET_STORE_ADDR: 'http://store.test:8080',
  OMNIDASH_SECRET_STORE_PROJECT_ID: 'proj-1',
  OMNIDASH_SECRET_STORE_ENVIRONMENT: 'dev',
  OMNIDASH_SECRET_STORE_PATH: '/shared/env/',
  OMNIDASH_SECRET_STORE_CLIENT_ID: 'ident-id',
  OMNIDASH_SECRET_STORE_CLIENT_SECRET: 'ident-secret',
};

function fakeFetch(value: string, status = 200, urls: string[] = []) {
  return (async (url: string | URL) => {
    urls.push(String(url));
    if (String(url).endsWith('/api/v1/auth/universal-auth/login')) {
      return new Response(JSON.stringify({ accessToken: 'tok' }), { status: 200 });
    }
    return new Response(JSON.stringify({ secret: { secretValue: value } }), { status });
  }) as unknown as typeof fetch;
}

describe('work figures setting', () => {
  it('names one store setting', () => {
    expect(WORK_FIGURES_SETTING).toBe('OMNIDASH_SHOW_WORK_FIGURES');
  });

  it('parses on and off words, and nothing else', () => {
    expect(parseToggle(' TRUE ')).toBe(true);
    expect(parseToggle('1')).toBe(true);
    expect(parseToggle('off')).toBe(false);
    expect(parseToggle('0')).toBe(false);
    expect(parseToggle('maybe')).toBeNull();
    expect(parseToggle(null)).toBeNull();
  });

  it('a hosted customer account defaults off, the local dashboard defaults on', async () => {
    expect(await resolveWorkFiguresVisible(true, async () => null)).toBe(false);
    expect(await resolveWorkFiguresVisible(false, async () => null)).toBe(true);
  });

  it('the setting wins over the default either way', async () => {
    expect(await resolveWorkFiguresVisible(true, async () => 'true')).toBe(true);
    expect(await resolveWorkFiguresVisible(false, async () => 'false')).toBe(false);
  });

  it('an unreadable or unparseable setting is the default, never an error', async () => {
    const boom = async () => { throw new Error('store down'); };
    expect(await resolveWorkFiguresVisible(true, boom)).toBe(false);
    expect(await resolveWorkFiguresVisible(false, boom)).toBe(true);
    expect(await resolveWorkFiguresVisible(true, async () => 'garbage')).toBe(false);
    expect(await resolveWorkFiguresVisible(false, async () => 'garbage')).toBe(true);
  });

  it('reads the value live from the store, every call', async () => {
    const urls: string[] = [];
    const f = fakeFetch('true', 200, urls);
    expect(await readStoreSetting(WORK_FIGURES_SETTING, BOOT, f)).toBe('true');
    expect(await readStoreSetting(WORK_FIGURES_SETTING, BOOT, f)).toBe('true');
    expect(urls.filter(u => u.includes(`/secrets/raw/${WORK_FIGURES_SETTING}`))).toHaveLength(2);
  });

  it('is null, not a throw, when the bootstrap is missing or the store answers an error', async () => {
    expect(await readStoreSetting(WORK_FIGURES_SETTING, {}, fakeFetch('true'))).toBeNull();
    expect(await readStoreSetting(WORK_FIGURES_SETTING, BOOT, fakeFetch('true', 500))).toBeNull();
  });
});
