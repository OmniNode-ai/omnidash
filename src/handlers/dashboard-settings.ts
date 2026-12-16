/**
 * OMN-26044: dashboard display settings read from the settings store. The store reader is injected, so the value is
 * read on every call and a change in the store takes effect without a release.
 */
export const WORK_FIGURES_SETTING = 'OMNIDASH_SHOW_WORK_FIGURES';

export interface DashboardSettings {
  show_work_figures: boolean;
}

export type StoreSettingReader = (name: string) => Promise<string | null>;

const ON = new Set(['true', 'on', '1']);
const OFF = new Set(['false', 'off', '0']);

/**
 * The Running and Done figures show by one setting. Unset, unreadable or malformed reads the default: off on the hosted
 * dashboard (a customer account), on on the local dashboard. Never throws.
 */
export async function readDashboardSettings(reader: StoreSettingReader, hosted: boolean): Promise<DashboardSettings> {
  const fallback = !hosted;
  try {
    const value = (await reader(WORK_FIGURES_SETTING))?.trim().toLowerCase();
    if (value !== undefined && ON.has(value)) return { show_work_figures: true };
    if (value !== undefined && OFF.has(value)) return { show_work_figures: false };
  } catch {
    // unreadable: the default below
  }
  return { show_work_figures: fallback };
}
