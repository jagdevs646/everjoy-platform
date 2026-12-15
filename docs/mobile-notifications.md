# Laundry notifications

The bell menu offers **Enable phone notifications** when this device and site support a configured transport. The prompt belongs to the browser or operating system. A notification opens the laundry inbox and uses generic wording on the lock screen.

## Website

Set `PUSH_VAPID_PUBLIC_KEY`, `PUSH_VAPID_PRIVATE_KEY`, and `PUSH_VAPID_SUBJECT` in Render. The subject is an HTTPS or mailto contact identifier. Keep the same key pair across deployments to preserve existing subscriptions. Chrome and Firefox use Web Push on supported devices. On iPhone and iPad, install the website to the Home Screen first and open it there before enabling notifications.

## Android

Use a Firebase Android app for the existing package `com.everjoy.lawndry`. Supply its `google-services.json` in `android/app/` at build time and configure `PUSH_FCM_PROJECT`, `PUSH_FCM_CLIENT_EMAIL`, and `PUSH_FCM_PRIVATE_KEY` in Render. Use an identity with Firebase Cloud Messaging send access in the same project as the app configuration. Run `npm run app:apk:release -- --require-push` to check the Firebase configuration before building. Distribute the update signed with the existing Android release key.

## iOS

Enable Push Notifications in the Apple Developer account for `com.everjoy.lawndry`. Configure `PUSH_APNS_TEAM`, `PUSH_APNS_KEY_ID`, and `PUSH_APNS_PRIVATE_KEY` in Render. For a dedicated APNs development deployment, use `PUSH_APNS_SANDBOX=1`. Production uses the Apple production gateway. Build and distribute the signed iOS app with the matching provisioning profile.

## Validation

Sign in as a test account, enable notifications, then background the browser or app. Create a new event for that account through the counter. Verify the operating system presents a notification and tapping it opens the inbox. Test denial, sign-out, and opting out separately. Store provider secrets only in Render settings or the platform's signing workflow.
