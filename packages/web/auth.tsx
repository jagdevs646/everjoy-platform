import {LoginScene} from './login-scene';
import {GetApps} from './app-downloads';
import {ThemePicker} from './theme-picker';
import { Landing } from "./showcase/Landing";
import { PhotoSource } from './photo-source';
import { translate } from './i18n';
import { LanguagePicker } from './language-picker';
import { FormEvent, useEffect, useId, useState, type ReactNode } from 'react';
import { api, ApiError, Student, Hostel, OtpStart, SignedIn, User } from './api';
import { go, shrinkPhoto, toast, useFormAction, useLoad, useRoute, useScrollTop } from './lib';
import { builtInServer, canChangeServer, isApp, probeServer, serverAddress, setServer } from './platform';
import { Brand, Button, ErrorNote, Field, Icon, Loading, Sheet } from './ui';
import './styles/customer-login.css';

type Location = { address?:string; id:number; name:string; code:string };
type Info = { campuses: Location[]; retail: Location[]; hostels: Hostel[]; max_kg_per_order: number; counter_hours: string; email_codes?: boolean; email_domain?: string };

/**
 * "Enter your code": the 6-digit code the server sent to the student's university email.
 * Used for one-time sign-in, password recovery, device checks and registration.
 */
export function OtpStep({ start, onDone, onBack }: { start: OtpStart; onDone: (r: SignedIn) => void; onBack: () => void }) {
  const [challenge, setChallenge] = useState(start);
  const [code, setCode] = useState('');
  const reset = start.purpose === 'RESET';
  const [pw, setPw] = useState({ next: '', again: '' });
  const [wait, setWait] = useState(30);
  const { busy, error, setError, submit } = useFormAction();
  const resend = useFormAction();
  useEffect(() => {
    if (wait <= 0) return;
    const t = window.setTimeout(() => setWait(w => w - 1), 1000);
    return () => window.clearTimeout(t);
  }, [wait]);
  const verify = async (e?: FormEvent) => {
    e?.preventDefault();
    if (reset && pw.next !== pw.again) { setError(translate("The two passwords do not match.")); return; }
    const r = await submit(() => api<SignedIn>('/auth/otp', { workspace: '', body: { challenge: challenge.challenge, code, ...(reset ? { newPassword: pw.next } : {}) } }));
    if (r) onDone(r);
  };
  const again = async () => {
    setError('');
    const r = await resend.submit(() => api<OtpStart>('/auth/otp/resend', { workspace: '', body: { challenge: challenge.challenge } }), translate("New code sent"));
    if (r) { setChallenge(r); setCode(''); setWait(30); }
  };
  const what = start.purpose === 'LOGIN' ? 'Confirm your sign-in.' : start.purpose === 'CLAIM' ? 'Your account was added by the laundry office.'
    : start.purpose === 'RESET' ? 'To choose a new password, confirm it’s you.' : start.purpose === 'EMAIL' ? 'Confirm this is your email.' : 'One last step to register.';
  return (
    <form className="auth-card" onSubmit={verify} noValidate>
      <button type="button" className="auth-back" onClick={onBack}><Icon name="back" size={18} />{translate("Back")}</button>
      <h1>{translate("Enter your code")}</h1>
      <p className="lede">{translate(what)}{" "}{translate("We sent a 6-digit code to")}{" "}<b>{challenge.email_hint}</b>.</p>
      <Field label={translate("One-time code")} hint={translate("It works for 10 minutes.")}>
        <input className="otp-input" value={code} onChange={e => { const v = e.target.value.replace(/\D/g, '').slice(0, 6); setCode(v); }}
          inputMode="numeric" autoComplete="one-time-code" autoFocus aria-label={translate("6-digit code")} />
      </Field>
      {reset && <div className="field-row">
        <Field label={translate("New password")} hint={translate("At least 6 characters")}><input type="password" value={pw.next} onChange={e => setPw({ ...pw, next: e.target.value })} autoComplete="new-password" /></Field>
        <Field label={translate("Repeat password")}><input type="password" value={pw.again} onChange={e => setPw({ ...pw, again: e.target.value })} autoComplete="new-password" /></Field>
      </div>}
      {(error || resend.error) && <ErrorNote error={error || resend.error} />}
      <Button tone="primary" size="lg" block busy={busy} disabled={code.length !== 6 || (reset && pw.next.length < 6)}>{reset ? translate("Save new password") : translate("Continue")}</Button>
      <Button type="button" tone="plain" block busy={resend.busy} disabled={wait > 0} onClick={again}>{wait > 0 ? translate("Send a new code in {value1} s", { value1: wait }) : translate("Send a new code")}</Button>
      <p className="auth-foot">{translate("Can’t receive a code? Ask at the laundry counter.")}</p>
    </form>
  );
}

