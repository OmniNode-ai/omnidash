// SPDX-FileCopyrightText: 2026 OmniNode.ai Inc.
// SPDX-License-Identifier: MIT
// OMN-28179 AC3 control: fails on purpose; reverted before merge.
import { describe, expect, it } from 'vitest';

describe('OMN-28179 AC3 control', () => {
  it('fails on purpose so CI Summary turns red', () => {
    expect(1 + 1).toBe(3);
  });
});
