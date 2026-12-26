import {monitorUsage} from './network-usage';
import {Downloads} from './app-downloads';
import { useRoute } from './lib';
import { initializeLanguage, translate, useLanguage } from './i18n';
import { Component, type ReactNode, type ComponentType, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api, ApiError, hasPendingBrowserSignOut, onSignedOut, signOutRequest, User } from './api';
import { ChangePassword } from './change-password';
import { bumpSession, clearOfflineCopies, getToken, selectWorkspace, initPlatform, isApp, serverAddress, sessionGeneration } from './platform';
import { Brand, Button, Icon, Loading, Toasts } from './ui';
// Fonts ship with the site and inside the app, so it looks right offline and makes no third-party requests.
import '@fontsource-variable/archivo/wdth.css';
import '@fontsource-variable/bricolage-grotesque/opsz.css';
import '@fontsource-variable/figtree/index.css';
import '@fontsource-variable/public-sans/index.css';
import './styles/language-fonts.css';
import './styles/base.css';
import './styles/student.css';
import './styles/staff.css';
import './styles/admin.css';
import './styles/desktop.css';

// The Android/iOS app always keeps the phone layout; a browser on a computer gets the desktop layout (desktop.css).
document.documentElement.dataset.device = isApp ? 'app' : 'web';

type Theme = 'public' | 'student' | 'customer' | 'staff' | 'admin';
const THEME_COLOR: Record<Theme, string> = { public: '#EAF2FB', student: '#EAF2FB', customer: '#ECE9FA', staff: '#1F2327', admin: '#0070F2' };
function useTheme(theme: Theme) {
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    if(theme==='student'||theme==='customer'||theme==='public'){
      const campus=theme==='student';
      const path='/icons/'+(campus?'student':'customer');
      document.querySelector('link[rel="icon"]')?.setAttribute('href',path+'/icon.svg?v=2');
      document.querySelector('link[rel="apple-touch-icon"]')?.setAttribute('href',path+'/icon-180.png?v=2');
      document.querySelector('link[rel="manifest"]')?.setAttribute('href',campus?'/student.webmanifest':'/manifest.webmanifest');
    }
    function sync(){
    const dark=document.documentElement.dataset.mode==='dark';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content',dark?(theme==='staff'?'#1f2327':'#141823'):theme==='staff'?'#ffffff':THEME_COLOR[theme]);
    if (!isApp) return;
    import('@capacitor/status-bar').then(({ StatusBar, Style }) => {
      // Style.Dark = light icons for a dark background. When the page is drawn under the status bar
      // (iOS, and Android with WebView 140+), the bar shows our theme colour, so follow the theme.
      // On older Android WebViews Capacitor pads the page below a light system strip: keep dark icons there.
      const darkIcons = !(dark && drawsUnderStatusBar());
      void StatusBar.setStyle({ style: darkIcons ? Style.Light : Style.Dark }).catch(() => {});
    }).catch(() => {});
    }
    sync();
    window.addEventListener('appearance',sync);
    return ()=>window.removeEventListener('appearance',sync);
  }, [theme]);
}

/** True when the page extends under the status bar (safe-area inset at the top is non-zero). */
function drawsUnderStatusBar() {
  const probe = document.createElement('div');
  probe.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:env(safe-area-inset-top, 0px);visibility:hidden;pointer-events:none';
  document.body.append(probe);
  const h = probe.getBoundingClientRect().height;
  probe.remove();
  return h > 0;
}

/** The last signed-in user, so a student can still open their slip QR with no network. */
const USER_KEY = 'ej-last-user';
const rememberUser = (u: User | null) => { try { if (u) localStorage.setItem(USER_KEY, JSON.stringify(u)); else localStorage.removeItem(USER_KEY); } catch { /* storage blocked */ } };
const lastUser = (): User | null => { try { return JSON.parse(localStorage.getItem(USER_KEY) || 'null'); } catch { return null; } };

const userScope = (u: User | null) => u ? `${u.id}/${u.workspace_id}` : '';
function storedUserScope(value: string | null) {
  try { return userScope(JSON.parse(value || 'null')); } catch { return ''; }
}

type Screens = {
  site: 'customer' | 'staff' | 'admin';
  Login: ComponentType<{onSignedIn:(u:User)=>void}>;
  Dashboard: ComponentType<{user:User; onUser:(u:User)=>void; onSignOut:()=>void; onSessionChange:()=>void}>;
  CompleteProfile?: ComponentType<{onDone:()=>void; onSignOut:()=>void}>;
};