export function PublicApp({ onSignedIn }: { onSignedIn: (u: User) => void }) {
  const [page, segment] = useRoute();
  useScrollTop([page, segment].join('/'));
  const accountSetup = page === 'register' || page === 'claim' || page === 'customer';
  const campus = page === 'register' || page === 'claim' || (page === 'login' && segment === 'campus');
  const retail = page === 'customer' || (page === 'login' && segment === 'retail');
  const [serverRev, setServerRev] = useState(0);
  const [serverError, setServerError] = useState(false);
  if (!isApp && !page) return <Landing />;
  return (
    <div className="public login-layout">
      <header className="public-header">
        {isApp ? <Brand /> : <a href="#/" className="auth-home"><Brand /></a>}
        <div className="login-tools"><LanguagePicker /><ThemePicker/></div>
      </header>
      <LoginScene key={segment||page} kind={campus?'campus':retail?'retail':'welcome'}/>
      <main className="public-main">
        {campus || retail
          ? <AccountAccess key={serverRev + (campus ? 'campus' : 'retail')} campus={campus} page={accountSetup ? page : 'login'} onSignedIn={onSignedIn} onServerError={setServerError} />
          : <CategoryChooser />}
        {page === 'login' && <GetApps/>}
        {isApp && canChangeServer && <ServerLine onChanged={() => setServerRev(r => r + 1)} highlight={serverError} />}
      </main>
    </div>
  );
}

function CategoryChooser() {
  return <section className="auth-card category-chooser">
    <h1>{translate("Sign in")}</h1>
    <p className="lede">{translate("Choose your account type.")}</p>
    <a href="#/login/retail">
      <i><Icon name="home" size={24} /></i>
      <span><b>{translate("Retail")}</b><small>{translate("Store visits and home pickup")}</small></span>
      <Icon name="next" size={18} />
    </a>
    <a href="#/login/campus">
      <i><Icon name="building" size={24} /></i>
      <span><b>{translate("Campus")}</b><small>{translate("College or university")}</small></span>
      <Icon name="next" size={18} />
    </a>
    <p className="auth-foot">{translate("New here? Choose an account type to register.")}</p>
  </section>;
}

/** Only directory entries can be selected. Free text never gets used as a workspace. */
function LocationPicker({ campus, options, onChoose }: { campus: boolean; options: Location[]; onChoose: (id:number)=>void }) {
  const listId = useId();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const needle = query.trim().toLowerCase();
  const matches = options.filter(w => [w.name, w.code, w.address].some(s => s?.toLowerCase().includes(needle)));
  const current = matches[index];
  const activeId = open && current ? listId + '-' + current.id : undefined;
  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block:'nearest' });
  }, [activeId]);
  const label = campus ? translate("College or university") : translate("Laundry store");
  return <div className="location-picker">
    <Field label={label}>
      <input type="text" role="combobox" aria-controls={listId} aria-expanded={open}
        aria-autocomplete="list" aria-activedescendant={activeId} autoComplete="off" spellCheck={false}
        value={query} placeholder={translate("Search by name, address or code")}
        onChange={e => { setQuery(e.target.value); setIndex(0); setOpen(true); }}
        onFocus={() => setOpen(true)} onClick={() => setOpen(true)} onBlur={() => setOpen(false)}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Escape') setOpen(false);
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            setOpen(true);
            if (matches.length) setIndex(open ? (index + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length : 0);
          }
          if (e.key === 'Enter' && open && current) { e.preventDefault(); onChoose(current.id); }
        }} />
    </Field>
    <ul id={listId} role="listbox" aria-label={label} hidden={!open}>
      {matches.map(w => <li key={w.id} id={listId + '-' + w.id} role="option" aria-selected={w.id === current?.id}
        onMouseDown={e => e.preventDefault()} onClick={() => onChoose(w.id)}>
        <span>{w.name}</span><small>{w.address ? w.address+' · ' : ''}{w.code}</small>
      </li>)}
      {!matches.length && <li role="option" aria-disabled>{translate("No matches found")}</li>}
    </ul>
  </div>;
}

