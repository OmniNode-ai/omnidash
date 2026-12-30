// @vitest-environment jsdom
// OMN-28740: the Runs page and the Overview show the provider's reason for a failed cloud task.
// The cloud writes such a failure as CLASS (HTTP 429 for model 'name'), sometimes with a sentence after a colon
// (omnimarket handlers/provider_refusal_classification.py, describe_provider_refusal).
//
// Failure modes, each with a case below:
//   F1  a class with a status and a model reads "Failure reason unavailable" (dev at 5ed14b91)
//   F2  a class with no HTTP status, or a class alone, is not recognised
//   F3  a model name with a slash or a colon cuts the text at the wrong place; one with a quote mark breaks the line
//   F4  KEY_REJECTED, the cloud's spelling of provider_auth_failed, has no words or is a second entry
//   F5  a member of either backend list has no words, or two members share the same words
//   F6  an unknown class in the same form shows its code, or its text, instead of the plain unavailable state
//   F7  a topic, a table name or a key in the detail, or in the place of the model name, reaches the page
//   F8  an empty detail reads as unavailable instead of Not recorded
//   F9  the same reason with another model or status is another cause in the filter and in "Why runs failed"
//   F10 a saved link that holds the long text (whole, or cut at a colon) opens an empty list
//   F11 a key of a supported provider has a shape the page does not know (review 1, R1), or the rule for hex keys also
//       hides a model name, a run id or a commit id
//   F12 a typed cause in capitals is listed by one key and linked by another, so its own link lists no run (review 1, R2)
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Router } from 'wouter';
import { memoryLocation } from 'wouter/memory-location';
import { RunsTable } from '../../../src/pages/LocalDashboardPage';
import { InsightsSection } from '../../../src/pages/local/insight-charts';
import { failureCauseLabel, failureDetailText } from '../../../src/pages/local/plain-text';
import { causeHref, causeLabelOf } from '../../../src/pages/local/run-filter';
import lists from '../../../src/pages/local/failure-codes.recorded.json';
import { chooseDropdown, dropdownOptions, dropdownText } from '../../test-utils/dropdown';

const NOW = Date.parse('2026-12-29T12:00:00Z');
const UNAVAILABLE = 'Failure reason unavailable';
const BILLING = 'No credit or billing problem at the provider';
const NOT_OFFERED = 'Model not offered by the provider';

// Recorded on dev.dash on 2026-12-29: runs 7c631056-6e82-46ca-9629-e4697f0ce061 and e24d16b6.
// The model name of the second one is replaced: this repository keeps no provider's model ids in new tests.
const RECORDED_BILLING = "PROVIDER_BILLING (HTTP 429 for model 'gpt-6.2-sol')";
const RECORDED_NOT_FOUND = "PROVIDER_MODEL_NOT_FOUND (HTTP 404 for model 'example-flash-2.5')";

let minute = 0;
function failed(id: string, detail: string | null, cause: string | null = null): Record<string, unknown> {
  const at = new Date(Date.parse('2026-12-29T09:00:00Z') + (minute += 1) * 60_000).toISOString();
  return { correlation_id: id, written_at: at, created_at: at, model_name: 'gpt-6.2-sol', task_type: 'document',
    quality_gate_passed: null, quality_gate_detail: detail, terminal_ok: false, terminal_failure_cause: cause,
    tokens_input: null, tokens_output: null };
}
const showRuns = (rows: Record<string, unknown>[]) => render(<RunsTable now={NOW} decisions={rows} sessions={[]} />);
const cell = () => document.querySelector<HTMLElement>('.local-runs-cause')!;
const listed = () => screen.getAllByRole('row').slice(1).map(row => row.querySelector('a[title]')?.getAttribute('title') ?? row.textContent);
const openFirstRun = () => fireEvent.click(screen.getAllByRole('row')[1]!.querySelector('td')!);
/** Everything a reader or a screen reader gets: the text, the titles and the accessible names. */
const words = () => [document.body.textContent, ...[...document.querySelectorAll('[title],[aria-label]')]
  .flatMap(node => [node.getAttribute('title'), node.getAttribute('aria-label')])].join('\n');

