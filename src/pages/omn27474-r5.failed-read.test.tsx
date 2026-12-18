// @vitest-environment jsdom
// OMN-27474 spec r5 AC13: a failed read tells a customer one plain sentence. The topic name, HTTP status and exception
// text are developer detail, shown only with "Show developer tools" on.
// Failure modes written before the fix (each fails on aa1ff2d5):
//   F9  a failed read shows "onex.snapshot.projection.done-items.v1: HTTP 500" (dev.dash Overview, 2026-12-18) or a
//       raw exception message to a customer;
//   F10 a failed read with no reason, a network error, an unknown_topic body or a degraded body leaves a blank, a raw
//       string or a crash. Guard: a tenant-not-configured refusal keeps its own typed state.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { customerReason } from '@/pages/local/customer-reason';
import { ServedCountCard } from '@/pages/local/served-count-card';
import { failedReadReason, readFailureReason } from '@/pages/DelegationEvidencePage';
import { EvEmpty } from '@/components/dashboard/event-dash/primitives';
import { useFrameStore } from '@/store/store';

const NOT_PROVIDED = 'This runtime does not provide this data yet';
const NO_ANSWER = 'The runtime could not answer';
const NOT_READ = 'The data could not be read just now';
const TECHNICAL = /onex\.snapshot|HTTP|Failed to fetch|NetworkError|malformed|unknown_topic|degraded|TypeError/;

beforeEach(() => useFrameStore.setState({ showDeveloperTools: false }));
afterEach(() => { cleanup(); useFrameStore.setState({ showDeveloperTools: false }); });

describe('customerReason: every failure as one plain sentence', () => {
  it.each([
    ['HTTP 500', NO_ANSWER],
    ['onex.snapshot.projection.done-items.v1: HTTP 500', NO_ANSWER],
    ['HTTP 502 Bad Gateway', NO_ANSWER],
    ['HTTP 503', NOT_PROVIDED],
    ['HTTP 404 Not Found', NOT_PROVIDED],
    ['topic not served (unknown_topic)', NOT_PROVIDED],
    ['{"error":"unknown_topic"}', NOT_PROVIDED],
    ['HTTP 401', NOT_READ],
    ['Failed to fetch', NOT_READ],
    ['NetworkError when attempting to fetch resource.', NOT_READ],
    ['malformed projection response: rows is null', NOT_READ],
    ['the runtime reported this read as degraded', NOT_READ],
    ['projection lag 312s exceeds 60s', NOT_READ],
    ['', NOT_READ],
    [null, NOT_READ],
    [undefined, NOT_READ],
    [NO_ANSWER, NO_ANSWER],
    [NOT_PROVIDED, NOT_PROVIDED],
  ])('%j reads "%s"', (raw, plain) => {
    expect(customerReason(raw)).toBe(plain);
    expect(customerReason(raw)).not.toMatch(TECHNICAL);
  });
});

describe('F9: the Overview chips', () => {
  const failed = () => render(<ServedCountCard label="Done" rows={[]} count={null}
    failure={{ reason: 'onex.snapshot.projection.done-items.v1: HTTP 500' }} />);
  it('a customer reads one plain sentence, never the topic or status', () => {
    const { container } = failed();
    expect(container.textContent).toContain('This figure could not be read just now.');
    expect(container.innerHTML).not.toMatch(TECHNICAL);
  });
  it('with developer tools on, the technical reason is there too', () => {
    useFrameStore.setState({ showDeveloperTools: true });
    const { container } = failed();
    expect(container.textContent).toContain('This figure could not be read just now.');
    expect(container.textContent).toContain('onex.snapshot.projection.done-items.v1: HTTP 500');
  });
});

describe('F9, F10: Delegation Evidence reasons', () => {
  it.each([
    [{ failureReason: 'Failed to fetch' }, NOT_READ],
    [{ failureReason: 'the runtime reported this read as degraded' }, NOT_READ],
    [{ failureReason: 'malformed projection response: row 3 is null' }, NOT_READ],
    [{ failureReason: 'topic not served (unknown_topic)' }, NOT_PROVIDED],
    [{ failureReason: 'HTTP 500' }, NO_ANSWER],
  ])('a read that resolved with %j reads "%s"', (data, plain) => {
    expect(failedReadReason(data, null)).toBe(plain);
  });
  it('a rejected read, with or without a message, reads plainly', () => {
    expect(failedReadReason(undefined, new TypeError('NetworkError when attempting to fetch resource.'))).toBe(NOT_READ);
    expect(readFailureReason(new Error(''))).toBe(NOT_READ);
    expect(readFailureReason('not an error')).toBe(NOT_READ);
  });
  it('a served read has no reason', () => {
    expect(failedReadReason({ failureReason: null }, null)).toBeNull();
    expect(failedReadReason(undefined, null)).toBeNull();
  });
  it('guard: a tenant-not-configured refusal keeps its code, so EvEmpty shows its typed state', () => {
    const raw = 'tenant_context_unresolved: no tenant';
    expect(failedReadReason({ failureReason: raw }, null)).toBe(raw);
  });
  it('with developer tools on, the technical reason follows the plain one', () => {
    useFrameStore.setState({ showDeveloperTools: true });
    expect(failedReadReason({ failureReason: 'Failed to fetch' }, null)).toBe(`${NOT_READ} (Failed to fetch)`);
  });
  it('EvEmpty shows the plain reason without the status', () => {
    const { container } = render(<EvEmpty title="Usage data is unavailable." reason={failedReadReason({ failureReason: 'HTTP 500' }, null)} />);
    expect(screen.getByText(NO_ANSWER)).toBeTruthy();
    expect(container.textContent).not.toMatch(TECHNICAL);
  });
});
