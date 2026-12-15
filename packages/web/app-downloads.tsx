import {Icon} from './ui';
import {isApp} from './platform';
import {translate} from './i18n';
import './styles/app-downloads.css';

export const customerApk = '/downloads/Everjoy-Customer.apk';

export function AppDownloads({portal}:{portal:'admin'|'staff'|'customer'}) {
  if (isApp) return null;
  const labels = portal === 'admin' ? ['Admin','Staff','Customer'] : [portal === 'staff' ? 'Staff' : 'Customer'];
  return <section className="apk-links" aria-label="Android downloads">
    <strong>{translate('Android apps')}</strong>
    <div>{labels.map(label=><a key={label} download href={'/downloads/Everjoy-'+label+'.apk'} aria-label={'Download Everjoy '+label+' for Android'}>
      <Icon name="download" size={17}/>{label}
    </a>)}</div>
  </section>;
}
