// OMN-26056: the dashboard's refresh interval and decisions record window are declared config. contract.yaml owns the
// defaults (120 s and a window of 100 runs), and a deployment overlay (contract.local.yaml) may name larger or
// smaller ones. Failure modes, each with a test below:
//   P1  the base contract's defaults drifting from 120 s and a window of 100 runs, the safe values for a shared dev runtime;
//   P2  an overlay's refresh section being ignored, so the lab cannot slow the page down through config;
//   P3  an overlay that names a refresh section clobbering the data-source values it does not name;
//   P4  an interval under the 30 s floor, or a window that is not a whole number in 0..500, being accepted silently.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseContract } from '../../scripts/generate-data-source-config';
import * as generated from '../../src/config/generated/data-source-defaults';
import serverGenerated from '../../src/config/generated/server-defaults.json';

const BASE_CONTRACT = readFileSync(path.resolve(__dirname, '..', '..', 'contract.yaml'), 'utf8');

describe('OMN-26056 refresh section of the data-source contract', () => {
  it('P1: the base contract carries 120 s and a record window of 100', () => {
    const d = parseContract(BASE_CONTRACT);
    expect(d.refreshIntervalSeconds).toBe(120);
    expect(d.decisionsPageLimit).toBe(100);
  });

  it('P1b: an overlay that names no refresh section (the host build writes none) serves the base 120 and 100', () => {
    const d = parseContract('data_source:\n  url: "http://example.invalid/projection-api"\n  projection_tenant_id: "t"\n', parseContract(BASE_CONTRACT));
    expect(d.refreshIntervalSeconds).toBe(120);
    expect(d.decisionsPageLimit).toBe(100);
  });

  it('P1c: an overlay may restore the old 30 s and no window', () => {
    const d = parseContract('refresh:\n  interval_seconds: "30"\n  decisions_page_limit: "0"\n', parseContract(BASE_CONTRACT));
    expect(d.refreshIntervalSeconds).toBe(30);
    expect(d.decisionsPageLimit).toBe(0);
  });

  it('P2: an overlay names the interval and the window', () => {
    const d = parseContract('refresh:\n  interval_seconds: "120"\n  decisions_page_limit: "50"\n', parseContract(BASE_CONTRACT));
    expect(d.refreshIntervalSeconds).toBe(120);
    expect(d.decisionsPageLimit).toBe(50);
  });

  it('P3: an overlay with only a refresh section leaves the data-source values alone, and the reverse', () => {
    const base = parseContract(BASE_CONTRACT);
    const refreshOnly = parseContract('refresh:\n  interval_seconds: "60"\n', base);
    expect(refreshOnly.mode).toBe(base.mode);
    expect(refreshOnly.projectionTenantId).toBe(base.projectionTenantId);
    const urlOnly = parseContract('data_source:\n  url: "http://example.invalid/projection-api"\n', refreshOnly);
    expect(urlOnly.refreshIntervalSeconds).toBe(60);
    expect(urlOnly.url).toBe('http://example.invalid/projection-api');
  });

  it.each([
    ['interval under the 30 s floor', 'refresh:\n  interval_seconds: "10"\n'],
    ['interval that is not a number', 'refresh:\n  interval_seconds: "soon"\n'],
    ['window below zero', 'refresh:\n  decisions_page_limit: "-1"\n'],
    ['window above the 500-run server page', 'refresh:\n  decisions_page_limit: "501"\n'],
    ['window that is not a whole number', 'refresh:\n  decisions_page_limit: "2.5"\n'],
  ])('P4: %s is refused', (_name, overlay) => {
    expect(() => parseContract(overlay, parseContract(BASE_CONTRACT))).toThrow(/refresh\./);
  });
});

