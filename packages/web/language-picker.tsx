import { useState } from 'react';
import { languages, setLanguage, translate, useLanguage } from './i18n';

export function LanguagePicker() {
  const current = useLanguage();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function change(value: string) {
    setBusy(true);
    setFailed(false);
    try { await setLanguage(value); }
    catch { setFailed(true); }
    finally { setBusy(false); }
  }

  return <div>
    <label className="locale-switch" title={languages[current as keyof typeof languages].name}>
      <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.65" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><ellipse cx="12" cy="12" rx="4.3" ry="9.5"/><path d="M2.5 12h19"/></svg>
      <b aria-hidden="true">{current.toUpperCase()}</b>
      <svg width="11" height="7" viewBox="0 0 12 7" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M1 1l5 5 5-5"/></svg>
      <select aria-label={translate('Language')} value={current} disabled={busy} onChange={event => void change(event.target.value)}>
        {Object.entries(languages).map(([code, choice]) => <option key={code} value={code} lang={code} dir={choice.direction}>
          {choice.name}
        </option>)}
      </select>
    </label>
    {failed && <p role="alert" className="small">{translate('Could not load the selected language. Please try again.')}</p>}
  </div>;
}
