/**
 * OMN-28740: refreshes src/pages/local/failure-codes.recorded.json, the saved copy of the two backend lists of failure
 * codes that provider-reason.omn28740.test.tsx reads. This repository cannot see the backend code in its CI, so the copy
 * names the commit each list came from. It writes that one file and nothing else.
 *
 * Run: npx tsx scripts/refresh-failure-codes.ts <omnimarket folder> <omnibase_core folder> [git ref, HEAD by default]
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'pages', 'local', 'failure-codes.recorded.json');
const LISTS = [
  { repo: 'omnimarket', path: 'src/omnimarket/enums/enum_delegation_failure_class.py', enum: 'EnumDelegationFailureClass' },
  { repo: 'omnibase_core', path: 'src/omnibase_core/enums/enum_delegation_terminal_failure_cause.py', enum: 'EnumDelegationTerminalFailureCause' },
];

/** The values of one Python string enum. A member it cannot read stops the refresh: a dropped one would go unnoticed. */
export function enumMembers(source: string, name: string): string[] {
  const body = source.split(new RegExp(`^class ${name}\\(.*\\):$`, 'm'))[1]?.split(/^\S/m)[0];
  if (body === undefined) throw new Error(`${name} not found`);
  const members = [...body.matchAll(/^ {4}[A-Z][A-Z0-9_]*(?:\s*:[^=\n]*)?\s*=(.*)$/gm)].map(([line, assigned]) => {
    const value = /^ "([a-z0-9_]+)"(?:\s+#.*)?$/.exec(assigned!)?.[1];
    if (value === undefined) throw new Error(`${name}: cannot read "${line.trim()}"`);
    return value;
  });
  if (members.length === 0) throw new Error(`${name} has no members`);
  return members;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [market, core, ref = 'HEAD'] = process.argv.slice(2);
  if (!market || !core) throw new Error('Give the omnimarket folder and the omnibase_core folder.');
  const git = (folder: string, ...args: string[]) => execFileSync('git', ['-C', folder, ...args], { encoding: 'utf8' });
  const sources = LISTS.map((list, index) => {
    const folder = [market, core][index]!;
    const commit = git(folder, 'rev-parse', '--verify', `${ref}^{commit}`).trim();
    return { ...list, commit, members: enumMembers(git(folder, 'show', `${commit}:${list.path}`), list.enum) };
  });
  writeFileSync(OUT, `${JSON.stringify({ refreshed_by: 'scripts/refresh-failure-codes.ts', sources }, null, 2)}\n`);
}
