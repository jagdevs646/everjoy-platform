import { HttpError } from './util.js';

// Optional first-party relay contract. Do not put codes or credentials in the URL or logs.
export function smsUsable(): boolean {
  try {
    const url = new URL(process.env.SMS_RELAY_URL || '');
    return url.protocol === 'https:' && !url.username && !url.password && !!process.env.SMS_RELAY_TOKEN;
  } catch { return false; }
}

export async function sendSms(mobile: string, code: string): Promise<void> {
  if (!smsUsable()) throw new HttpError(503, 'SMS is unavailable. Use your password or contact your laundry office.');
  try {
    const response = await fetch(process.env.SMS_RELAY_URL!, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
      headers: {Authorization: 'Bearer ' + process.env.SMS_RELAY_TOKEN, 'Content-Type': 'application/json'},
      body: JSON.stringify({mobile, code}),
    });
    if (!response.ok) throw new Error();
  } catch {
    throw new HttpError(502, 'The message could not be delivered. Please try again later.');
  }
}
