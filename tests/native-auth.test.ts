import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { preferences, secure, writes, native } = vi.hoisted(() => ({
  preferences: new Map<string, string>(),
  secure: new Map<string, unknown>(),
  writes: { beforeSet: async () => {} },
  native: { enabled: true },
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => native.enabled, getPlatform: () => native.enabled ? 'android' : 'web' },
}));
vi.mock('@capacitor/preferences', () => ({
  Preferences: {
    get: async ({ key }: { key: string }) => ({ value: preferences.get(key) ?? null }),
    set: async ({ key, value }: { key: string; value: string }) => { preferences.set(key, value); },
    remove: async ({ key }: { key: string }) => { preferences.delete(key); },
  },
}));
vi.mock('@aparajita/capacitor-secure-storage', () => ({
  KeychainAccess: { whenUnlockedThisDeviceOnly: 1 },
  SecureStorage: {
    get: async (key: string) => secure.get(key) ?? null,
    set: async (key: string, value: unknown) => { await writes.beforeSet(); secure.set(key, value); },
    remove: async (key: string) => { secure.delete(key); },
  },
}));
vi.mock('@capacitor/filesystem', () => ({
  Filesystem: { rmdir: async () => {} },
  Directory: { Cache: 'cache' },
}));

const original = 'http://original.test';
const replacement = 'https://replacement.test';
const signedIn = (token: string, deviceToken: string) => Response.json({ user: { id: 1 }, token, deviceToken });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('VITE_API_BASE', original);
  native.enabled = true;
  preferences.clear();
  secure.clear();
  writes.beforeSet = async () => {};
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function start() {
  const platform = await import('../packages/web/platform');
  await platform.initPlatform();
  return { ...platform, ...await import('../packages/web/api') };
}

it('sends credentials only to the active issuer, including while a server switch is saving', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(signedIn('session', 'proof'))
    .mockImplementation(async () => Response.json({ ok: true }));
  vi.stubGlobal('fetch', fetch);
  const { api, setServer } = await start();

  await api('/auth/otp');
  await api('/auth/me');
  expect(fetch).toHaveBeenLastCalledWith(original + '/api/auth/me', expect.objectContaining({
    headers: expect.objectContaining({ Authorization: 'Bearer session', 'x-ej-device': 'proof' }),
    redirect: 'error',
  }));

  const switching = setServer(replacement);
  await api('/auth/me');
  expect(fetch).toHaveBeenLastCalledWith(replacement + '/api/auth/me', expect.objectContaining({
    headers: { 'x-ej': '1', 'x-ej-client': 'app', 'x-ej-customer': '1' },
  }));
  await switching;
  vi.resetModules();
  const restarted = await start();
  expect(restarted.serverAddress()).toBe(replacement);
  expect(restarted.authHeaders()).not.toHaveProperty('x-ej-device');
  expect(restarted.getToken()).toBeNull();
});

it('rejects an older sign-in after switching away and back to the same address', async () => {
  const response = deferred<Response>();
  vi.stubGlobal('fetch', vi.fn().mockReturnValue(response.promise));
  const { api, setServer, authHeaders, getToken } = await start();

  const login = api('/auth/employee/verify');
  const rejected = expect(login).rejects.toMatchObject({ status: 409 });
  await setServer(replacement);
  await setServer(original);
  response.resolve(signedIn('old session', 'old proof'));
  await rejected;
  expect(getToken()).toBeNull();
  expect(authHeaders()).not.toHaveProperty('x-ej-device');
  expect(secure.size).toBe(0);
});

it('rejects a sign-in when another session has started on the same server', async () => {
  const response = deferred<Response>();
  vi.stubGlobal('fetch', vi.fn().mockReturnValueOnce(response.promise)
    .mockResolvedValueOnce(signedIn('new session', 'new proof')));
  const { api, authHeaders } = await start();

  const older = api('/auth/login');
  const rejected = expect(older).rejects.toMatchObject({ status: 409 });
  await api('/auth/login');
  response.resolve(signedIn('old session', 'old proof'));

  await rejected;
  expect(authHeaders()).toMatchObject({ Authorization: 'Bearer new session', 'x-ej-device': 'new proof' });
});

it('invalidates a pending native sign-in as soon as sign-out starts', async () => {
  const loginResponse = deferred<Response>();
  const logoutResponse = deferred<Response>();
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(signedIn('session', 'proof'))
    .mockReturnValueOnce(loginResponse.promise)
    .mockReturnValueOnce(logoutResponse.promise);
  vi.stubGlobal('fetch', fetch);
  const { api, getToken, signOutRequest } = await start();

  await api('/auth/otp');
  const login = api('/auth/login');
  const rejected = expect(login).rejects.toMatchObject({ status: 409 });
  const logout = signOutRequest();
  expect(fetch).toHaveBeenLastCalledWith(original + '/api/auth/logout', expect.objectContaining({
    headers: expect.objectContaining({ Authorization: 'Bearer session' }),
  }));
  loginResponse.resolve(signedIn('late session', 'late proof'));
  await rejected;
  expect(getToken()).toBeNull();

  logoutResponse.resolve(new Response(null, { status: 204 }));
  await logout;
});

it('rejects sign-in completion if a switch occurs during its secure storage write', async () => {
  const writing = deferred<void>();
  const releaseWrite = deferred<void>();
  writes.beforeSet = () => { writing.resolve(); return releaseWrite.promise; };
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(signedIn('session', 'proof')));
  const { api, setServer, authHeaders } = await start();

  const login = api('/auth/otp');
  const rejected = expect(login).rejects.toMatchObject({ status: 409 });
  await writing.promise;
  const switched = setServer(replacement);

  expect(authHeaders()).not.toHaveProperty('Authorization');
  expect(authHeaders()).not.toHaveProperty('x-ej-device');
  releaseWrite.resolve();
  await rejected;
  await switched;
  expect(secure.size).toBe(0);
});

it('restores only credentials that carry the selected server address', async () => {
  secure.set('ej-token', 'unscoped-session');
  secure.set('ej-device', 'unscoped-proof');
  preferences.set('ej-token', 'unscoped-legacy-session');
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(signedIn('session', 'proof')));
  const { api, authHeaders } = await start();
  expect(authHeaders()).not.toHaveProperty('Authorization');
  expect(authHeaders()).not.toHaveProperty('x-ej-device');

  await api('/auth/otp');
  vi.resetModules();
  expect((await start()).authHeaders()).toMatchObject({ Authorization: 'Bearer session', 'x-ej-device': 'proof' });

  vi.resetModules();
  vi.stubEnv('VITE_API_BASE', replacement); // A build update now locks the app to another server.
  preferences.set('ej-server', original);
  const locked = await start();
  expect(locked.serverAddress()).toBe(replacement);
  expect(locked.authHeaders()).not.toHaveProperty('Authorization');
  expect(locked.authHeaders()).not.toHaveProperty('x-ej-device');
});

it('keeps website sign-in on same-origin cookies', async () => {
  native.enabled = false;
  const fetch = vi.fn().mockResolvedValue(Response.json({ user: { id: 1 } }));
  vi.stubGlobal('fetch', fetch);
  const { api } = await start();

  await expect(api('/auth/login')).resolves.toEqual({ user: { id: 1 } });
  expect(fetch).toHaveBeenCalledWith('/api/auth/login', expect.objectContaining({
    credentials: 'same-origin',
    headers: { 'x-ej': '1' },
  }));
  expect(secure.size).toBe(0);
});
