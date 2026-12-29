/**
 * The hosts a share image may name. `CONSUMER_HOSTS` (comma-separated) is for
 * a site at another address, such as stage.
 */
const SITE_HOSTS = new Set(
  (process.env.CONSUMER_HOSTS || 'circls.app,www.circls.app,localhost:3003').split(',').map((h) => h.trim()),
);

/**
 * The host to write on a card. Any client can send any `Host`, and each one
 * would be another picture to draw and keep, so an unknown one reads circls.app.
 */
export function cardHost(origin: string): string {
  const { host } = new URL(origin);
  return SITE_HOSTS.has(host) ? host : 'circls.app';
}

/**
 * True when `text` may hold letters or emoji the brand fonts lack. The
 * renderer downloads those as it draws, and leaves gaps, without saying so,
 * when it can't.
 */
export function needsOtherFonts(text: string): boolean {
  // Latin, then the dashes, quotes, bullet, ellipsis and thin space cards use.
  return /[^\u0020-\u00FF\u2013\u2014\u2018\u2019\u201C\u201D\u2022\u2026\u202F]/.test(text);
}
