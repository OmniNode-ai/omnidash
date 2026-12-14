/**
 * OMN-26044: route-seam for the Running and Done figures' one store setting. The server reads the setting live from
 * the settings store and applies the default (off for a hosted customer account, on for the local dashboard).
 * Resolves null when the server cannot answer, so the caller applies its own default; it never throws.
 */
export const WORK_FIGURES_ENDPOINT = '/api/settings/work-figures';

export async function readWorkFiguresVisible(baseUrl = '', fetchImpl: typeof fetch = fetch): Promise<boolean | null> {
  try {
    const res = await fetchImpl(`${baseUrl}${WORK_FIGURES_ENDPOINT}`);
    if (!res.ok) return null;
    const body: unknown = await res.json();
    const visible = typeof body === 'object' && body !== null ? (body as { visible?: unknown }).visible : undefined;
    return typeof visible === 'boolean' ? visible : null;
  } catch {
    return null;
  }
}
