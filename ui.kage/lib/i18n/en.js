// Spanish → English for the whole interface. The key is the exact Spanish text passed to t() (see
// lib/i18n.js); the value keeps the same {placeholders}. tools/check-i18n.mjs finds missing or
// mismatched entries.

import { APP } from './en-app';
import { TV } from './en-tv';
import { SETTINGS } from './en-settings';
import { DATA } from './en-data';

export const EN = { ...DATA, ...APP, ...TV, ...SETTINGS };
export { EN_SERVER } from './en-server';
