import {Icon, Brand} from './ui';
import {isApp} from './platform';
import './styles/app-downloads.css';

export function GetApps(){
  return isApp ? null : <a className="get-apps" href="#/downloads"><Icon name="download" size={17}/>Get Apps</a>;
}

export function Downloads({site}:{site:'customer'|'staff'|'admin'}) {
  const labels = site === 'admin' ? ['Admin','Staff','Customer'] : [site === 'staff' ? 'Staff' : 'Customer'];
  return <main className="apk-page">
    <Brand/>
    <section>
      <a href={site==='customer'?'#/login':'#/'}><Icon name="back" size={16}/>Back to sign in</a>
      <h1>Android apps</h1>
      <p>Download the APK for your Android phone. On iPhone, use Everjoy in Safari.</p>
      {labels.map(label=><a className="apk-item" key={label} download href={'/downloads/Everjoy-'+label+'.apk'}>
        <strong>Everjoy {label}</strong><span><Icon name="download" size={17}/>Download APK</span>
      </a>)}
    </section>
  </main>;
}
