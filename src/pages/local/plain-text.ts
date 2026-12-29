import { TIER_LABELS } from '@/contracts/local-display-names';
import { isUnavailableField } from '@/components/dashboard/field-identity';
/**
 * OMN-21166 AC39: the words a user reads when data is missing or a read failed. No exposure, topic, field or typed
 * code reaches the page; those stay in code, contracts and tests. One helper, used by every page and card that shows
 * a read's failure (the Overview, Runs, Usage and Workflow panels, and the Workflow run's answer).
 */

/** The one plain waiting line for a figure whose source is not served yet. */
export const NOT_AVAILABLE_YET = 'Not measured';

// EnumDelegationTerminalFailureCause names what decided a run, EnumDelegationFailureClass why a provider call failed
// (OMN-28740: a cloud run carries the second in its detail). These are presentation labels only: the original enums still
// own filtering and URLs. failure-codes.recorded.json holds a copy of both lists; a code there without words fails a test.
const FAILURE_CAUSE_LABELS: Readonly<Record<string, string>> = {
  provider_quota_exhausted: 'Provider quota exhausted', auth_failed: 'Authentication failed',
  provider_error: 'Provider error', quality_gate_refused: 'Quality gate refused', timeout: 'Timed out',
  no_terminal: 'Run completion not recorded', runtime_shutdown: 'Runtime stopped',
  refused_before_dispatch: 'Refused before dispatch', returned_to_caller: 'Returned to caller',
  settings_store_unavailable: 'Settings store did not answer',
  provider_billing: 'No credit or billing problem at the provider', provider_model_not_found: 'Model not offered by the provider',
  provider_auth_failed: 'Key rejected by the provider', provider_account_refused: 'Account refused by the provider',
  provider_credential_missing: 'Provider key missing', credentials_exhausted: 'No stored key worked',
  rate_limited: 'Rate limited by the provider', model_unavailable: 'Model not available',
  model_attribution_mismatch: 'Endpoint serves a different model', context_too_large: 'Prompt too long for the model',
  invalid_json: 'Answer was not valid JSON', unexpected_tool_format: 'Unexpected tool call from the model',
  quality_gate_failed: 'Quality gate failed', rubric_failed: 'Rubric check failed', pricing_unknown: 'Model price unknown',
  runtime_restart_during_delegation: 'Runtime restarted during the run', unknown: 'Unknown failure',
};

const LEGACY_FAILURE_LABELS: Readonly<Record<string, string>> = {
  REFUSAL: 'Response refused', MALFORMED: 'Malformed output', WEAK_OUTPUT: 'Weak output',
  TASK_MISMATCH: 'Task mismatch', SCHEMA_VIOLATION: 'Schema violation',
};

const REASON_UNAVAILABLE = 'Failure reason unavailable';
const DETAILS_UNAVAILABLE = 'Failure details unavailable';

