// OMN-27629 item 1: the sidebar names the environment from the page's own host name, never a fixed "Local".
import { describe, it, expect } from 'vitest';
import { environmentLabel } from '@/components/frame/environment-label';

describe('environmentLabel', () => {
  it.each([
    ['localhost', 'Local'],
    ['127.0.0.1', 'Local'],
    ['dev.dash.omninode.ai', 'DEV'],
    ['staging.dash.omninode.ai', 'STAGING'],
    ['dash.omninode.ai', null],
  ])('%s -> %s', (host, expected) => {
    expect(environmentLabel(host)).toBe(expected);
  });

  it('is case-insensitive and ignores a port', () => {
    expect(environmentLabel('DEV.dash.omninode.ai:443')).toBe('DEV');
  });

  it('does not call an unknown host Local, and does not match look-alikes', () => {
    expect(environmentLabel('dash.example.com')).toBeNull();
    expect(environmentLabel('dev.dash.omninode.ai.attacker.com')).toBeNull();
  });
});
