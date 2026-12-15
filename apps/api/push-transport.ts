import * as webpush from 'web-push';
import { GoogleAuth } from 'google-auth-library';
import jwt from 'jsonwebtoken';
import { connect } from 'node:http2';

export type Provider = 'web' | 'android' | 'ios';
export function pushOptions() {
  const env = process.env;
  return {
    web: env.PUSH_VAPID_PUBLIC_KEY && env.PUSH_VAPID_PRIVATE_KEY && env.PUSH_VAPID_SUBJECT ? env.PUSH_VAPID_PUBLIC_KEY : '',
    android: !!(env.PUSH_FCM_PROJECT && env.PUSH_FCM_CLIENT_EMAIL && env.PUSH_FCM_PRIVATE_KEY),
    ios: !!(env.PUSH_APNS_TEAM && env.PUSH_APNS_KEY_ID && env.PUSH_APNS_PRIVATE_KEY),
  };
}

let google: GoogleAuth | undefined;
let appleToken: { until: number; value: string } | undefined;
const title = 'Everjoy Laundry';
const body = 'You have a new laundry update.';
const key = (value: string) => value.replaceAll('\\n', '\n');

export async function sendPush(provider: Provider, address: string, auth: string | null, p256dh: string | null, id: string) {
  if (provider === 'web') {
    try {
      await webpush.sendNotification({ endpoint: address, keys: { auth: auth!, p256dh: p256dh! } }, JSON.stringify({ id, title, body }),
        { TTL: 3600, timeout: 8000, vapidDetails: { subject: process.env.PUSH_VAPID_SUBJECT!,
          publicKey: process.env.PUSH_VAPID_PUBLIC_KEY!, privateKey: process.env.PUSH_VAPID_PRIVATE_KEY! } });
      return 'sent';
    } catch (e) {
      if ((e as {statusCode?:number}).statusCode === 404 || (e as {statusCode?:number}).statusCode === 410) return 'expired';
      throw e;
    }
  }
  if (provider === 'android') {
    google ??= new GoogleAuth({
      credentials: { client_email: process.env.PUSH_FCM_CLIENT_EMAIL, private_key: key(process.env.PUSH_FCM_PRIVATE_KEY!) },
      scopes: ['https://www.googleapis.com/auth/firebase.messaging'],
    });
    const token = await google.getAccessToken();
    if (!token) throw new Error('FCM access unavailable');
    const url = 'https://fcm.googleapis.com/v1/projects/' + encodeURIComponent(process.env.PUSH_FCM_PROJECT!) + '/messages:send';
    const response = await fetch(url, { method: 'POST', signal: AbortSignal.timeout(8000),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: { token: address, notification: { title, body }, android: { priority: 'HIGH', ttl: '3600s',
        notification: { tag: id, channel_id: 'laundry-updates' } } } }) });
    if (!response.ok) {
      const detail = await response.json().catch(() => null) as {error?:{details?:{errorCode?:string}[]}} | null;
      if (detail?.error?.details?.some(x => x.errorCode === 'UNREGISTERED')) return 'expired';
      throw new Error('FCM push failed');
    }
    await response.body?.cancel();
    return 'sent';
  }
  if (!appleToken || appleToken.until < Date.now()) {
    appleToken = { until: Date.now() + 45 * 60_000, value: jwt.sign({ iss: process.env.PUSH_APNS_TEAM }, key(process.env.PUSH_APNS_PRIVATE_KEY!),
      { algorithm: 'ES256', keyid: process.env.PUSH_APNS_KEY_ID }) };
  }
  const session = connect(process.env.PUSH_APNS_SANDBOX === '1' ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com');
  return new Promise<'sent'|'expired'>((resolve,reject) => {
    const timer = setTimeout(() => session.destroy(new Error('APNs timeout')), 8000);
    session.once('close', () => clearTimeout(timer));
    session.once('error', reject);
    const request = session.request({ ':method': 'POST', ':path': '/3/device/' + address,
      authorization: 'bearer ' + appleToken!.value, 'apns-topic': 'com.everjoy.lawndry', 'apns-push-type': 'alert',
      'apns-expiration': String(Math.floor(Date.now()/1000)+3600) });
    request.once('error', error => { session.destroy(); reject(error); });
    let status = 0;
    request.once('response', headers => { status = Number(headers[':status']); });
    request.setEncoding('utf8');
    let answer = '';
    request.on('data', data => { answer += data; });
    request.once('end', () => {
      session.close();
      if (status === 200) resolve('sent');
      else if (status === 410 || answer.includes('"Unregistered"')) resolve('expired');
      else reject(new Error('APNs push failed'));
    });
    request.end(JSON.stringify({ aps: { alert: { title, body }, sound: 'default' } }));
  });
}