describe('provider_reason_billing (AC1)', () => {
  it('F1: the recorded text of run 7c631056 reads as no credit or a billing problem, in the list and in the run', () => {
    showRuns([failed('7c631056-6e82-46ca-9629-e4697f0ce061', RECORDED_BILLING)]);
    expect(cell()).toHaveTextContent(BILLING);
    expect(cell().title).toBe(`${BILLING} (model gpt-6.2-sol, HTTP 429)`);
    openFirstRun();
    expect(within(screen.getByRole('dialog')).getByText(`${BILLING} (model gpt-6.2-sol, HTTP 429)`)).toBeInTheDocument();
    expect(words()).not.toMatch(/PROVIDER_BILLING|unavailable/);
  });

  it('F2: the class with no status, with a sentence after it, or alone reads the same', () => {
    expect(failureDetailText(`${RECORDED_BILLING}: The provider refused on your account's billing.`)).toBe(`${BILLING} (model gpt-6.2-sol, HTTP 429)`);
    for (const detail of ['PROVIDER_BILLING (provider error)', 'PROVIDER_BILLING']) {
      const { unmount } = showRuns([failed('run-x', detail)]);
      expect(cell()).toHaveTextContent(BILLING);
      expect(cell().title).toBe(BILLING);
      unmount();
    }
  });
});

describe('provider_reason_model_not_found (AC2)', () => {
  it('F1: the recorded text of run e24d16b6 says the model is not offered, and names it', () => {
    showRuns([failed('e24d16b6', RECORDED_NOT_FOUND)]);
    expect(cell()).toHaveTextContent(NOT_OFFERED);
    expect(cell().title).toBe(`${NOT_OFFERED} (model example-flash-2.5, HTTP 404)`);
    expect(words()).not.toMatch(/PROVIDER_MODEL_NOT_FOUND|unavailable/);
  });

  it.each(['openai/gpt-6.2-sol', 'example-vendor/model-a:free', 'us.anthropic.claude-sonnet-5-20260929-v1:0'])('F3: names %s whole', name => {
    showRuns([failed('run-x', `PROVIDER_MODEL_NOT_FOUND (HTTP 404 for model '${name}'): Name another one.`)]);
    expect(cell()).toHaveTextContent(NOT_OFFERED);
    expect(cell().title).toBe(`${NOT_OFFERED} (model ${name}, HTTP 404)`);
  });

  it('F3: a name with a quote mark is left out, and the reason stays', () => {
    showRuns([failed('run-x', `PROVIDER_MODEL_NOT_FOUND (HTTP 404 for model "it's-a-model")`)]);
    expect(cell()).toHaveTextContent(NOT_OFFERED);
    expect(cell().title).toBe(`${NOT_OFFERED} (HTTP 404)`);
  });
});

