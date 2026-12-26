// Run separately from the API on an approved host. No provider or credentials required for console alerts.
import { setTimeout as wait } from 'node:timers/promises';

const base = new URL(process.env.EVERJOY_MONITOR_URL || 'http://127.0.0.1:3001');
if (base.username || base.password || (base.protocol !== 'https:' &&
    !(base.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(base.hostname))))
  throw Error('Use HTTPS or a loopback server for monitoring.');
const target = new URL('/api/ready',base);
const hook = process.env.EVERJOY_ALERT_WEBHOOK;
if (hook && new URL(hook).protocol !== 'https:') throw Error('Use an HTTPS alert webhook.');

async function healthy() {
  try {
    const res = await fetch(target,{redirect:'error',signal:AbortSignal.timeout(15000)});
    return res.ok && (await res.json()).ok === true;
  } catch { return false; }
}

async function alert(status) {
  const text = 'Everjoy ' + target.host + ' ' + status;
  console.log(new Date().toISOString(),text);
  if (!hook) return true;
  try {
    const response = await fetch(hook,{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
      headers:{'content-type':'application/json'},body:JSON.stringify({text})});
    await response.body?.cancel();
    if (response.ok) return true;
  } catch { /* The webhook URL can contain secrets. */ }
  console.error('Alert delivery failed. Will retry on the next check.');
  return false;
}

let down = false, misses = 0;
for (;;) {
  misses = await healthy() ? 0 : misses+1;
  if (!down && misses >= 2) down = await alert('is unavailable');
  if (down && misses === 0 && await alert('has recovered')) down = false;
  await wait(60000);
}
