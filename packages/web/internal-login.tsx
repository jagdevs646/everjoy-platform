import {LoginScene} from './login-scene';
import {GetApps} from './app-downloads';
import { useRef, useState, type FormEvent } from 'react';
import { api, type SignedIn, type User } from './api';
import { useFormAction } from './lib';
import { translate as t } from './i18n';
import { LanguagePicker } from './language-picker';
import { ThemePicker } from './theme-picker';
import { Brand, Button, ErrorNote, Field, Icon, QrImage } from './ui';
import './styles/internal-login.css';

type Mode = 'password' | 'otp' | 'reset';
type Challenge = { challenge: string; mfa: boolean; setup?: { uri: string; secret: string } };
type Props = { owner?:boolean; intro?:React.ReactNode;mark?:React.ReactNode;portal: 'admin' | 'staff'; onSignedIn: (user: User) => void };

export function InternalLogin({ owner, intro, mark, portal, onSignedIn }: Props) {
  const admin = portal === 'admin';
  const [mode, setMode] = useState<Mode>('password');
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [challenge, setChallenge] = useState<Challenge>();
  const [digits, setDigits] = useState(() => Array<string>(6).fill(''));
  const code = digits.join('');
  const codeInputs = useRef<Array<HTMLInputElement | null>>([]);
  const verifying = useRef(false);
  const [saved, setSaved] = useState(false);
  const { busy, error, setError, submit } = useFormAction();
  const reset = mode === 'reset';
  const setup = challenge?.setup;

  function changeMode(next: Mode) {
    setMode(next);
    setPassword('');
    setRepeat('');
    setDigits(Array<string>(6).fill(''));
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
    await verify(code);
  }

  async function verify(value: string) {
    if (!challenge || verifying.current || value.length !== 6) return;
    if (reset && password !== repeat) return setError(t('The two passwords do not match.'));
    verifying.current = true;
    const response = await submit(() => api<SignedIn | { reset: true }>('/auth/employee/verify', {
      workspace: '', body: { challenge: challenge.challenge, code: value, ...(reset ? { newPassword: password } : {}) },
    }));
    verifying.current = false;
    if (!response) return;
    if ('user' in response) return onSignedIn(response.user);
    changeMode('password');
    setSaved(true);
  }

  function enterDigits(index: number, value: string) {
    if (busy || verifying.current) return;
    const incoming = value.replace(/\D/g, '').slice(0, 6);
    const start = incoming.length === 6 ? 0 : index;
    const next = digits.slice();
    if (!incoming) next[index] = '';
    else incoming.split('').slice(0, 6 - start).forEach((digit, offset) => { next[start + offset] = digit; });
    setDigits(next);
    if (!incoming) return;
    const nextIndex = Math.min(start + incoming.length, 5);
    codeInputs.current[nextIndex]?.focus();
    codeInputs.current[nextIndex]?.select();
    if (!reset && next.every(Boolean)) void verify(next.join(''));
  }

  const title = setup ? 'Set up an authenticator' : challenge?.mfa ? 'Verify your sign-in'
    : reset ? 'Reset password' : challenge ? 'Enter your code' : owner ? 'Owner sign in' : admin ? 'Admin Sign In' : 'Staff sign in';
  const action = challenge ? (reset ? 'Save new password' : 'Verify and sign in') : mode === 'password' ? 'Sign in' : 'Send code';

  return (
    <div className="employee-login login-layout">
      <header>
        {mark?<div className="ops-brand">{mark} {owner?'Everjoy Network':'Everjoy Laundry'}</div>:<Brand/>}
        <div className="employee-tools"><LanguagePicker /><ThemePicker /></div>
      </header>
      {intro ?? <LoginScene kind={portal}/>}
      <main>
        <form onSubmit={signIn}>
          <div className="employee-label"><Icon name={admin ? 'lock' : 'washer'} size={18} />{t(owner ? 'Platform owner' : admin ? 'Office Portal' : 'Counter')}</div>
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
            <fieldset className="employee-code">
              <legend>{t(challenge.mfa ? 'Authenticator code' : 'One-time code')}</legend>
              <div className="employee-code-digits">
                {digits.map((digit, index) => <input key={index}
                  ref={input => { codeInputs.current[index] = input; }}
                  aria-label={t('Digit {value1} of 6', { value1: index + 1 })}
                  inputMode="numeric" autoComplete={index === 0 ? 'one-time-code' : 'off'}
                  autoFocus={index === 0 && !setup} value={digit} readOnly={busy}
                  onFocus={event => event.currentTarget.select()}
                  onChange={event => enterDigits(index, event.target.value)}
                  onPaste={event => {
                    event.preventDefault();
                    enterDigits(index, event.clipboardData.getData('text'));
                  }}
                  onKeyDown={event => {
                    if (busy) return;
                    if (event.key === 'Backspace' && !digit && index > 0) {
                      event.preventDefault();
                      enterDigits(index - 1, '');
                      codeInputs.current[index - 1]?.focus();
                    }
                    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                      event.preventDefault();
                      codeInputs.current[index + (event.key === 'ArrowLeft' ? -1 : 1)]?.focus();
                    }
                  }}
                />)}
              </div>
            </fieldset>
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
          {!challenge && !reset && !owner && <GetApps/>}
        </form>
      </main>
    </div>
  );
}
