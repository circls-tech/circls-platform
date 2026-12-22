export type TextPart = { text: string; href?: string };

// Only http(s) and bare www. addresses: anything else (javascript:, data:)
// stays plain text.
const URL_RE = new RegExp(
  [
    String.raw`(?:https?:\/\/|\b(?=www\.))`,
    // Not `https://google.com@evil.com`, which opens evil.com.
    String.raw`(?![^\s\/?#]*@)`,
    // The host stops at anything a hostname can't hold, so "circls.app's"
    // links circls.app.
    String.raw`(?:[\p{L}\p{N}\p{M}_-]+\.)+[\p{L}\p{N}\p{M}-]+(?::\d+)?`,
    // The rest runs to a space, a quote or the next address in a list. An
    // address inside this one (`?url=https://…`) is part of it.
    String.raw`(?:[\/?#](?:(?![,;|]+(?:https?:\/\/|www\.))[^\s<>"“”\u200B\u2060])*)?`,
  ].join(''),
  'giu',
);

/** Drop punctuation that ends the sentence rather than the address. */
function trimUrl(raw: string): string {
  let url = raw;
  for (;;) {
    const last = url.at(-1);
    if (last === undefined) return url;
    if (/[.,!?;:'’*|…।–—]/.test(last)) {
      url = url.slice(0, -1);
      continue;
    }
    // Keep a bracket the address itself opened, e.g. /wiki/Goal_(sport).
    const open = last === ')' ? '(' : last === ']' ? '[' : null;
    if (open && url.split(last).length > url.split(open).length) {
      url = url.slice(0, -1);
      continue;
    }
    return url;
  }
}

function toHref(url: string): string | null {
  try {
    return new URL(/^www\./i.test(url) ? `https://${url}` : url).href;
  } catch {
    return null;
  }
}

/** Split free text into plain and link parts; joined, they equal the input. */
export function linkify(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let end = 0;
  for (const match of text.matchAll(URL_RE)) {
    const url = trimUrl(match[0]);
    const href = toHref(url);
    if (!href) continue;
    if (match.index > end) parts.push({ text: text.slice(end, match.index) });
    parts.push({ text: url, href });
    end = match.index + url.length;
  }
  if (end < text.length) parts.push({ text: text.slice(end) });
  return parts;
}