// OMN-28740: how the cloud writes a provider's refusal: PROVIDER_BILLING (HTTP 429 for model 'gpt-6.2-sol'), sometimes with
// a sentence after it (omnimarket's describe_provider_refusal). The page writes its own line from the class, status and model.
const REFUSAL = /^([A-Z][A-Z0-9_]*) \((?:HTTP (\d{3})|provider error|no status)\b/;
const REFUSED_MODEL = /^ for model (['"])(.*?)\1\)/;
/** The form of a model name; a long run of hex characters alone is an id or a key, never a model. */
const MODEL_NAME = /^(?![0-9a-fA-F]{32,}$)[A-Za-z0-9][\w.:/@+-]{0,99}$/;
/** A topic, a table or field name, or a typed code. */
const INTERNAL_NAME = /\b[A-Z]{2,}(?:_[A-Z0-9]+)*:|^[A-Z][A-Z0-9_]*$|[a-z0-9-]+(?:\.[a-z0-9-]+)*\.v\d+|\b[a-z]+(?:_[a-z0-9]+)+\b|\b[A-Z]{2,}(?:_[A-Z0-9]+)+\b/;
/** The shapes of a provider key, with those of omnimarket's key_shapes.py for the model providers. */
const KEY_TEXT = new RegExp([
  /\b(?:sk|pk|rk|gsk|xai|pplx|csk|ghp|gho|cred)[-_][\w-]{6,}/, /\bsk-[\w-]{3,}/, /\bAIza[\w-]{10,}/, /\bAQ\.[\w-]{10,}/,
  /\bfw_[A-Za-z0-9]{12,}/, /\bhf_[A-Za-z0-9]{16,}/, /\br8_[A-Za-z0-9]{20,}/, /\bnvapi-[\w-]{16,}/, /\bub_live_[\w-]{8,}/, /\bA[KS]IA[A-Z0-9]{12,}/,
  // A key that the provider masked: a known prefix, then stars or dots.
  /\b(?:sk-|fw_|hf_|AQ\.|AIza|nvapi-|ub_live_)[\w-]*(?:\*|\.{2}|…)/,
  // 32 or more hex characters (Z.AI's key starts with 32). Exactly 40 is a commit id and stays readable.
  /\b(?![0-9a-fA-F]{40}\b)[0-9a-fA-F]{32,}\b/,
  // A long run of small letters, capitals and digits.
  /\b(?=[A-Za-z]*\d)(?=[A-Z0-9]*[a-z])(?=[a-z0-9]*[A-Z])[A-Za-z0-9]{24,}\b/,
].map(shape => shape.source).join('|'));

/**
 * OMN-28740: the one key of a failure cause, for the filter, the Overview list and the links. A refusal is its class alone,
 * so the same reason with another model or status is one cause; a class of either enum is that enum's value, whichever way
 * it is written. Text that holds a key is never a cause. Anything else is its own key, as served.
 */
export function failureCauseKey(served: string): string {
  const cause = served.trim();
  const code = REFUSAL.exec(cause)?.[1] ?? cause;
  if (code === 'KEY_REJECTED') return 'provider_auth_failed';
  if (code === code.toUpperCase() && Object.hasOwn(FAILURE_CAUSE_LABELS, code.toLowerCase())) return code.toLowerCase();
  return KEY_TEXT.test(code) ? REASON_UNAVAILABLE : code;
}

export function failureCauseLabel(cause: unknown): string {
  if (cause === null || cause === undefined) return 'Not recorded';
  if (typeof cause !== 'string') return REASON_UNAVAILABLE;
  const code = failureCauseKey(cause);
  if (code === '' || code === 'Not recorded') return 'Not recorded';
  if (code === 'none') return 'None';
  if (Object.hasOwn(FAILURE_CAUSE_LABELS, code)) return FAILURE_CAUSE_LABELS[code];
  return Object.hasOwn(LEGACY_FAILURE_LABELS, code) ? LEGACY_FAILURE_LABELS[code] : REASON_UNAVAILABLE;
}

/** Keep readable detail; an opaque internal diagnostic remains explicitly unavailable. */
export function failureDetailText(detail: string): string {
  const served = detail.trim();
  const refusal = REFUSAL.exec(served);
  const code = failureCauseKey(served);
  if (Object.hasOwn(FAILURE_CAUSE_LABELS, code)) {
    const model = refusal ? REFUSED_MODEL.exec(served.slice(refusal[0].length))?.[2] : undefined;
    const named = model !== undefined && MODEL_NAME.test(model) && !INTERNAL_NAME.test(model) && !KEY_TEXT.test(model);
    const facts = [named && `model ${model}`, refusal?.[2] && `HTTP ${refusal[2]}`].filter(Boolean).join(', ');
    return facts ? `${FAILURE_CAUSE_LABELS[code]} (${facts})` : FAILURE_CAUSE_LABELS[code];
  }
  if (refusal || KEY_TEXT.test(served)) return DETAILS_UNAVAILABLE;
  const codes = Object.keys(FAILURE_CAUSE_LABELS).filter(code => code.includes('_'));
  const text = detail
    .replace(new RegExp(`\\b(?:${codes.join('|')})\\b`, 'g'), code => FAILURE_CAUSE_LABELS[code])
    .replace(/(^|;\s*)(REFUSAL|MALFORMED|WEAK_OUTPUT|TASK_MISMATCH|SCHEMA_VIOLATION):\s*/g,
      (_, separator: string, code: string) => `${separator}${LEGACY_FAILURE_LABELS[code]}: `)
    .replace(/(^|;\s*)(?:[A-Z][A-Z0-9_]*|[a-z]+(?:_[a-z0-9]+)+):\s*/g, '$1')
    .replace(/\bcode_generation\b/g, 'code generation');
  if (!/[\p{L}\p{N}]/u.test(text)) return DETAILS_UNAVAILABLE;
  return INTERNAL_NAME.test(text) ? DETAILS_UNAVAILABLE : text;
}

/** "Not available yet: <what>" when what is missing can be named in plain words; the bare line when it cannot. */
export function notAvailableYet(waitsOn: string | undefined): string {
  return waitsOn ? `${NOT_AVAILABLE_YET}: ${waitsOn}` : NOT_AVAILABLE_YET;
}

/**
 * What each exposure holds, in plain words, so a not-served read says what is missing without naming the exposure.
 * Keyed by the exposure without its onex.snapshot.projection. prefix; an exposure not listed reads the bare line.
 */
const PLAIN_DATA_NAMES: Readonly<Record<string, string>> = {
  'delegation.decisions.v1': 'run records',
  'delegation.daily.v1': 'daily run totals',
  'delegation.savings.v1': 'run savings',
  'cost.savings-overview.v1': 'savings summary',
  'metering-summary.v1': 'usage summary',
  'delegation.model-routing.v1': 'model routing',
  'local-environment.v1': 'dashboard access details',
  'run-trace.v1': 'run steps',
  'delegation.correlation-trace.v1': 'run answers',
  'tenant-credentials.v1': 'credentials',
};

function plainDataName(topic: string | undefined): string | undefined {
  return topic === undefined ? undefined : PLAIN_DATA_NAMES[topic.replace(/^onex\.snapshot\.projection\./, '')];
}

/**
 * A read's failure as a user may read it. The loader keeps the exposure name in `failure.message` for contracts and
 * tests; this says what it means. `topic` names what is missing when it is not served; `subject` is what could not be
 * read ("The answer" on the Workflow run's answer card). Only an HTTP status is kept from a failed read's message,
 * because it is the one part a user can act on or report.
 */
export function plainFailureMessage(
  failure: { kind: string; message: string },
  { topic, subject = 'The data' }: { topic?: string; subject?: string } = {},
): string {
  switch (failure.kind) {
    case 'not-served': return `${notAvailableYet(plainDataName(topic))}.`;
    // OMN-26665 AC4: the loader's message names the deadline that source had ("no answer in 10 s"); 5 s is the default.
    case 'timeout': return `No answer within ${/no answer in (\d+) s/.exec(failure.message)?.[1] ?? '5'} seconds.`;
    case 'tenant-not-configured': return 'No tenant is configured for this dashboard.';
    default: {
      const status = /HTTP \d{3}.*$/.exec(failure.message)?.[0];
      return status ? `${subject} could not be read (${status}).` : `${subject} could not be read.`;
    }
  }
}

/**
 * OMN-21166 part 10 AC54: a routing tier as a reader names it. The served key (cheap_cloud) stays in data attributes,
 * colours, filters and URLs; only the words on the page change. A key not listed reads in sentence case, never as
 * snake_case.
 */

export function tierLabel(name: unknown): string {
  if (name === null || name === undefined) return 'Not recorded';
  const key = String(name).trim();
  if (key === '' || key === 'Not recorded') return 'Not recorded';
  if (Object.hasOwn(TIER_LABELS, key)) return TIER_LABELS[key];
  const words = key.replace(/[_-]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * OMN-27474 AC40: one model a route chose from. A tier name reads as its words (local runs); anything else is a model id
 * (cloud runs) and reads exactly as served, since rewording a provider model id names no real model.
 */
export function candidateLabel(name: unknown): string {
  const key = String(name ?? '').trim();
  return Object.hasOwn(TIER_LABELS, key) ? TIER_LABELS[key] : key;
}

/**
 * OMN-27474 AC40: the Requested model fact. A cloud request names no model (onex cloud delegate takes none), so on the
 * hosted dashboard a missing one says the route chose it: from the customer's own model list on their key's route.
 * The local dashboard, and any served value, are unchanged.
 */
export function requestedModelText(value: unknown, hosted: boolean, tier: unknown): string {
  const missing = value === null || value === undefined || String(value).trim() === '';
  if (!missing) return String(value);
  if (!hosted) return 'Not recorded';
  return String(tier ?? '').trim() === 'tenant_overlay' ? 'None chosen, routed from your model list' : 'None chosen';
}

/** OMN-21166: a task type as words ("code generation"); the served key stays the filter and URL value. */
export function taskLabel(name: unknown): string {
  // A task type the run did not serve is a missing label (review 517 round 3, finding 2), never "undefined".
  if (name === null || name === undefined || String(name).trim() === '') return 'Not recorded';
  return String(name).trim().replace(/_+/g, ' ');
}

// OMN-21166 AC52 (moved here from DelegationEvidencePage by OMN-22168, unchanged): a failure or escalation reason in plain words.
const REASON_MAX = 120;

// OMN-21166 AC52: the gate's typed codes as a reader names them. A code not listed reads as its words in sentence case.
const REASON_CODE_LABELS: Readonly<Record<string, string>> = {
  SHAPE_REFUSED: 'Response too short', MALFORMED: 'Malformed output', TASK_MISMATCH: 'Task mismatch',
  WEAK_OUTPUT: 'Weak output', UNGROUNDED: 'Ungrounded figures', REFUSAL: 'Response refused',
  SCHEMA_VIOLATION: 'Schema violation',
};
const REASON_PHRASES: ReadonlyArray<[RegExp, string]> = [
  [/\bfinish_reason=length\b/g, 'output limit reached'],
  [/\bcredential_rejected\b/g, 'key rejected'],
];

/** A stored credential's id never reaches the page, in the row or in its title (OMN-21166 AC52). */
function maskCredentialIds(text: string): string {
  return text.replace(/\bcred_[A-Za-z0-9_]+/g, 'a stored key');
}

function sentenceCase(code: string): string {
  const words = code.toLowerCase().split('_').filter(Boolean).join(' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The reason in plain words: typed codes and snake_case names become words; the served wording is kept otherwise. */
function plainReasonText(text: string): string {
  let plain = maskCredentialIds(text)
    .replace(/\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+|[A-Z]{3,}):\s*/g, (_, code: string) => `${REASON_CODE_LABELS[code] ?? sentenceCase(code)}: `);
  for (const [pattern, phrase] of REASON_PHRASES) plain = plain.replace(pattern, phrase);
  return plain.replace(/\b([a-z]+(?:_[a-z0-9]+)+)\b/g, name => name.replace(/_/g, ' '));
}

/**
 * OMN-21166: one escalation reason as the panel shows it. A served reason can be a whole provider error, URLs and
 * response body included; the row shows its first line of text in plain words (AC52), shortened to fit, and the
 * element's title keeps the whole served text with any credential id masked. A missing reason is named, never an
 * empty row.
 */
export function escalationReason(reason: unknown): { text: string; title: string | undefined } {
  const served = typeof reason === 'string' ? reason : isUnavailableField(reason) ? '' : String(reason);
  const text = plainReasonText(served.replace(/\s+/g, ' ').trim());
  if (text === '') return { text: 'Not recorded', title: undefined };
  if (text.length <= REASON_MAX) return { text, title: undefined };
  return { text: `${text.slice(0, REASON_MAX - 1).trimEnd()}…`, title: maskCredentialIds(served) };
}

/**
 * Pass-rate bands. Lakshman 2026-11-05 ("define 5 colors 0 to 20% then 21 to 40 and so on, unique, logical and different colors"): a
 * pass rate falls in one of five bands of the whole percent, each with its own colour token (--ds-pass-band-1..5, red
 * through orange, amber and lime to green, in light and dark). The band only colours the served rate; the figure and
 * its runs are always written beside it, so the colour is never the only signal.
 */
export type PassBand = 1 | 2 | 3 | 4 | 5;

/** The bands, lowest first: the whole-percent ceiling of each and the words its key shows. */
export const PASS_BANDS: ReadonlyArray<{ band: PassBand; upTo: number; label: string }> = [
  { band: 1, upTo: 20, label: '0–20%' },
  { band: 2, upTo: 40, label: '21–40%' },
  { band: 3, upTo: 60, label: '41–60%' },
  { band: 4, upTo: 80, label: '61–80%' },
  { band: 5, upTo: 100, label: '81–100%' },
];

/** The band of passed out of judged runs, by the rounded whole percent; none when no run has a verdict. */
export function passBand(passed: number, judged: number): PassBand | undefined {
  if (!(judged > 0) || !Number.isFinite(passed)) return undefined;
  const percent = Math.round((passed / judged) * 100);
  return PASS_BANDS.find(entry => percent <= entry.upTo)?.band ?? PASS_BANDS[PASS_BANDS.length - 1]!.band;
}
