// SPDX-FileCopyrightText: 2026 OmniNode.ai Inc.
// SPDX-License-Identifier: MIT
/**
 * OMN-27474 spec r5 AC13: a failed read as a customer reads it. A tile, panel or chip whose read failed says one plain
 * sentence; the topic name, HTTP status and exception text are developer detail, shown beside it only with
 * "Show developer tools" on (withDeveloperDetail). The two sentences OMN-21166 AC53 already used are kept.
 */

/** The runtime answered that it does not serve this data (HTTP 404 or 503, or an unknown topic). */
export const NOT_PROVIDED = 'This runtime does not provide this data yet';
/** The runtime failed while answering (any other HTTP 5xx). */
export const NO_ANSWER = 'The runtime could not answer';
/** Anything else: a network error, a malformed or degraded answer, a refusal, or no reason at all. */
export const NOT_READ = 'The data could not be read just now';

const PLAIN: ReadonlySet<string> = new Set([NOT_PROVIDED, NO_ANSWER, NOT_READ]);

export function customerReason(raw: string | null | undefined): string {
  const text = (raw ?? '').trim();
  if (PLAIN.has(text)) return text;
  if (/\bHTTP (404|503)\b/.test(text) || /^topic not served\b/i.test(text) || /\bunknown_topic\b/.test(text)) return NOT_PROVIDED;
  if (/\bHTTP 5\d\d\b/.test(text)) return NO_ANSWER;
  return NOT_READ;
}

/** The plain sentence, and with developer tools on the technical reason after it in brackets when it says more. */
export function withDeveloperDetail(plain: string, raw: string | null | undefined, developer: boolean): string {
  const detail = (raw ?? '').trim();
  return developer && detail !== '' && detail !== plain ? `${plain} (${detail})` : plain;
}
