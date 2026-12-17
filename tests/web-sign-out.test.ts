import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it('keeps browser sign-out pending across reloads until logout returns 204', async () => {
  let cookie = '';
  vi.stubGlobal('document', {
    get cookie() { return cookie; },
    set cookie(value: string) { cookie = value.includes('Max-Age=0') ? '' : value.split(';')[0]; },
  });
  vi.stubGlobal('location', { protocol: 'https:' });
  const fetch = vi.fn()
    .mockRejectedValueOnce(new TypeError('offline'))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetch);

  const original = await import('../packages/web/api');
  expect(original.hasPendingBrowserSignOut()).toBe(false);
  await expect(original.signOutRequest()).rejects.toMatchObject({ status: 0 });
  expect(fetch).toHaveBeenCalledWith('/api/auth/logout', expect.objectContaining({
    method: 'POST', credentials: 'same-origin', headers: { 'x-ej': '1' },
  }));

  vi.resetModules();
  const reloaded = await import('../packages/web/api');
  expect(reloaded.hasPendingBrowserSignOut()).toBe(true);
  await expect(reloaded.signOutRequest()).rejects.toMatchObject({ status: 503 });
  expect(reloaded.hasPendingBrowserSignOut()).toBe(true);
  await expect(reloaded.signOutRequest()).rejects.toMatchObject({ status: 200 });
  expect(reloaded.hasPendingBrowserSignOut()).toBe(true);
  await reloaded.signOutRequest();
  expect(reloaded.hasPendingBrowserSignOut()).toBe(false);
});
