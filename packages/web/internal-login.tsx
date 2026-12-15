import {LoginScene} from './login-scene';
import {GetApps} from './app-downloads';
import { useState, type FormEvent } from 'react';
import { api, type SignedIn, type User } from './api';
import { useFormAction } from './lib';
import { translate as t } from './i18n';
import { LanguagePicker } from './language-picker';
import { ThemePicker } from './theme-picker';
import { Brand, Button, ErrorNote, Field, Icon, QrImage } from './ui';
import './styles/internal-login.css';

type Mode = 'password' | 'otp' | 'reset';
type Challenge = { challenge: string; mfa: boolean; setup?: { uri: string; secret: string } };
type Props = { portal: 'admin' | 'staff'; onSignedIn: (user: User) => void };

export function InternalLogin({ portal, onSignedIn }: Props) {
  const admin = portal === 'admin';
  const [mode, setMode] = useState<Mode>('password');
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [challenge, setChallenge] = useState<Challenge>();
  const [code, setCode] = useState('');
  const [saved, setSaved] = useState(false);
  const { busy, error, setError, submit } = useFormAction();
  const reset = mode === 'reset';
  const setup = challenge?.setup;

  function changeMode(next: Mode) {
    setMode(next);
    setPassword('');
    setRepeat('');
    setCode('');
    setError('');
    setChallenge(undefined);
    setSaved(false);
  }

  async function signIn(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (!challenge) {
      const response = await submit(() => api<SignedIn | Challenge>('/auth/employee/login', {
        workspace: '', body: { portal, login, mode, ...(mode === 'password' ? { password } : {}) },
      }));
      if (!response) return;
      if ('user' in response) return onSignedIn(response.user);
      setPassword('');
      setSaved(false);
      setChallenge(response);
      return;
    }
    if (reset && password !== repeat) return setError(t('The two passwords do not match.'));
    const response = await submit(() => api<SignedIn | { reset: true }>('/auth/employee/verify', {
      workspace: '', body: { challenge: challenge.challenge, code, ...(reset ? { newPassword: password } : {}) },
    }));
    if (!response) return;
    if ('user' in response) return onSignedIn(response.user);
    changeMode('password');
    setSaved(true);
  }

  const title = setup ? 'Set up an authenticator' : challenge?.mfa ? 'Verify your sign-in'
    : reset ? 'Reset password' : challenge ? 'Enter your code' : admin ? 'Admin sign in' : 'Staff sign in';
  const action = challenge ? (reset ? 'Save new password' : 'Verify and sign in') : mode === 'password' ? 'Sign in' : 'Send code';

  return (
    <div className="employee-login login-layout">
      <header>
        <Brand />
        <div className="employee-tools"><LanguagePicker /><ThemePicker /></div>
      </header>
      <LoginScene kind={portal}/>
      <main>
        <form onSubmit={signIn}>
          <div className="employee-label"><Icon name={admin ? 'lock' : 'washer'} size={18} />{t(admin ? 'Office' : 'Counter')}</div>
          <h1>{t(title)}</h1>
          {saved && <p role="status">{t('Password saved. Sign in with your new password.')}</p>}
          {!challenge ? <>
            <Field label={t(admin ? 'Registered email address' : 'Employee ID or mobile number')}>
              <input type={admin ? 'email' : 'text'} value={login} autoComplete="username" required maxLength={254}
                spellCheck={false} autoCapitalize="none" onChange={event => setLogin(event.target.value)} />
            </Field>
            {mode === 'password'
              ? <Field label={t('Password')}>
                <input type="password" autoComplete="current-password" required value={password} onChange={event => setPassword(event.target.value)} />
              </Field>
              : <p>{t('We’ll send a six-digit code to your registered mobile number or email address.')}</p>}
          </> : <>
            {setup ? <>
              <p>{t('Scan this QR code in your authenticator app. Keep the setup key private.')}</p>
              <QrImage text={setup.uri} alt={t('Authenticator setup QR code')} size={184} dark="#111111" />
              <details>
                <summary>{t('Enter a setup key instead')}</summary>
                <code>{setup.secret}</code>
              </details>
            </> : challenge.mfa
              ? <p>{t('Enter the current six-digit code from your authenticator app.')}</p>
              : <p>{t('Check your registered mobile number or email. The code expires in five minutes. If it doesn’t arrive, contact your administrator.')}</p>}
            <Field label={t(challenge.mfa ? 'Authenticator code' : 'One-time code')}>
              <input className="employee-code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" autoFocus={!setup}
                value={code} required onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))} />
            </Field>
            {reset && <>
              <Field label={t('New password')} hint={t('At least 8 characters')}>
                <input type="password" required minLength={8} maxLength={72} autoComplete="new-password" value={password} onChange={event => setPassword(event.target.value)} />
              </Field>
              <Field label={t('Repeat password')}>
                <input type="password" required autoComplete="new-password" value={repeat} onChange={event => setRepeat(event.target.value)} />
              </Field>
            </>}
          </>}
          {error && <ErrorNote error={error} />}
          <Button tone="primary" type="submit" size="lg" block busy={busy} disabled={!!challenge && code.length !== 6}>{t(action)}</Button>
          {challenge || reset
            ? <Button tone="plain" icon="back" type="button" disabled={busy} onClick={() => changeMode('password')}>{t('Back to sign in')}</Button>
            : <div className="employee-links">
              {!admin && <button type="button" disabled={busy} onClick={() => changeMode(mode === 'password' ? 'otp' : 'password')}>
                {t(mode === 'password' ? 'Login with OTP' : 'Use password')}
              </button>}
              <button type="button" disabled={busy} onClick={() => changeMode('reset')}>{t('Forgot password?')}</button>
            </div>}
          {!challenge && !reset && <GetApps/>}
        </form>
      </main>
    </div>
  );
}