function App({site, Login, Dashboard, CompleteProfile}: Screens) {
  // Refresh rendered copy without resetting the current page or its draft.
  useLanguage();
  const [user, setUserState] = useState<User | null | undefined>(undefined);
  useEffect(()=>{
    if(user?.networkUsage && !user.must_change_password)return monitorUsage();
  },[user?.networkUsage,user?.id,user?.must_change_password]);
  const setUser = useCallback((u: User | null) => { rememberUser(u); setUserState(u); }, []);
  // The server could not be reached at launch while a session may still be valid (e.g. counter Wi-Fi reconnecting).
  const [unreachable, setUnreachable] = useState(false);
  const [signingOut, setSigningOut] = useState<'working' | 'pending' | null>(null);
  const signOutInFlight = useRef(false);

  const signOut = useCallback(async () => {
    if (signOutInFlight.current) return;
    signOutInFlight.current = true;
    const finishLocalSignOut = () => {
      selectWorkspace('');
      clearOfflineCopies();
      setUnreachable(false);
      window.location.hash = '/';
      setUser(null);
    };
    try {
      if (!isApp) {
        setSigningOut('working');
        finishLocalSignOut();
      }
      await signOutRequest();
      finishLocalSignOut();
      setSigningOut(null);
    } catch {
      setSigningOut('pending');
    } finally {
      signOutInFlight.current = false;
    }
  }, [setUser]);

  const retrySignOut = useCallback(() => {
    if (hasPendingBrowserSignOut()) void signOut();
    else setSigningOut(null); // Another tab already completed the sign-out.
  }, [signOut]);

  const sessionCheck = useRef(0);
  const checkSession = useCallback(() => {
    const request = ++sessionCheck.current;
    if (hasPendingBrowserSignOut()) { void signOut(); return; }
    const generation = sessionGeneration();
    const current = () => request === sessionCheck.current && (!hasPendingBrowserSignOut() && generation === sessionGeneration());
    api<{ user: User | null }>('/auth/me')
      .then(r => {
        if (!current()) return;
        setUnreachable(false);
        // Signed out on the server (password reset, signed out elsewhere): don't keep saved slips on this phone.
        if (!r?.user) clearOfflineCopies();
        setUser(r?.user ?? null);
      })
      .catch(e => {
        if (!current()) return;
        // Only a definite answer (e.g. not signed in) means signed out; no network or a server error (5xx) means "try again".
        const temporary = e instanceof ApiError && (e.status === 0 || e.status >= 500);
        if (!temporary) { clearOfflineCopies(); setUnreachable(false); setUserState(null); return; }
        const last = lastUser();
        // Students keep their saved slips: show them from the offline copy.
        if (site === 'customer' && last?.role === 'STUDENT') { setUnreachable(false); setUserState(last); return; }
        // Someone may still be signed in: wait for the network instead of sending them to the sign-in screen.
        if ((isApp && getToken()) || last) { setUnreachable(true); setUserState(null); return; }
        setUnreachable(false);
        setUserState(null);
      });
  }, [setUser, signOut, site]);

  useEffect(() => {
    checkSession();
    return onSignedOut(() => { clearOfflineCopies(); setUser(null); });
  }, [checkSession, setUser]);

  const refreshSession = useCallback(() => {
    bumpSession();
    setUserState(undefined);
    checkSession();
  }, [checkSession]);

  useEffect(() => {
    if (isApp || site !== 'customer') return;
    const onVisible = () => { if (document.visibilityState === 'visible') checkSession(); };
    const onStorage = (e: StorageEvent) => {
      if (e.key === USER_KEY && storedUserScope(e.oldValue) !== storedUserScope(e.newValue)) refreshSession();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('storage', onStorage);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('storage', onStorage);
    };
  }, [checkSession, refreshSession, site]);

  // Retry by itself when the connection comes back, and every 15 s while waiting.
  useEffect(() => {
    if (!unreachable && signingOut !== 'pending') return;
    const retry = signingOut === 'pending' ? retrySignOut : checkSession;
    const t = window.setInterval(retry, 15_000);
    window.addEventListener('online', retry);
    return () => { window.clearInterval(t); window.removeEventListener('online', retry); };
  }, [unreachable, signingOut, checkSession, retrySignOut]);

  const [page, sub] = useRoute();
  const theme: Theme = site !== 'customer' ? site
    : user?.account_type === 'CUSTOMER' || (!user && (page === 'customer' || (page === 'login' && sub === 'retail'))) ? 'customer'
    : user || page === 'register' || page === 'claim' || (page === 'login' && sub === 'campus') ? 'student' : 'public';
  useTheme(theme);

  let body;
  if (signingOut === 'working') body = <div className="boot"><Loading label={translate("Signing out…")} /></div>;
  else if (signingOut === 'pending') body = <div className="boot unreachable">
    <div className="unreachable-card">
      <Brand />
      <h1>{translate("Sign out is incomplete")}</h1>
      <p>{translate("Check the Wi-Fi or mobile data. This page tries again by itself when the connection is back.")}</p>
      <Button tone="primary" icon="refresh" block onClick={retrySignOut}>{translate("Try again")}</Button>
    </div>
  </div>;
  else if (unreachable && !user) body = <Unreachable onRetry={checkSession} onSignOut={signOut} />;
  else if (user === undefined) body = <div className="boot"><Loading label={translate("Opening Everjoy")} /></div>;
  else if (!user && !isApp && page==='downloads') body=<Downloads site={site}/>;
  else if (!user) body = <Login onSignedIn={u => { selectWorkspace(''); if (u.role !== 'ADMIN' || !window.location.hash.startsWith('#/w/')) window.location.hash = '/'; setUser(u); }} />;
  else if ((site === 'customer') !== (user.role === 'STUDENT') || (site === 'admin' && user.role !== 'ADMIN'))
    body = <div className="boot"><p>This account cannot open this portal.</p><Button onClick={signOut}>Sign out</Button></div>;
  else if (user.must_change_password) body = <div className="forced-wrap"><ChangePassword user={user} forced onDone={setUser} onSignOut={signOut} /></div>;
  else if (user.complete_profile && CompleteProfile) body = <CompleteProfile onDone={checkSession} onSignOut={signOut} />;
  else body = <Dashboard key={site === 'customer' ? userScope(user) : undefined} user={user} onSignOut={signOut} onUser={setUser} onSessionChange={refreshSession} />;

  return <div className="app-root"><Suspense fallback={<div className="boot"><Loading /></div>}><ScreenBoundary>{body}</ScreenBoundary></Suspense><Toasts /></div>;
}