type AccessProps = { workspace:string; location: ReactNode; onSignedIn:(u:User)=>void };

function AccountAccess({ page, campus, onSignedIn, onServerError }: {
  page: string; campus: boolean; onSignedIn: (u:User)=>void; onServerError: (failed:boolean)=>void;
}) {
  const directory = useLoad(() => api<Info>('/public/info', { workspace: '' }), []);
  useEffect(() => onServerError(!!directory.error), [directory.error, onServerError]);
  const [selected, select] = useState<number>();
  const options = (campus ? directory.data?.campuses : directory.data?.retail) ?? [];
  // A campus is always chosen explicitly, even when there is just one partner.
  const singleStore = !campus && options.length === 1;
  const place = singleStore ? options[0] : options.find(w => w.id === selected);
  if (!place) return <section className="auth-card">
    <a className="auth-back" href="#/login"><Icon name="back" size={18} />{translate("Account type")}</a>
    <h1>{campus ? translate("Choose your institution") : translate("Choose your store")}</h1>
    {directory.error ? <ErrorNote error={directory.error} retry={directory.reload} />
      : directory.loading ? <Loading />
      : !options.length ? <p className="lede">{campus ? translate("There are no participating institutions yet.") : translate("There are no available stores yet.")}</p>
      : <LocationPicker campus={campus} options={options} onChoose={select} />}
  </section>;
  const location = !singleStore && <div className="account-location">
    <Icon name={campus ? "building" : "home"} />
    <span>{place.name}</span>
    <button type="button" className="link-btn" onClick={() => select(undefined)}>{translate("Change")}</button>
  </div>;
  const props = { workspace: String(place.id), location, onSignedIn };
  if (page === 'register') return <CampusRegister key={place.id} {...props} />;
  if (page === 'claim') return <Claim key={place.id} {...props} />;
  if (page === 'customer') return <CustomerRegister key={place.id} {...props} />;
  return <SignIn key={place.id} campus={campus} {...props} />;
}

function CampusRegister(props: AccessProps) {
  // A fresh scoped fetch prevents a switch from retaining the previous campus's hostels.
  const info = useLoad(() => api<Info>('/public/info', { workspace: props.workspace }), [props.workspace]);
  if (!info.data) return <section className="auth-card">{props.location}
    {info.error ? <ErrorNote error={info.error} retry={info.reload} /> : <Loading />}
  </section>;
  return <Register {...props} info={info.data} />;
}