describe('provider_reason_every_code (AC3)', () => {
  const codes = [...new Set(lists.sources.flatMap(source => source.members))];

  it('F5: the saved copy holds both lists and names the commits it came from', () => {
    expect(lists.sources.map(source => source.enum)).toEqual(['EnumDelegationFailureClass', 'EnumDelegationTerminalFailureCause']);
    for (const source of lists.sources) expect(source.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(codes).toEqual(expect.arrayContaining(['provider_billing', 'provider_model_not_found', 'settings_store_unavailable']));
  });

  it.each(codes)('F5: %s has words, typed or as the cloud writes it', code => {
    const label = failureCauseLabel(code);
    expect(label).not.toBe(UNAVAILABLE);
    expect(label).not.toMatch(/_/);
    expect(failureCauseLabel(code.toUpperCase())).toBe(label);
    expect(failureDetailText(`${code.toUpperCase()} (HTTP 400)`)).toBe(`${label} (HTTP 400)`);
  });

  it('F5: no two codes share their words', () => {
    const labels = codes.map(failureCauseLabel);
    expect(labels.filter((label, index) => labels.indexOf(label) !== index)).toEqual([]);
  });

  it('F4: KEY_REJECTED reads as the rejected key it stands for', () => {
    expect(failureCauseLabel('KEY_REJECTED')).toBe('Key rejected by the provider');
    expect(failureCauseLabel('provider_auth_failed')).toBe('Key rejected by the provider');
  });
});

describe('provider_reason_unknown_stays_hidden (AC4)', () => {
  const TOPIC = 'onex.evt.omnimarket.delegation-failed.v1';
  const TABLE = 'delegation_events';
  const KEY = 'sk-planted-not-a-real-key-0000';

  it('F6, F7: an unknown class with a topic, a table and a key shows none of them', () => {
    showRuns([failed('run-x', `FUTURE_REFUSAL (HTTP 418 for model '${KEY}'): ${TOPIC} wrote ${TABLE} with ${KEY}`)]);
    expect(cell()).toHaveTextContent(UNAVAILABLE);
    openFirstRun();
    for (const hidden of ['FUTURE_REFUSAL', TOPIC, TABLE, KEY]) expect(words()).not.toContain(hidden);
    expect(document.body.innerHTML).not.toContain(KEY);
  });

  it('F6: an unknown class of one word is not taken for readable text', () => {
    showRuns([failed('run-x', "FUTURE (HTTP 418 for model 'gpt-6.2-sol')")]);
    expect(cell()).toHaveTextContent(UNAVAILABLE);
    expect(words()).not.toContain('FUTURE');
  });

  it.each([['a topic', TOPIC], ['a table', TABLE], ['a key', KEY], ['a sentence', 'gpt 6 and more'], ['a very long name', 'm'.repeat(400)]])(
    'F7: %s in the place of the model name is left out', (_, planted) => {
      showRuns([failed('run-x', `PROVIDER_BILLING (HTTP 402 for model '${planted}')`)]);
      expect(cell()).toHaveTextContent(BILLING);
      expect(cell().title).toBe(`${BILLING} (HTTP 402)`);
      expect(document.body.innerHTML).not.toContain(planted);
    });

  it('F7: a key in a plain sentence hides the sentence, everywhere on the page', () => {
    showRuns([failed('run-x', `The key ${KEY} was refused`)]);
    expect(cell()).toHaveTextContent(UNAVAILABLE);
    expect(document.body.innerHTML).not.toContain(KEY);
  });

  // Joined here, so that no scanner takes a made-up value in this file for a real key.
  const HEX = '0123456789abcdef';
  it.each([
    ['Z.AI', [HEX + HEX, 'Planted0NotReal'].join('.')],
    ['Fireworks', ['fw', 'Planted0NotReal0Key'].join('_')],
    ['Hugging Face', ['hf', 'PlantedNotRealKeyPlanted'].join('_')],
    ['NVIDIA, with an underscore', ['nvapi', 'planted_not-real_key-0000'].join('-')],
    ['Hopscotch', ['ub', 'live', 'planted0not0real'].join('_')],
    ['Replicate', ['r8', 'plantednotrealplantednotreal'].join('_')],
    ['32 hex characters', HEX + HEX],
    ['64 hex characters', HEX.repeat(4)],
    ['AWS', ['AKIA', 'PLANTEDNOTREAL00'].join('')],
    ['a short sk- value', ['sk', 'abc'].join('-')],
    ['a masked sk- value', ['sk', 'proj', '****WxYz'].join('-')],
    ['a value masked with dots', ['fw', 'Q7a...9Zk2'].join('_')],
  ])('F11: a key of the shape %s is shown neither as a model nor in a sentence', (_, key) => {
    const { unmount } = showRuns([failed('run-x', `PROVIDER_MODEL_NOT_FOUND (HTTP 404 for model '${key}')`)]);
    expect(cell().title).toBe(`${NOT_OFFERED} (HTTP 404)`);
    expect(document.body.innerHTML).not.toContain(key);
    unmount();
    showRuns([failed('run-y', `The provider refused ${key} today`)]);
    expect(cell()).toHaveTextContent(UNAVAILABLE);
    expect(document.body.innerHTML).not.toContain(key);
  });

  it('F11: 40 hex characters in the place of the model name are left out: no model is named so', () => {
    expect(failureDetailText(`PROVIDER_BILLING (HTTP 402 for model '${HEX}${HEX}01234567')`)).toBe(`${BILLING} (HTTP 402)`);
  });

  it.each([
    ['a model name', 'The model Example3-235B-A22B-Instruct-2507-FP8-Throughput gave no answer'],
    ['a run id', 'Run 7c631056-6e82-46ca-9629-e4697f0ce061 was cut off'],
    ['a commit id', 'The build 5ed14b91939878c65f1493b30ff26b0208feaec2 gave no answer'],
  ])('F11: %s in a sentence stays readable (control)', (_, sentence) => {
    showRuns([failed('run-x', sentence)]);
    expect(cell().title).toBe(sentence);
  });

  it('F8: an empty detail reads Not recorded, and a readable one keeps its words (control)', () => {
    const { unmount } = showRuns([failed('run-x', '')]);
    expect(cell()).toHaveTextContent('Not recorded');
    unmount();
    showRuns([failed('run-y', 'HTTP 503: upstream unavailable')]);
    expect(cell().title).toBe('HTTP 503: upstream unavailable');
  });
});

describe('provider_reason_filter_groups (AC5)', () => {
  const ROWS = [
    failed('bill-1', RECORDED_BILLING),
    failed('bill-2', "PROVIDER_BILLING (HTTP 402 for model 'openai/gpt-6.2-sol'): Add credits."),
    failed('bill-3', 'PROVIDER_BILLING (provider error)'),
    failed('model-1', RECORDED_NOT_FOUND),
    failed('model-2', "PROVIDER_MODEL_NOT_FOUND (HTTP 404 for model 'example-vendor/model-a:free')"),
    failed('key-1', "KEY_REJECTED (HTTP 401 for model 'gpt-6.2-sol')"),
    failed('key-2', 'PROVIDER_AUTH_FAILED (HTTP 403)'),
    failed('time-1', 'TIMEOUT (provider error)'),
    failed('time-2', 'The run was cancelled', 'timeout'),
  ];

  it('F9: the cause filter has one entry for each reason, and it lists every run of that reason', () => {
    showRuns(ROWS);
    expect(dropdownOptions('Cause')).toEqual(['all', 'provider_auth_failed', 'provider_billing', 'provider_model_not_found', 'timeout']);
    for (const [cause, ids] of [
      ['provider_billing', ['bill-1', 'bill-2', 'bill-3']],
      ['provider_model_not_found', ['model-1', 'model-2']],
      ['provider_auth_failed', ['key-1', 'key-2']],
      ['timeout', ['time-1', 'time-2']],
    ] as const) {
      chooseDropdown('Cause', cause);
      expect(listed().sort()).toEqual(ids);
    }
  });

  it('F9: "Why runs failed" has the same entries, and its link opens all runs of the reason', () => {
    const { unmount } = render(<InsightsSection decisions={ROWS} now={NOW} />);
    const list = screen.getByRole('list', { name: 'Failure causes' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(4);
    const entry = within(list).getByText(BILLING).closest('li')!;
    expect(entry.querySelector('.ins-list-value')).toHaveTextContent('3');
    const href = within(entry).getByRole('link').getAttribute('href')!;
    unmount();
    const { hook, searchHook } = memoryLocation({ path: href });
    render(<Router hook={hook} searchHook={searchHook}><RunsTable now={NOW} decisions={ROWS} sessions={[]} syncUrl /></Router>);
    expect(listed().sort()).toEqual(['bill-1', 'bill-2', 'bill-3']);
  });

  it.each(['PROVIDER_BILLING', 'KEY_REJECTED', 'provider_error'])('F12: the link of the typed cause %s lists its run', cause => {
    const run = failed('typed-1', null, cause);
    const { hook, searchHook } = memoryLocation({ path: causeHref(causeLabelOf(run)) });
    render(<Router hook={hook} searchHook={searchHook}><RunsTable now={NOW} decisions={[run, ...ROWS.slice(3, 5)]} sessions={[]} syncUrl /></Router>);
    expect(listed()).toEqual(['typed-1']);
  });

  it.each([
    ['the whole text', RECORDED_NOT_FOUND],
    ['the text cut at the colon of the model name', "PROVIDER_MODEL_NOT_FOUND (HTTP 404 for model 'example-vendor/model-a"],
  ])('F10: an old link with %s opens the same list', (_, cause) => {
    const { hook, searchHook } = memoryLocation({ path: `/runs?${new URLSearchParams({ status: 'failed', cause })}` });
    render(<Router hook={hook} searchHook={searchHook}><RunsTable now={NOW} decisions={ROWS} sessions={[]} syncUrl /></Router>);
    expect(listed().sort()).toEqual(['model-1', 'model-2']);
    expect(dropdownText('Cause')).toBe(NOT_OFFERED);
  });
});
