import { useEffect } from 'react';
import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { PushNotifications } from '@capacitor/push-notifications';
import { api } from './api';
import { translate } from './i18n';
import { go, useAction, useLoad } from './lib';
import { isApp, platformName } from './platform';
import { Button } from './ui';

type PhoneOptions = { web: string; android: boolean; ios: boolean; enabled: boolean };
const native = isApp && (platformName === 'android' || platformName === 'ios') && Capacitor.isPluginAvailable('PushNotifications');
const web = !isApp && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

async function registerNative() {
  const permission = await PushNotifications.requestPermissions();
  if (permission.receive !== 'granted') throw new Error(translate("Allow notifications in your phone settings."));
  if (platformName === 'android') {
    await PushNotifications.createChannel({ id:'laundry-updates', name:translate("Laundry updates"), importance:4, visibility:0 });
  }
  let success: PluginListenerHandle | undefined, failure: PluginListenerHandle | undefined;
  let timer: number | undefined;
  try {
    const token = await new Promise<string>((resolve,reject) => {
      const setup = async () => {
        success = await PushNotifications.addListener('registration', result => resolve(result.value));
        failure = await PushNotifications.addListener('registrationError', () => reject(new Error(translate("Phone notifications could not be enabled."))));
        timer = window.setTimeout(() => reject(new Error(translate("Phone notifications could not be enabled."))), 12000);
        await PushNotifications.register();
      };
      void setup().catch(reject);
    });
    await api('/me/push',{method:'PUT',body:{provider:platformName,address:token}});
  } finally {
    window.clearTimeout(timer);
    await success?.remove();
    await failure?.remove();
  }
}

async function registerWeb(key: string) {
  if (await Notification.requestPermission() !== 'granted') throw new Error(translate("Allow notifications in your phone settings."));
  await navigator.serviceWorker.register('/push-sw.js');
  const registration = await navigator.serviceWorker.ready;
  const raw = atob(key.replaceAll('-','+').replaceAll('_','/'));
  const applicationServerKey = Uint8Array.from(raw, character => character.charCodeAt(0));
  const subscription = await registration.pushManager.getSubscription() ??
    await registration.pushManager.subscribe({ userVisibleOnly:true,applicationServerKey });
  const json = subscription.toJSON();
  await api('/me/push',{method:'PUT',body:{provider:'web',address:subscription.endpoint,auth:json.keys?.auth,p256dh:json.keys?.p256dh}});
}

export function usePhoneNotificationActions() {
  useEffect(() => {
    if (!native) return;
    const handle = PushNotifications.addListener('pushNotificationActionPerformed', () => go('inbox'));
    return () => { void handle.then(h => h.remove()); };
  },[]);
}

export function PhoneNotificationSetting() {
  const options = useLoad(() => api<PhoneOptions>('/me/push'), []);
  const action = useAction();
  const data = options.data;
  const available = !!data && ((web && data.web) || (native && (platformName === 'android' ? data.android : data.ios)));
  if (!available || !data) return null;
  return <div className="phone-notification-setting">
    <Button type="button" size="sm" icon="bell" busy={action.busy} onClick={() => action.run(async () => {
      if (data.enabled) {
        await api('/me/push', { method:'DELETE' });
        if (web) {
          const registration = await navigator.serviceWorker.getRegistration();
          const subscription = await registration?.pushManager.getSubscription();
          await subscription?.unsubscribe();
        }
      } else if (native) await registerNative();
      else await registerWeb(data.web);
      await options.reload();
    })}>{data.enabled ? translate("Turn off phone notifications") : translate("Enable phone notifications")}</Button>
  </div>;
}
