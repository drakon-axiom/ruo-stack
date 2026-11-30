import { useEffect, useState } from 'react';
import { Button } from '@ruostack/ui';
import { api } from '../../lib/api.js';
import { StoreMapping } from '../fulfillment/StoreMapping.js';

interface Job {
  key: string;
  kind: string;
  targetId: string;
  status: string;
  attempts: number;
  lastError: string | null;
}
interface LoadError { message: string; signIn: boolean }
function describeError(error: unknown, fallback: string): LoadError {
  const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined;
  if (status === 401) return { message: 'Your admin session is no longer valid. Sign in again to load certificate synchronization.', signIn: true };
  if (status === 403) return { message: 'You do not have permission to access certificate synchronization.', signIn: false };
  return { message: fallback, signIn: false };
}

export function CoaJobs({ writable }: { writable: boolean }) {
  const [mapping, setMapping] = useState<string>();
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [error, setError] = useState<LoadError | null>(null);
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    setJobs(null);
    api<{ jobs: Job[] }>('/api/admin/coa-jobs')
      .then(r => { if (active) { setJobs(r.jobs); setError(null); } })
      .catch(e => { if (active) setError(describeError(e, 'Could not load store writeback jobs. Try Refresh jobs.')); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [version]);

  async function retry(key: string) {
    setError(null);
    try {
      await api('/api/admin/coa-jobs/retry', { method: 'POST', body: { key } });
      setVersion(v => v + 1);
    } catch (e) {
      setError(describeError(e, 'Could not retry writeback. Try again.'));
    }
  }

  const summary = loading ? 'loading…' : error ? 'unavailable' : `${jobs?.length ?? 0} pending / failed`;
  return <details className="my-4">
    <summary>Certificate store synchronization ({summary})</summary>
    {error && <p role="alert">{error.message} {error.signIn && <a href="/login" className="underline">Sign in again</a>}</p>}
    <Button disabled={loading} onClick={() => setVersion(v => v + 1)}>Refresh jobs</Button>
    {!error && jobs?.map(j => <p key={j.key}>
      {j.kind} · {j.targetId.slice(0, 8)} · {j.status} · attempts {j.attempts} {j.lastError}
      {writable && j.kind === 'shipment' && <Button size="sm" onClick={() => setMapping(j.targetId)}>Reconcile store mapping</Button>}
      {writable && <Button size="sm" onClick={() => void retry(j.key)}>Retry writeback</Button>}
    </p>)}
    {mapping && <StoreMapping orderId={mapping} onClose={() => { setMapping(undefined); setVersion(v => v + 1); }} />}
  </details>;
}
