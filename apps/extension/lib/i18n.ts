/** Chrome built-in i18n (public/_locales). English only in v1. Keys are typed by WXT from messages.json. */
export type MessageKey = Parameters<typeof browser.i18n.getMessage>[0];

export function t(key: MessageKey): string {
  return browser.i18n.getMessage(key) || key;
}
