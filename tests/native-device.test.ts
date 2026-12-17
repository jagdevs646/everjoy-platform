import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { secure, preferences } = vi.hoisted(() => ({
  secure: new Map<string, unknown>(),
  preferences: new Map<string, string>(),
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android' },
}));
vi.mock('@capacitor/preferences', () => ({
  Preferences: {
    get: async ({ key }: { key: string }) => ({ value: preferences.get(key) ?? null }),
    set: async ({ key, value }: { key: string; value: string }) => { preferences.set(key, value); },
    remove: async ({ key }: { key: string }) => { preferences.delete(key); },
  },
}));
vi.mock('@aparajita/capacitor-secure-storage', () => ({
  KeychainAccess: { whenUnlockedThisDeviceOnly: 'device' },
  SecureStorage: {
    get: async (key: string) => secure.get(key) ?? null,
    set: async (key: string, value: unknown) => { secure.set(key, value); },
    remove: async (key: string) => secure.delete(key),
  },
}));
vi.mock('@capacitor/filesystem', () => ({
  Directory: { Cache: 'CACHE' },
  Filesystem: { rmdir: async () => {} },
}));

const original = 'http://original.test';
const next = 'https://next.test';
const signedIn = () => Response.json({ user: { id: 1 }, token: 'session', deviceToken: 'proof' });

async function startApp() {
  vi.resetModules();
  const platform = await import('../packages/web/platform');
  const client = await import('../packages/web/api');
  await platform.initPlatform();
  return { ...platform, ...client };
}

beforeEach(() => {
  secure.clear();
  preferences.clear();
  vi.stubEnv('VITE_API_BASE', original);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('restores a proof for its issuer and drops it when changing servers', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(signedIn());
  vi.stubGlobal('fetch', fetch);
  await (await startApp()).api('/auth/otp', { body: {} });
  const app = await startApp();
  expect(app.authHeaders()['x-ej-device']).toBe('proof');
  await app.setServer(next);

  fetch.mockResolvedValueOnce(Response.json({}));
  await (await startApp()).api('/auth/me');
  expect(fetch).toHaveBeenLastCalledWith(next + '/api/auth/me', expect.objectContaining({
    headers: expect.not.objectContaining({ 'x-ej-device': expect.anything() }),
    redirect: 'error',
  }));
  expect(secure.has('ej-device')).toBe(false);
});

it('discards old unscoped proofs and ignores a scoped proof if the configured issuer changes', async () => {
  secure.set('ej-device', 'old-proof');
  expect((await startApp()).authHeaders()['x-ej-device']).toBeUndefined();
  expect(secure.has('ej-device')).toBe(false);

  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(signedIn()));
  await (await startApp()).api('/auth/otp', { body: {} });
  vi.stubEnv('VITE_API_BASE', next);
  expect((await startApp()).authHeaders()['x-ej-device']).toBeUndefined();
});

it('clears the remembered device during local sign-out even when logout is offline', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(signedIn()).mockRejectedValueOnce(new Error('offline'));
  vi.stubGlobal('fetch', fetch);
  const app = await startApp();
  await app.api('/auth/otp', { body: {} });
  const logout = app.signOutRequest();
  expect(app.authHeaders()['x-ej-device']).toBeUndefined();
  await logout;
  expect((await startApp()).authHeaders()['x-ej-device']).toBeUndefined();
});

it('ignores credentials from a verification reply that arrives after switching servers', async () => {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  vi.stubGlobal('fetch', vi.fn().mockReturnValueOnce(promise));
  const app = await startApp();
  const verification = app.api('/auth/otp', { body: {} });
  await app.setServer(next);
  resolve(signedIn());
  await expect(verification).rejects.toMatchObject({ status: 409 });
  expect(app.authHeaders()['x-ej-device']).toBeUndefined();
  expect(app.getToken()).toBeNull();
  expect(secure.has('ej-device')).toBe(false);
});