function SignIn({ campus, workspace, location, onSignedIn }: AccessProps & { campus:boolean }) {
  const [loginId, setLoginId] = useState('');
  const [reveal,setReveal]=useState(false);
  const [password, setPassword] = useState('');
  const [mode, setMode] = useState<'password'|'otp'|'forgot'>('password');
  const [otp, setOtp] = useState<OtpStart | null>(null);
  const { busy, error, setError, submit: send } = useFormAction();
  const forgot = mode === 'forgot';
  const withPassword = mode === 'password';
  function switchMode(next: typeof mode) {
    setMode(next);
    setReveal(false);
    setPassword('');
    setError('');
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !loginId.trim() || (withPassword && !password)) return;
    const path = withPassword ? '/auth/login' : forgot ? '/auth/forgot' : '/auth/login/otp';
    const body = { loginId: loginId.trim(), ...(withPassword ? { password } : {}) };
    const result = await send(() => api<SignedIn | OtpStart>(path, { workspace, body }));
    if (!result) return;
    if ('otp_required' in result) { setPassword(''); setOtp(result); }
    else onSignedIn(result.user);
  }
  if (otp) return <OtpStep start={otp} onDone={r => {
    if (otp.purpose === 'RESET') toast(translate("New password saved"));
    onSignedIn(r.user);
  }} onBack={() => setOtp(null)} />;
  return <form className="auth-card customer-signin" onSubmit={submit}>
    {forgot ? <button type="button" className="auth-back" disabled={busy} onClick={() => switchMode('password')}><Icon name="back" size={18} />{translate("Sign in")}</button>
      : <a className="auth-back" href="#/login"><Icon name="back" size={18} />{translate("Account type")}</a>}
    <h1>{forgot ? translate("Forgot password") : campus ? translate("Student sign-in") : translate("Retail sign-in")}</h1>
    {location}
    <Field label={campus ? translate("Login ID, student ID, email or mobile") : translate("Mobile number")}>
      <input type={campus ? 'text' : 'tel'} value={loginId} onChange={e => setLoginId(e.target.value)}
        autoComplete="username" autoCapitalize="none" spellCheck={false} required disabled={busy} />
    </Field>
    {withPassword ? <Field label={translate("Password")}>
      <span className="login-password">
        <input type={reveal?'text':'password'} aria-label={translate('Password')} value={password} onChange={e => setPassword(e.target.value)} autoComplete="current-password" required disabled={busy} />
        <button type="button" onClick={()=>setReveal(!reveal)} aria-label={translate(reveal?'Hide password':'Show password')}>
          <svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M2 12Q12 -4 22 12Q12 28 2 12Z"/><circle cx="12" cy="12" r="3"/>{reveal && <path d="M3 3L21 21"/>}
          </svg>
        </button>
      </span>
    </Field> : <p className="otp-delivery">{translate("We’ll send a one-time code to your registered mobile number or email.")}</p>}
    {!forgot && <div className="login-methods">
      <button type="button" className="link-btn" disabled={busy} onClick={() => switchMode(withPassword ? 'otp' : 'password')}>
        {withPassword ? translate("Login with OTP") : translate("Use password")}
      </button>
      <button type="button" className="link-btn" disabled={busy} onClick={() => switchMode('forgot')}>{translate("Forgot password?")}</button>
    </div>}
    {error && <ErrorNote error={error} />}
    <Button tone="primary" size="lg" block busy={busy} disabled={!loginId.trim() || (withPassword && !password)}>
      {withPassword ? translate("Sign in") : translate("Send code")}
    </Button>
    {forgot ? <p className="auth-foot">{translate("Can’t receive a code? Ask at the laundry counter.")}</p>
      : <nav className="login-setup" aria-label={translate("Create or claim an account")}>
        {campus ? <>
          <a href="#/register"><Icon name="card" size={18} /><span>{translate("Register with your student ID")}</span><Icon name="next" size={16} /></a>
          <a href="#/claim"><Icon name="tag" size={18} /><span>{translate("Use a claim code")}</span><Icon name="next" size={16} /></a>
        </> : <a href="#/customer"><Icon name="user" size={18} /><span>{translate("Create a customer account")}</span><Icon name="next" size={16} /></a>}
      </nav>}
    {campus && !forgot && <div className="login-links"><a href="guide/students.html">{translate("Student guide")}</a></div>}
  </form>;
}

