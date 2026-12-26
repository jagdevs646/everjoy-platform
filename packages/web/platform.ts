import { clearPositions } from './scroll';
/**
 * Website vs Android/iOS app. The same React code runs in both.
 *
 * Website: served by the Everjoy server itself, calls '/api' on the same origin and
 * uses the httpOnly session cookie.
 * App: screens are bundled inside the APK/IPA and served from the Capacitor local
 * origin, so it calls the server at an absolute address and sends a bearer token.
 * The token lives in the iOS Keychain (this device only, never iCloud) / Android
 * Keystore-encrypted storage, not in plain preferences, so it never lands in backups.
 */
import { Capacitor } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';
import { KeychainAccess, SecureStorage } from '@aparajita/capacitor-secure-storage';

export const isApp = Capacitor.isNativePlatform();
export const platformName = Capacitor.getPlatform();   // 'web' | 'android' | 'ios'

/** Build-time default from .env.app (VITE_API_BASE). */
const BUILT_IN_SERVER = normaliseServer(String(import.meta.env.VITE_API_BASE ?? ''));

/**
 * Only a test build made for a laptop server (plain http:// in .env.app) lets people change the
 * server on the sign-in screen. Any other build, including one made without .env.app, is locked,
 * so nobody can point a phone at a look-alike server to collect passwords.
 */
export const canChangeServer = BUILT_IN_SERVER.startsWith('http://');

let server = BUILT_IN_SERVER;
/** Bumped whenever a new session starts or ends; a 401 from an older session must not sign out a newer one. */
let generation = 0;

// Unscoped keys from older builds cannot be attributed to a server and are never restored.
const CREDENTIALS_KEY = 'ej-server-credentials';
type Credentials = { server: string; token: string | null; deviceToken: string | null };
let credentials: Credentials | null = null;
let pendingStorage = Promise.resolve();

/** Load the saved server address and token before the first render. No-op on the website. */
export async function initPlatform() {
  if (!isApp) return;
  const saved = (await Preferences.get({ key: 'ej-server' })).value;
  if (saved && canChangeServer) server = saved;
  else if (saved) await Preferences.remove({ key: 'ej-server' });   // a production build drops any old override
  credentials = null;
  try {
    const saved = await SecureStorage.get(CREDENTIALS_KEY, false, false) as Partial<Credentials> | null;
    if (server && saved?.server === server) {
      credentials = {
        server,
        token: typeof saved.token === 'string' ? saved.token : null,
        deviceToken: typeof saved.deviceToken === 'string' ? saved.deviceToken : null,
      };
    }
  } catch { /* no readable native credentials */ }
  if (!getToken()) clearOfflineCopies();
  await Promise.allSettled([
    Preferences.remove({ key: 'ej-token' }),
    SecureStorage.remove('ej-token', false),
    SecureStorage.remove('ej-device', false),
  ]);
  clearExportsFolder();
}

export function normaliseServer(input: string) {
  let u = input.trim();
  if (!u) return '';
  if (!/^https?:\/\//i.test(u)) u = `https://${u}`;
  return u.replace(/\/+$/, '').replace(/\/api$/i, '');
}

export const serverAddress = () => server;
export const builtInServer = () => BUILT_IN_SERVER;
/** Full URL for an API path: relative on the website, absolute in the app. */
export const apiUrl = (path: string) => `${isApp ? server : ''}/api${path}`;
const credentialsForServer = () => credentials?.server === server ? credentials : null;
export const getToken = () => credentialsForServer()?.token ?? null;
export const sessionGeneration = () => generation;
/** Mark that a new session started (website cookie or app token), so stale 401s are ignored. */
export const bumpSession = () => { generation++; clearPositions(); };

// Serialize writes so an older native storage operation cannot undo a later sign-in or clear.
function queueStorage(write: () => Promise<unknown>) {
  const saved = pendingStorage.then(write);
  pendingStorage = saved.then(() => {}, () => {});
  return saved;
}

/** Update both credentials in memory before waiting for the native bridge. */
export function setCredentials(token: string | null | undefined, deviceToken?: string | null) {
  bumpSession();
  if (!isApp) return Promise.resolve();
  const previous = credentialsForServer();
  const next = {
    server,
    token: token === undefined ? previous?.token ?? null : token,
    deviceToken: deviceToken === undefined ? previous?.deviceToken ?? null : deviceToken,
  };
  credentials = next.token || next.deviceToken ? next : null;
  return queueStorage(() => next.token || next.deviceToken
    ? SecureStorage.set(CREDENTIALS_KEY, next, false, false, KeychainAccess.whenUnlockedThisDeviceOnly)
    : SecureStorage.remove(CREDENTIALS_KEY, false)
  ).catch(() => { /* storage unavailable: keep credentials in memory only */ });
}

/** Switch a test build to another server. Signs out and forgets offline copies from the old server. */
export async function setServer(url: string) {
  if (!canChangeServer) throw new Error('This app is locked to the official laundry server.');
  const next = normaliseServer(url);
  void setCredentials(null, null);
  server = next;
  selectWorkspace('');
  clearOfflineCopies();
  await queueStorage(() => Preferences.set({ key: 'ej-server', value: next }));
}

/** Remove saved slips and the remembered user (they belong to one server and one session). */
export function clearOfflineCopies() {
  // Invalidate pending writes even when the shell detects sign-out without a token change.
  bumpSession();
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && (k.startsWith('ej-home-') || k === 'ej-last-user')) localStorage.removeItem(k);
    }
  } catch { /* storage blocked */ }
}

/** Shared Excel/backup files are written here and cleared on start, before each export and on sign-out. */
export const EXPORTS_DIR = 'everjoy-exports';
export function clearExportsFolder() {
  if (!isApp) return;
  import('@capacitor/filesystem').then(({ Filesystem, Directory }) =>
    Filesystem.rmdir({ path: EXPORTS_DIR, directory: Directory.Cache, recursive: true }).catch(() => {})).catch(() => {});
}

// A selection is local to this tab. The server independently checks every request.
export function selectedWorkspace(): string {
  try { return sessionStorage.getItem('ej-workspace') || ''; } catch { return ''; }
}
export function selectWorkspace(id: string) {
  try {
    if (id) sessionStorage.setItem('ej-workspace', id);
    else sessionStorage.removeItem('ej-workspace');
  } catch { /* private mode */ }
}
/** Headers that identify the caller: CSRF header always; in the app also the client marker and bearer token. */
export function authHeaders(): Record<string, string> {
  const h: Record<string, string> = { 'x-ej': '1' };
  const workspace = selectedWorkspace();
  if (workspace) h['x-ej-workspace'] = workspace;
  if (isApp) {
    h['x-ej-client'] = 'app';
    h['x-ej-customer'] = '1';
    const { token, deviceToken } = credentialsForServer() ?? {};
    if (token) h.Authorization = `Bearer ${token}`;
    if (deviceToken) h['x-ej-device'] = deviceToken;
  }
  return h;
}

/** Check a server address answers like an Everjoy server before saving it. */
export async function probeServer(url: string) {
  const base = normaliseServer(url);
  if (!base) throw new Error('Enter the server address.');
  let res: Response;
  try {
    res = await fetch(`${base}/api/health`, { headers: { 'x-ej-client': 'app' } });
  } catch {
    throw new Error(`Could not reach ${base}. Check the address and that this phone has internet (or is on the same Wi-Fi).`);
  }
  const body = await res.json().catch(() => null);
  if (!res.ok || !body?.ok) throw new Error(`${base} is not an Everjoy Laundry server.`);
  return base;
}
