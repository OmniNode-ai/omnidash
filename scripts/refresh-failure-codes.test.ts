// OMN-28740 AC3: a member that the refresh drops would leave the page without words for it while the test stays green.
import { describe, expect, it } from 'vitest';
import { enumMembers } from './refresh-failure-codes';

describe('provider_reason: refresh of the saved failure code lists', () => {
  it('reads every member between comments and docstrings, and none of another class', () => {
    const source = [
      'class EnumEarlier(StrEnum):', '    EARLIER = "earlier"', '', '',
      '@unique', 'class EnumWanted(str, Enum):', '    """One line.', '', '    OMN-1 widened this list.', '    """', '',
      '    ONE = "one"', '    """About one."""', '', '    # TWO is newer', '    TWO_B = "two_b"  # why', '', '',
      '__all__ = ["EnumWanted"]', '', 'class EnumLater(StrEnum):', '    LATER = "later"', '',
    ].join('\n');
    expect(enumMembers(source, 'EnumWanted')).toEqual(['one', 'two_b']);
  });

  it('stops at a member it cannot read, a class that is not there and an empty class', () => {
    expect(() => enumMembers('class EnumWanted(StrEnum):\n    ONE = "one"\n    TWO = auto()\n', 'EnumWanted')).toThrow('cannot read "TWO = auto()"');
    expect(() => enumMembers('class EnumWanted(StrEnum):\n    ONE = "one"\n', 'EnumMissing')).toThrow('EnumMissing not found');
    expect(() => enumMembers('class EnumWanted(StrEnum):\n    pass\n', 'EnumWanted')).toThrow('no members');
  });
});
