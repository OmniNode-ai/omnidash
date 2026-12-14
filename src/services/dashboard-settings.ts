/**
 * OMN-26044: the dashboard display settings, read from the server, which reads them from the settings store.
 * The reader is injected into the page so a test (or another host) supplies its own.
 */
export type WorkFiguresReader = () => Promise<boolean>;

const DASHBOARD_SETTINGS_ENDPOINT = '/api/settings/dashboard';

/** Whether the Running and Done figures show. A server that cannot be read leaves the local default, on. */
export const readWorkFiguresSetting: WorkFiguresReader = async () => {
  const res = await fetch(DASHBOARD_SETTINGS_ENDPOINT);
  if (!res.ok) throw new Error(`dashboard settings read failed (HTTP ${res.status})`);
  const body: unknown = await res.json();
  const value = (body as { show_work_figures?: unknown } | null)?.show_work_figures;
  if (typeof value !== 'boolean') throw new Error('dashboard settings carry no show_work_figures');
  return value;
};
