import { useState } from 'react';
import { api } from './api';
import { translate } from './i18n';
import { useLoad } from './lib';
import { selectedWorkspace } from './platform';
import { Button, ErrorNote } from './ui';

type Result = 'SENT' | 'ALREADY_SENT' | 'NO_EMAIL' | 'INELIGIBLE' | { error: string };

export function StudentCodeEmails({ ids, onBusy }: { ids: number[]; onBusy: (busy: boolean) => void }) {
  const mail = useLoad(() => api<{ configured: boolean; local: boolean }>('/admin/mail-status'), []);
  const [workspace] = useState(selectedWorkspace);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<Result[]>([]);
  const [count, setCount] = useState(0);
  const [mode, setMode] = useState<boolean | null>(null);
  const send = async (resend: boolean) => {
    setMode(resend);
    setResults([]);
    setCount(0);
    setBusy(true);
    onBusy(true);
    const collected: Result[] = [];
    let cursor = 0;
    try {
      await Promise.all(Array.from({ length: Math.min(ids.length, 4) }, async () => {
        while (cursor < ids.length) {
          const id = ids[cursor++];
          try {
            const { state } = await api<{ state: Exclude<Result, { error: string }> }>(`/admin/students/${id}/claim-email`, { workspace, body: { resend } });
            collected.push(state);
          } catch (error) {
            collected.push({ error: (error as Error).message });
          }
          setCount(collected.length);
        }
      }));
    } finally {
      setResults(collected);
      setBusy(false);
      onBusy(false);
    }
  };
  const summary = (state: Result) => results.filter(result => result === state).length;
  const failures = results.flatMap(result => typeof result === 'object' ? [result.error] : []);
  const disabled = !mail.data?.configured && !mail.data?.local;
  return <div className="stack">
    {mail.error && <ErrorNote error={mail.error} retry={mail.reload} />}
    {mail.data && disabled && <p className="muted">{translate("Email sending is unavailable until a verified sender is configured in Render.")}</p>}
    {mail.data?.local && <p className="muted">{translate("Test mode. Invitations go to the test outbox.")}</p>}
    <div className="btn-pair">
      <Button tone="primary" disabled={disabled || busy} busy={busy && mode === false} onClick={() => void send(false)}>{translate("Send access code email")}</Button>
      <Button disabled={disabled || busy} busy={busy && mode === true} onClick={() => void send(true)}>{translate("Resend access code email")}</Button>
    </div>
    {busy && <p role="status">{translate("{value1} of {value2} students processed", { value1: count, value2: ids.length })}</p>}
    {!!results.length && <p role="status">
      {translate("Sent {sent} · Already sent {prior} · No email {missing} · Ineligible {skipped} · Failed {failed}", {
        sent: summary('SENT'), prior: summary('ALREADY_SENT'), missing: summary('NO_EMAIL'), skipped: summary('INELIGIBLE'), failed: failures.length,
      })}
    </p>}
    {!!failures.length && <ul className="import-errors">{[...new Set(failures)].map(error => <li key={error}>{error}</li>)}</ul>}
  </div>;
}
