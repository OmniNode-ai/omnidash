// OMN-26044: the Running and Done figures follow one store setting; the default is off hosted and on local.
import { describe, it, expect } from 'vitest';
import { readDashboardSettings, WORK_FIGURES_SETTING } from '../../src/handlers/dashboard-settings.js';

const value = (v: string | null) => async (name: string) => { expect(name).toBe(WORK_FIGURES_SETTING); return v; };
const throws = async () => { throw new Error('store unreachable'); };

describe('OMN-26044 work figures setting', () => {
  it('reads off as off and on as on, hosted or local', async () => {
    for (const hosted of [true, false]) {
      expect((await readDashboardSettings(value('false'), hosted)).show_work_figures).toBe(false);
      expect((await readDashboardSettings(value(' ON '), hosted)).show_work_figures).toBe(true);
    }
  });
  it('defaults off for a hosted customer account and on for the local dashboard when unset', async () => {
    expect((await readDashboardSettings(value(null), true)).show_work_figures).toBe(false);
    expect((await readDashboardSettings(value(null), false)).show_work_figures).toBe(true);
  });
  it('uses the same defaults when the setting is unreadable or malformed, and never throws', async () => {
    expect((await readDashboardSettings(throws, true)).show_work_figures).toBe(false);
    expect((await readDashboardSettings(throws, false)).show_work_figures).toBe(true);
    expect((await readDashboardSettings(value('maybe'), true)).show_work_figures).toBe(false);
    expect((await readDashboardSettings(value('maybe'), false)).show_work_figures).toBe(true);
  });
});