function CustomerRegister({ workspace, location, onSignedIn }: AccessProps) {
  const [draft, setDraft] = useState({ name: '', mobile: '', email: '', address: '', password: '', repeat: '', claimCode: '' });
  const [claimRequired, setClaimRequired] = useState(false);
  const [otp, setOtp] = useState<OtpStart | null>(null);
  const { busy, error, setError, submit } = useFormAction();
  function field(key: keyof typeof draft, value: string) {
    setDraft(f => ({ ...f, [key]: value }));
    if (key === 'mobile') setClaimRequired(false);
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    if (draft.password !== draft.repeat) { setError(translate("The two passwords do not match.")); return; }
    const {repeat, ...body} = draft;
    const result = await submit(() => api<SignedIn | OtpStart>('/auth/customer-signup', { body, workspace }).catch((err: ApiError) => {
      if (err.details?.code === 'CUSTOMER_CLAIM_REQUIRED') setClaimRequired(true);
      throw err;
    }));
    if (!result) return;
    if ('otp_required' in result) setOtp(result);
    else onSignedIn(result.user);
  }
  if (otp) return <OtpStep start={otp} onDone={result => onSignedIn(result.user)} onBack={() => setOtp(null)} />;
  return <form className="auth-card" onSubmit={save}>
    <a className="auth-back" href="#/login/retail"><Icon name="back" size={18} />{translate("Sign in")}</a>
    <h1>{translate("Create a customer account")}</h1>
    {location}
    <Field label={translate("Full name")}><input required maxLength={80} autoComplete="name" value={draft.name} onChange={e => field('name',e.target.value)} /></Field>
    <Field label={translate("Mobile number")} hint={translate("Use this number to sign in.")}><input required type="tel" inputMode="tel" autoComplete="tel" placeholder={translate("10-digit mobile number")} value={draft.mobile} onChange={e => field('mobile',e.target.value)} /></Field>
    <Field label={translate("Email")}><input required type="email" autoComplete="email" value={draft.email} onChange={e => field('email',e.target.value)} /></Field>
    <Field label={translate("Address")}><textarea required minLength={3} maxLength={300} autoComplete="street-address" value={draft.address} onChange={e => field('address',e.target.value)} /></Field>
    <div className="field-row">
      <Field label={translate("Password")} hint={translate("At least 6 characters")}><input required type="password" minLength={6} maxLength={100} autoComplete="new-password" value={draft.password} onChange={e => field('password',e.target.value)} /></Field>
      <Field label={translate("Repeat password")}><input required type="password" autoComplete="new-password" value={draft.repeat} onChange={e => field('repeat',e.target.value)} /></Field>
    </div>
    {claimRequired && <Field label={translate("Claim code from the counter")} hint={translate("Ask staff for the code that links your previous orders.")}><input required autoFocus autoComplete="one-time-code" value={draft.claimCode} onChange={e => field('claimCode',e.target.value)} /></Field>}
    {error && <ErrorNote error={error}/>}
    <Button tone="primary" size="lg" block busy={busy}>{translate("Create account")}</Button>
  </form>;
}

function Claim({ workspace, location, onSignedIn }: AccessProps) {
  const [identifier, setIdentifier] = useState('');
  const [code, setCode] = useState('');
  const [ticket, setTicket] = useState('');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const { busy, submit, error, setError } = useFormAction();
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!ticket) {
      const r = await submit(() => api<{ ticket: string }>('/auth/claim', { workspace, body: { identifier, code } }));
      if (r) { setTicket(r.ticket); setCode(''); }
    } else {
      if (password !== repeat) return setError(translate("The two passwords do not match."));
      const r = await submit(() => api<SignedIn>('/auth/claim/password', { workspace, body: { ticket, password } }));
      if (r) onSignedIn(r.user);
    }
  }
  return <form className="auth-card" onSubmit={save}>
    <a className="auth-back" href="#/login/campus"><Icon name="back" size={18} />{translate("Back to sign in")}</a>
    <h1>{ticket ? translate("Set your password") : translate("Have a claim code?")}</h1>
    {location}
    {ticket ? <div className="field-row">
      <Field label={translate("Password")} hint={translate("At least 6 characters")}><input type="password" minLength={6} required autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} /></Field>
      <Field label={translate("Repeat password")}><input type="password" required autoComplete="new-password" value={repeat} onChange={e => setRepeat(e.target.value)} /></Field>
    </div> : <>
      <Field label={translate("ID card no. or university email")}><input required autoComplete="username" value={identifier} onChange={e => setIdentifier(e.target.value)} /></Field>
      <Field label={translate("Claim code")}><input required placeholder="NZVE-6H4H" autoComplete="one-time-code" value={code} onChange={e => setCode(e.target.value.toUpperCase())} /></Field>
    </>}
    {error && <ErrorNote error={error} />}
    <Button tone="primary" size="lg" block busy={busy}>{ticket ? translate("Save password") : translate("Register")}</Button>
  </form>;
}