// OMN-28030: the read deadlines are declared config. contract.yaml's timeouts section owns the defaults (they were
// literals in five source files) and a deployment overlay may name another. Each failure mode has a test:
//   T1  the base contract's deadlines drifting from the values the pages shipped with;
//   T2  an overlay's timeouts section being ignored, so a slow lab cannot widen a read through config;
//   T3  an overlay that names one deadline clobbering the others, or the data-source and refresh values;
//   T4  a deadline that is not a whole number of milliseconds in 100..3600000 being accepted silently;
//   T5  a deadline changed in the contract while the committed generated defaults keep the old value.
describe('OMN-28030 timeouts section of the data-source contract', () => {
  it('T1: the base contract carries the deadlines the pages shipped with', () => {
    const d = parseContract(BASE_CONTRACT);
    expect(d.fetchTimeoutMs).toBe(20_000);
    expect(d.localReadTimeoutMs).toBe(5_000);
    expect(d.spendReadTimeoutMs).toBe(10_000);
    expect(d.workFiguresReadTimeoutMs).toBe(2_000);
    expect(d.cloudModelsTimeoutMs).toBe(5_000);
    expect(d.generateRequestTimeoutMs).toBe(610_000);
  });

  it('T2: an overlay names one deadline and the rest stay at the base', () => {
    const base = parseContract(BASE_CONTRACT);
    const d = parseContract('timeouts:\n  spend_read_timeout_ms: "30000"\n', base);
    expect(d.spendReadTimeoutMs).toBe(30_000);
    expect(d.localReadTimeoutMs).toBe(base.localReadTimeoutMs);
    expect(d.fetchTimeoutMs).toBe(base.fetchTimeoutMs);
  });

  it('T3: an overlay with only a timeouts section leaves the refresh and data-source values alone', () => {
    const base = parseContract(BASE_CONTRACT);
    const d = parseContract('timeouts:\n  fetch_timeout_ms: "45000"\n', base);
    expect(d.fetchTimeoutMs).toBe(45_000);
    expect(d.refreshIntervalSeconds).toBe(base.refreshIntervalSeconds);
    expect(d.mode).toBe(base.mode);
  });

  it.each([
    ['deadline under 100 ms', 'timeouts:\n  fetch_timeout_ms: "99"\n'],
    ['deadline over an hour', 'timeouts:\n  local_read_timeout_ms: "3600001"\n'],
    ['deadline that is not a number', 'timeouts:\n  spend_read_timeout_ms: "slow"\n'],
    ['deadline that is not a whole number', 'timeouts:\n  generate_request_timeout_ms: "2.5"\n'],
  ])('T4: %s is refused', (_name, overlay) => {
    expect(() => parseContract(overlay, parseContract(BASE_CONTRACT))).toThrow(/timeouts\./);
  });

  it('T5: the generated defaults carry the six deadlines the contract declares', () => {
    const overlay = path.resolve(__dirname, '..', '..', 'contract.local.yaml');
    const base = parseContract(BASE_CONTRACT);
    const d = existsSync(overlay) ? parseContract(readFileSync(overlay, 'utf8'), base) : base;
    expect({
      fetch: generated.FETCH_TIMEOUT_MS_DEFAULT,
      localRead: generated.LOCAL_READ_TIMEOUT_MS_DEFAULT,
      spendRead: generated.SPEND_READ_TIMEOUT_MS_DEFAULT,
      workFiguresRead: generated.WORK_FIGURES_READ_TIMEOUT_MS_DEFAULT,
      cloudModels: serverGenerated.CLOUD_MODELS_TIMEOUT_MS_DEFAULT,
      generateRequest: generated.GENERATE_REQUEST_TIMEOUT_MS_DEFAULT,
    }).toEqual({
      fetch: d.fetchTimeoutMs,
      localRead: d.localReadTimeoutMs,
      spendRead: d.spendReadTimeoutMs,
      workFiguresRead: d.workFiguresReadTimeoutMs,
      cloudModels: d.cloudModelsTimeoutMs,
      generateRequest: d.generateRequestTimeoutMs,
    });
  });
});
