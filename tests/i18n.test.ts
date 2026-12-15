import { expect, it } from 'vitest';
import hindi from '../packages/web/locales/hi.json';
import kannada from '../packages/web/locales/kn.json';
import marathi from '../packages/web/locales/mr.json';
import tamil from '../packages/web/locales/ta.json';
import telugu from '../packages/web/locales/te.json';
import { languages, translate } from '../packages/web/i18n.js';

it.each([
  ['hi', hindi, /[\u0900-\u097f]/],
  ['kn', kannada, /[\u0c80-\u0cff]/],
  ['te', telugu, /[\u0c00-\u0c7f]/],
  ['mr', marathi, /[\u0900-\u097f]/],
  ['ta', tamil, /[\u0b80-\u0bff]/],
] as const)('uses the correct script and retains named substitutions in %s', (code, messages, script) => {
  const placeholders = (message: string) => [...message.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
  expect(languages[code].name).toMatch(script);
  for (const label of ['Language', 'Sign in', 'Invoice', 'Profile', 'Allow notifications in your phone settings.',
    'Phone notifications could not be enabled.', 'Camera unavailable. Open your device camera or choose a photo from the gallery.'] as const) {
    expect(messages[label]).toMatch(script);
  }
  for (const [source, translated] of Object.entries(messages)) {
    expect(placeholders(translated), source).toEqual(placeholders(source));
  }
});

it('uses the source message when a translation is unavailable', () => {
  expect(translate('Card {card}', { card: 'EJ-0084' })).toBe('Card EJ-0084');
});