export function CompleteProfile({ onDone, onSignOut }: { onDone: () => void; onSignOut: () => void }) {
  const profile = useLoad(() => api<{ profile: Student }>('/auth/me'), []);
  const info = useLoad(() => api<Info>('/public/info'), []);
  const [mobile, setMobile] = useState('');
  const [email, setEmail] = useState('');
  const [photo, setPhoto] = useState<File | null>(null);
  const [otp, setOtp] = useState<OtpStart | null>(null);
  const { busy, error, submit } = useFormAction();
  const p = profile.data?.profile;
  const [preview, setPreview] = useState('');
  useEffect(() => {
    const url = photo ? URL.createObjectURL(photo) : '';
    setPreview(url);
    return () => { if (url) URL.revokeObjectURL(url); };
  }, [photo]);
  const finish = () => submit(async () => {
    await api('/me/complete-profile', { body: { mobile } });
    onDone();
  });
  if (otp) return <OtpStep start={otp} onBack={() => setOtp(null)} onDone={() => { setOtp(null); void finish(); }} />;
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!p || !info.data || (!p.photo && !photo)) return;
    await submit(async () => {
      if (!p.photo && photo) {
        const image = await shrinkPhoto(photo, 900);
        const form = new FormData();
        form.append('photo', image, image === photo ? photo.name : 'photo.jpg');
        await api('/me/photo', { form });
        await profile.reload();
      }
      if (info.data?.email_codes && !p.email) {
        setOtp(await api<OtpStart>('/me/email', { method: 'PUT', body: { email } }));
      } else {
        await api('/me/complete-profile', { body: { mobile } });
        onDone();
      }
    });
  }
  return <div className="forced-wrap"><form className="auth-card" onSubmit={save}>
    <h1>{translate("Complete your profile")}</h1>
    {p && !p.mobile && <Field label={translate("Mobile number")}><input required type="tel" pattern="[6-9][0-9]{9}" value={mobile} onChange={e => setMobile(e.target.value)} /></Field>}
    {p && !p.photo && <fieldset className="profile-photo-choice">
      <legend>Profile photo (required)</legend>
      <p className="muted small">Use a clear, well-lit photo of your face. Bring your university ID to your first drop-off so staff can check it.</p>
      {preview && <img className="profile-photo-preview" src={preview} alt={translate("Profile photo")} />}
      <PhotoSource disabled={busy} onPhoto={setPhoto} />
    </fieldset>}
    {p && info.data?.email_codes && !p.email && <Field label={translate("University email")}><input required type="email" value={email} onChange={e => setEmail(e.target.value)} /></Field>}
    {(error || profile.error || info.error) && <ErrorNote error={error || profile.error || info.error || ''} />}
    <Button tone="primary" busy={busy} disabled={!p || !info.data || (!p.photo && !photo)}>{translate("Continue")}</Button>
    <Button type="button" onClick={onSignOut}>{translate("Sign out")}</Button>
  </form></div>;
}

