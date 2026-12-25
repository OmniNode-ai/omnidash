/**
 * OMN-28324: a longer wait for tests whose page draws only after a server answer.
 *
 * The testing library gives findBy and waitFor one second by default. On a heavily loaded host the hosted menu's first
 * draw has taken longer: on 2026-12-25, at a load of 100 on 16 cores, two tests failed with "Unable to find role" while
 * nothing was wrong on screen. A test file that calls waitLongerOnSlowHosts() at its top gives every findBy and waitFor
 * in that file ten seconds. Such a wait still returns the moment its row is there, so a passing run is no slower. A
 * fixed sleep before an "is absent" check is not changed by it.
 */
import { configure } from '@testing-library/react';

export const SLOW_HOST_WAIT_MS = 10_000;

export function waitLongerOnSlowHosts(): void {
  configure({ asyncUtilTimeout: SLOW_HOST_WAIT_MS });
}
