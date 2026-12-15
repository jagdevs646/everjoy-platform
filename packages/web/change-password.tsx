import { FormEvent, useState } from 'react';
import { api, User } from './api';
import { translate } from './i18n';
import { useFormAction } from './lib';
import { Brand, Button, ErrorNote, Field } from './ui';

export function ChangePassword({ user, onDone, forced, onSignOut }: { user: User; onDone: (u: User) => void; forced?: boolean; onSignOut?: () => void }) {
  const [f, setF] = useState({ current: '', next: '', confirm: '' });
  const { busy, error, setError, submit: send } = useFormAction();
  const min = user.role === 'STUDENT' ? 6 : 8;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (f.next !== f.confirm) return setError(translate("The new passwords do not match."));
    const r = await send(() => api<{ user: User }>('/auth/password', { body: { current: f.current, next: f.next } }), 'Password changed');
    if (r) onDone(r.user);
  };
  return (
    <form className={forced ? 'auth-card forced' : 'stack'} onSubmit={submit} noValidate>
      {forced && <>
        <Brand />
        <h1>{translate("Set your own password")}</h1>
        <p className="lede">{translate("You signed in with a temporary password. Choose a new one to continue.")}</p>
      </>}
      <Field label={forced ? translate("Temporary password") : translate("Current password")}>
        <input type="password" value={f.current} onChange={e => setF({ ...f, current: e.target.value })} autoComplete="current-password" required />
      </Field>
      <Field label={translate("New password")} hint={translate("At least {value1} characters", { value1: min })}>
        <input type="password" value={f.next} onChange={e => setF({ ...f, next: e.target.value })} autoComplete="new-password" required />
      </Field>
      <Field label={translate("Repeat new password")}>
        <input type="password" value={f.confirm} onChange={e => setF({ ...f, confirm: e.target.value })} autoComplete="new-password" required />
      </Field>
      {error && <ErrorNote error={error} />}
      <Button tone="primary" size={forced ? 'lg' : 'md'} block={forced} busy={busy}>{translate("Save new password")}</Button>
      {forced && onSignOut && <button type="button" className="link-btn" onClick={onSignOut}>{translate("Sign out")}</button>}
    </form>
  );
}