function Register({ info, workspace, location, onSignedIn }: AccessProps & { info: Info }) {
  const [f, setF] = useState({ idCardNo: '', name: '', mobile: '', email: '', hostelId: '', roomNo: '', password: '', confirm: '' });
  const [showClaim, setShowClaim] = useState(false);
  const [otp, setOtp] = useState<OtpStart | null>(null);
  const finish = (r: SignedIn) => { if (r.claimed) toast(translate("Your account is ready. The laundry office already checked your details.")); go(''); onSignedIn(r.user); };
  const { busy, error, setError, submit: send } = useFormAction();
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (f.password !== f.confirm) return setError(translate("The two passwords do not match."));
    const r = await send(() => api<SignedIn | OtpStart>('/auth/signup', { workspace, body: { ...f, selfRegistration: true } }).catch((err: ApiError) => {
      if (err.details?.code === 'CLAIM_CODE') setShowClaim(true);
      throw err;
    }));
    if (!r) return;
    if ('otp_required' in r) { setOtp(r); return; }
    finish(r);
  };
  if (otp) return <OtpStep start={otp} onDone={finish} onBack={() => setOtp(null)} />;
  const noHostels = info && info.hostels.length === 0;
  return (
    <form className="auth-card" onSubmit={submit} noValidate>
      <a className="auth-back" href="#/login/campus"><Icon name="back" size={18} />{translate("Sign in")}</a>
      <h1>{translate("Register")}</h1>
      {location}
      <p className="lede">{translate("Fill this once. Then show your ID card at the counter and staff will approve you.")}</p>
      {noHostels && <ErrorNote error={translate("Registration opens once the laundry office adds the hostel list. Please check back soon.")} />}
      <Field label={translate("ID card no.")} hint={translate("Exactly as printed on your university ID card")}>
        <input value={f.idCardNo} onChange={set('idCardNo')} autoCapitalize="characters" spellCheck={false} autoComplete="username" required />
      </Field>
      <Field label={translate("Full name")}>
        <input value={f.name} onChange={set('name')} autoComplete="name" autoCapitalize="words" required />
      </Field>
      <Field label={translate("Mobile number")}>
        <input value={f.mobile} onChange={set('mobile')} inputMode="tel" autoComplete="tel-national" placeholder={translate("10 digits")} required />
      </Field>
      <Field label={info?.email_codes ? translate("University email") : translate("University email (optional)")} hint={info.email_codes ? translate("A code is sent here to confirm it's you{value1}.", { value1: info.email_domain ? `. Must end with @${info.email_domain.replace(/^@/, '')}` : '' }) : undefined}>
        <input type="email" value={f.email} onChange={set('email')} inputMode="email" autoComplete="email" autoCapitalize="none" spellCheck={false}
          placeholder={info?.email_domain ? translate("name@{value1}", { value1: info.email_domain.replace(/^@/, '') }) : translate("name@university.edu")} />
      </Field>
      <div className="field-row">
        <Field label={translate("Hostel")}>
          <select value={f.hostelId} onChange={set('hostelId')} required>
            <option value="">{translate("Choose")}</option>
            {info?.hostels.map(h => <option key={h.id} value={h.id}>{h.name}</option>)}
          </select>
        </Field>
        <Field label={translate("Room no.")}>
          <input value={f.roomNo} onChange={set('roomNo')} autoCapitalize="characters" required />
        </Field>
      </div>
      {showClaim && <a href="#/claim">{translate("Have a claim code?")}</a>}
      <div className="field-row">
        <Field label={translate("Password")} hint={translate("At least 6 characters")}>
          <input type="password" value={f.password} onChange={set('password')} autoComplete="new-password" required />
        </Field>
        <Field label={translate("Repeat password")}>
          <input type="password" value={f.confirm} onChange={set('confirm')} autoComplete="new-password" required />
        </Field>
      </div>
      {error && <ErrorNote error={error} />}
      <Button tone="primary" size="lg" block busy={busy} disabled={!!noHostels}>{translate("Register")}</Button>
    </form>
  );
}

/** App only: which Everjoy server this phone talks to, with a way to change it (e.g. laptop for testing → real domain). */
function ServerLine({ onChanged, highlight }: { onChanged: () => void; highlight: boolean }) {
  const [open, setOpen] = useState(false);
  const host = serverAddress().replace(/^https?:\/\//, '') || 'not set';
  return (
    <>
      <p className={`server-line${highlight ? ' bad' : ''}`}>
        <Icon name="database" size={16} />
        <span>{translate("Laundry server:")}{" "}<b>{host}</b></span>
        <button type="button" className="link-btn" onClick={() => setOpen(true)}>{translate("Change")}</button>
      </p>
      {open && <Sheet title={translate("Laundry server")} onClose={() => setOpen(false)} size="sm"><ServerForm onSaved={() => { setOpen(false); onChanged(); }} /></Sheet>}
    </>
  );
}

function ServerForm({ onSaved }: { onSaved: () => void }) {
  const [url, setUrl] = useState(serverAddress());
  const { busy, error, submit } = useFormAction();
  const save = async (value = url) => {
    const ok = await submit(async () => { const base = await probeServer(value); await setServer(base); return base; });
    if (ok) { toast(translate("Connected to {value1}", { value1: ok.replace(/^https?:\/\//, '') })); onSaved(); }
  };
  return (
    <form className="stack" onSubmit={e => { e.preventDefault(); void save(); }}>
      <p className="muted">{translate("Ask the laundry office for this address. Changing it signs you out on this phone.")}</p>
      <Field label={translate("Server address")} hint={translate("For example laundry.youruniversity.edu")}>
        <input value={url} onChange={e => setUrl(e.target.value)} inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} />
      </Field>
      {error && <ErrorNote error={error} />}
      <Button tone="primary" block busy={busy}>{translate("Test and save")}</Button>
      {builtInServer() && builtInServer() !== serverAddress() && <Button type="button" tone="plain" block onClick={() => { setUrl(builtInServer()); void save(builtInServer()); }}>{translate("Use the original address")}</Button>}
    </form>
  );
}
