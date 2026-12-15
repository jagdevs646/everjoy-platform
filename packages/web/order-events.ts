import { translate } from './i18n';
export function eventLabel(event: string, member = 'student') {
  if (event === 'DROPOFF_SIGNED') return translate('Drop-off confirmed by {member}', { member: translate(member) });
  if (event === 'PICKUP_SIGNED') return translate('Collection confirmed by {member}', { member: translate(member) });
  return translate(({ RECEIVED: 'Received at counter', WASHING: 'Washing started', READY: 'Ready for pickup', DELIVERED: 'Handed over', CANCELLED: 'Cancelled', DELETED: 'Deleted', PAID: 'Payment received', PAYMENT_WAIVED: 'Payment waived', CORRECTED: 'Details corrected',
    DROPOFF_DISPUTED: 'Problem reported at drop-off', DROPOFF_RESET: 'Drop-off needs confirmation again',
    PICKUP_DISPUTED: 'Problem reported at collection', COOLDOWN_OVERRIDE: 'Accepted during cooldown', CARD: 'Basket card updated' } as Record<string, string>)[event] ?? event);
}
