import { afterEach, expect, it, vi } from 'vitest';
import { sendMail } from '../apps/api/mail.js';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const invitation = { to: 'student@example.test', subject: 'Activate your Everjoy Laundry account', text: 'Use your one-time claim code.' };

it('fails closed in production without a verified sender configured', async () => {
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('BREVO_API_KEY', 'fixture');
  vi.stubEnv('MAIL_FROM', '');
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  await expect(sendMail(invitation)).rejects.toThrow('Email is not set up');
  expect(fetch).not.toHaveBeenCalled();
});

it('uses one private recipient and keeps provider response text out of logs', async () => {
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('BREVO_API_KEY', 'fixture');
  vi.stubEnv('MAIL_FROM', 'office@example.test');
  vi.stubEnv('MAIL_FROM_NAME', 'Everjoy Laundry');
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response(null, { status: 201 }))
    .mockResolvedValueOnce(new Response(invitation.to, { status: 429 }));
  vi.stubGlobal('fetch', fetch);
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  await sendMail(invitation);
  const [url, options] = fetch.mock.calls[0];
  expect(url).toBe('https://api.brevo.com/v3/smtp/email');
  expect(JSON.parse(String(options?.body))).toEqual({
    sender: { email: 'office@example.test', name: 'Everjoy Laundry' },
    to: [{ email: invitation.to }], subject: invitation.subject, textContent: invitation.text,
  });
  await expect(sendMail(invitation)).rejects.toThrow('Could not send the email');
  expect(error).toHaveBeenCalledExactlyOnceWith('Brevo send failed (HTTP 429)');
});