function Unreachable({ onRetry, onSignOut }: { onRetry: () => void; onSignOut: () => void }) {
  const host = serverAddress().replace(/^https?:\/\//, '');
  return (
    <div className="boot unreachable">
      <div className="unreachable-card">
        <Brand />
        <Icon name="alert" size={28} />
        <h1>{translate("Can’t reach the laundry server")}</h1>
        <p>{isApp && host ? translate("Trying {value1}. ", { value1: host }) : ''}{translate("Check the Wi-Fi or mobile data. This page tries again by itself when the connection is back.")}</p>
        <Button tone="primary" icon="refresh" block onClick={onRetry}>{translate("Try again")}</Button>
        <button type="button" className="link-btn" onClick={onSignOut}>{translate("Sign out")}</button>
      </div>
    </div>
  );
}

// Keep the session alive when a single screen fails. Never render stack traces or customer data.
class ScreenBoundary extends Component<{children: ReactNode}, {failed: boolean}> {
  state = {failed:false};
  componentDidCatch(){window.dispatchEvent(new Event('ej-screen-failure'));}
  static getDerivedStateFromError() { return {failed:true}; }
  render() {
    if (!this.state.failed) return this.props.children;
    return <main className="boot unreachable">
      <div className="unreachable-card" role="alert">
        <h1>We couldn’t display this screen</h1>
        <p>If you just submitted an order or payment, check its status before submitting again.</p>
        <button className="btn btn-primary" onClick={()=>window.location.reload()}>Reload</button>
        <a href="#/" onClick={event=>{
          event.preventDefault();
          window.location.hash='/';
          this.setState({failed:false});
        }}>Back to home</a>
      </div>
    </main>;
  }
}

export function mount(screens: Screens) {
  Promise.allSettled([initPlatform(), initializeLanguage()]).then(() => {
    if (isApp) document.documentElement.classList.add('is-app');
    createRoot(document.getElementById('root')!).render(<ScreenBoundary><App {...screens} /></ScreenBoundary>);
  });
}
