// @vitest-environment node
// OMN-25103: the OmniDash image that carries the Running figure (AC2) to cloud dev is built by omninode_infra's
// build-and-push-omnidash-staging workflow, whose Trivy scan fails on any fixed HIGH or CRITICAL finding. Run
// 49020203728 (2026-12-12) stopped there: ws 8.21.3 has CVE-2026-140009 (HIGH), fixed in 8.23.0, so no image was
// pushed. This keeps every ws the app installs at 8.23.0 or later.
// Failure modes:
//   W1  the lockfile resolves the top-level ws below 8.23.0 (the scan's finding on dev bce5e93a);
//   W2  a copy of ws nested under another package resolves below 8.23.0 (the scan reads every copy);
//   W3  package.json's ws range admits a version below 8.23.0, so an install that refreshes the lock can fall back;
//   W4  the check is blind: the lockfile has no ws entry at all (a renamed layout would pass W1 and W2 vacuously).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '../..');
const FIRST_PATCHED: [number, number, number] = [8, 23, 0];

const parse = (version: string): [number, number, number] => {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!match) throw new Error(`not a version: ${version}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
};

const atLeast = (version: string, floor: [number, number, number]): boolean => {
  const parts = parse(version);
  for (let i = 0; i < 3; i += 1) {
    if (parts[i] !== floor[i]) return parts[i] > floor[i];
  }
  return true;
};

const lockedWs = (): Array<[string, string]> => {
  const lock = JSON.parse(readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8')) as {
    packages: Record<string, { version?: string }>;
  };
  return Object.entries(lock.packages)
    .filter(([key]) => key === 'node_modules/ws' || key.endsWith('/node_modules/ws'))
    .map(([key, entry]) => [key, entry.version ?? '']);
};

describe('ws_patched_for_image_scan', () => {
  it('finds ws in the lockfile (W4)', () => {
    expect(lockedWs().map(([key]) => key)).toContain('node_modules/ws');
  });

  it('resolves every ws copy at 8.23.0 or later (W1, W2)', () => {
    const unpatched = lockedWs().filter(([, version]) => !atLeast(version, FIRST_PATCHED));
    expect(unpatched).toEqual([]);
  });

  it('declares a ws range whose floor is 8.23.0 or later (W3)', () => {
    const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
    };
    const range = pkg.dependencies?.ws ?? '';
    expect(range).toMatch(/^[\^~]?\d+\.\d+\.\d+$/);
    expect(atLeast(range.replace(/^[\^~]/, ''), FIRST_PATCHED)).toBe(true);
  });
});
