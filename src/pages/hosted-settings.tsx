/**
 * OMN-27474 r7 AC34/AC35 (AC6 amended): the hosted dashboard's Access and System status sections.
 *
 * The local sections describe this machine (its identity, its dashboard access, its services), so the hosted dashboard
 * showed neither and its Settings had two sections where the local one has four (read 2026-12-23 13:00Z). These are the
 * cloud's. Access names who is signed in, the company, how the dashboard is protected and when the session ends, from
 * GET /api/hosted/access. System status says whether the two cloud services this dashboard reads answer, from GET
 * /api/hosted/system-status, and when the newest run was recorded, from the runs this account can read. Every value is
 * served; none carries a token, an address or a service's own error text.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { readableTime } from '@/theme/format';
import { EmptyState, Fact, FactList } from '@/theme/design-system/components';
import { authedFetch } from '@/data-source/authed-fetch';
import { DELEGATION_DECISIONS_TOPIC } from '@/layout/local-page-loader';
import { toInsightRuns } from '@/pages/local/insights';
import { readHostedAccess, readHostedSystemStatus, type HostedSettingsRead } from '@/services/onboarding-api';

/** The newest runs first, as the Runs page reads them; the newest of those is the newest run. */
const NEWEST_RUNS_URL = `/projection/${encodeURIComponent(DELEGATION_DECISIONS_TOPIC)}?order=desc&limit=50`;

type Served<T> = { state: 'loading' } | { state: 'served'; value: T } | { state: 'signed_out' } | { state: 'failed' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null);

/** One read per mount: a 401 is signed out; a failed read or an answer of the wrong shape is failed. */
function useServed<T>(reader: () => Promise<HostedSettingsRead>, parse: (body: unknown) => T | null): Served<T> {
  const [served, setServed] = useState<Served<T>>({ state: 'loading' });
  useEffect(() => {
    let live = true;
    void reader().then((answer) => {
      if (!live) return;
      if (answer.status !== 'served') { setServed({ state: answer.status }); return; }
      const value = parse(answer.body);
      setServed(value === null ? { state: 'failed' } : { state: 'served', value });
    });
    return () => { live = false; };
  }, [reader, parse]);
  return served;
}

/** A served time as the dashboard writes times ("Dec 23, 14:00:00 UTC"), the served value whole in the title. */
function When({ value }: { value: string | null }) {
  const readable = value === null ? null : readableTime(value);
  if (value === null || readable === null) return <>Not recorded</>;
  return <time className="local-cell-time" dateTime={value} title={value}>{readable}</time>;
}

interface AccessFacts {
  signed_in_as: string | null;
  company: string | null;
  protection: string | null;
  session_ends_at: string | null;
}

function parseAccess(body: unknown): AccessFacts | null {
  if (!isRecord(body)) return null;
  return {
    signed_in_as: text(body.signed_in_as), company: text(body.company),
    protection: text(body.protection), session_ends_at: text(body.session_ends_at),
  };
}

function Notice({ children }: { children: ReactNode }) {
  return <EmptyState status={false}>{children}</EmptyState>;
}

export function HostedAccess() {
  const access = useServed(readHostedAccess, parseAccess);
  if (access.state === 'loading') return <Notice>Reading your account…</Notice>;
  if (access.state === 'signed_out') return <Notice>Sign in again to see your account.</Notice>;
  if (access.state === 'failed') return <Notice>Your account details could not be read.</Notice>;
  const facts = access.value;
  return <section className="hosted-settings-facts" aria-label="Your account">
    <FactList look="provider">
      <Fact term="Signed in as">{facts.signed_in_as ?? 'Not recorded'}</Fact>
      <Fact term="Company">{facts.company ?? 'Not recorded'}</Fact>
      <Fact term="Protected by">{facts.protection ?? 'Not recorded'}</Fact>
      <Fact term="Session ends"><When value={facts.session_ends_at} /></Fact>
    </FactList>
  </section>;
}

interface ServiceRow {
  name: string;
  running: boolean;
  checked_at: string | null;
}

function parseStatus(body: unknown): ServiceRow[] | null {
  if (!isRecord(body) || !Array.isArray(body.services)) return null;
  return body.services.flatMap((service) => {
    if (!isRecord(service) || text(service.name) === null) return [];
    return [{ name: String(service.name), running: service.state === 'running', checked_at: text(service.checked_at) }];
  });
}

type NewestRun = { state: 'loading' } | { state: 'served'; at: number | null } | { state: 'failed' };

/** The newest run this account recorded, read through the same tenant-scoped projection route the Runs page reads. */
function useNewestRun(): NewestRun {
  const [newest, setNewest] = useState<NewestRun>({ state: 'loading' });
  useEffect(() => {
    let live = true;
    const read = async (): Promise<NewestRun> => {
      try {
        const res = await authedFetch(NEWEST_RUNS_URL);
        if (!res.ok) return { state: 'failed' };
        const body: unknown = await res.json();
        const rows = Array.isArray(body) ? body : isRecord(body) && Array.isArray(body.rows) ? body.rows : null;
        if (rows === null) return { state: 'failed' };
        let at: number | null = null;
        for (const run of toInsightRuns(rows)) if (Number.isFinite(run.at) && (at === null || run.at > at)) at = run.at;
        return { state: 'served', at };
      } catch {
        return { state: 'failed' };
      }
    };
    void read().then((next) => { if (live) setNewest(next); });
    return () => { live = false; };
  }, []);
  return newest;
}

function NewestRunValue({ newest }: { newest: NewestRun }) {
  if (newest.state === 'loading') return <>Reading…</>;
  if (newest.state === 'failed') return <>Not read</>;
  if (newest.at === null) return <>No run recorded yet</>;
  return <When value={new Date(newest.at).toISOString()} />;
}

export function HostedSystemStatus() {
  const status = useServed(readHostedSystemStatus, parseStatus);
  const newest = useNewestRun();
  if (status.state === 'loading') return <Notice>Checking the cloud services…</Notice>;
  if (status.state === 'signed_out') return <Notice>Sign in again to see the cloud services.</Notice>;
  if (status.state === 'failed') return <Notice>The cloud services could not be checked.</Notice>;
  return <section className="hosted-settings-facts" aria-label="Cloud services">
    <FactList look="provider">
      {status.value.map((service) => <Fact key={service.name} term={service.name}>
        <span className="local-provider-status" data-tone={service.running ? 'pass' : 'fail'}>
          <span className="local-provider-dot" aria-hidden="true" />{service.running ? 'Running' : 'Not answering'}
        </span>
        {service.checked_at !== null && <span className="hosted-settings-checked">Checked <When value={service.checked_at} /></span>}
      </Fact>)}
      <Fact term="Newest run"><NewestRunValue newest={newest} /></Fact>
    </FactList>
  </section>;
}
