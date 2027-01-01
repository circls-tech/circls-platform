import { describe, expect, it } from 'vitest';
import { linkify } from './linkify';

const links = (text: string) => linkify(text).flatMap((p) => (p.href ? [p.href] : []));

describe('linkify', () => {
  it('links an address and keeps the text around it', () => {
    const url = 'https://docs.google.com/forms/d/e/1FAIpQLSe9x3_HXC5/viewform?usp=dialog';
    expect(linkify(`Registration Link:\n${url}\n\nCan't wait!`)).toEqual([
      { text: 'Registration Link:\n' },
      { text: url, href: url },
      { text: "\n\nCan't wait!" },
    ]);
  });

  it('leaves text without an address alone', () => {
    expect(linkify('Doors at 11.30, bring shoes')).toEqual([{ text: 'Doors at 11.30, bring shoes' }]);
    expect(linkify('')).toEqual([]);
  });

  it('opens bare www addresses over https', () => {
    expect(linkify('www.circls.app')).toEqual([{ text: 'www.circls.app', href: 'https://www.circls.app/' }]);
  });

  it('leaves sentence punctuation out of the link', () => {
    expect(links('See https://circls.app/a. Or (https://circls.app/b)!')).toEqual([
      'https://circls.app/a',
      'https://circls.app/b',
    ]);
    expect(links('https://en.wikipedia.org/wiki/Goal_(sport)')).toEqual([
      'https://en.wikipedia.org/wiki/Goal_(sport)',
    ]);
  });

  it('separates addresses joined by a comma or a pipe', () => {
    const both = ['https://a.com/x', 'https://b.com/y'];
    expect(links('https://a.com/x,https://b.com/y')).toEqual(both);
    expect(links('https://a.com/x|https://b.com/y')).toEqual(both);
    expect(links('https://a.com,https://b.com')).toEqual(['https://a.com/', 'https://b.com/']);
  });

  it('keeps an address carried inside another one', () => {
    for (const url of ['https://a.com/go?url=https://b.com/y', 'https://a.com/web/2026/https://b.com/']) {
      expect(links(url)).toEqual([url]);
    }
  });

  it('leaves out an ellipsis, a danda, a dash or a zero-width space', () => {
    for (const end of ['…', '।', '–', '—', '\u200B', '\u200Bnext']) {
      expect(links(`https://a.com/x${end}`)).toEqual(['https://a.com/x']);
    }
  });

  it('ends the host where a hostname ends', () => {
    for (const end of ["'s page", '’s page', '👉register', '…', '।', '(form)']) {
      expect(links(`https://circls.app${end}`)).toEqual(['https://circls.app/']);
    }
  });

  it('keeps ports, subdomains and non-Latin hosts', () => {
    expect(links('https://a.com:8080/x https://my_club.b.co.in/y https://पुणे.com')).toEqual([
      'https://a.com:8080/x',
      'https://my_club.b.co.in/y',
      'https://xn--g2bn3eza.com/',
    ]);
  });

  it('never links an address with a decoy host before an @', () => {
    expect(
      links('https://google.com@evil.com/x https://google.com:pw@evil.com https://www.google.com@evil.com/x'),
    ).toEqual([]);
    expect(links('https://a.com/@circls')).toEqual(['https://a.com/@circls']);
  });

  it('never links other schemes or broken addresses', () => {
    expect(links('javascript:alert(1) data:text/html,hi https:// http://localhost www.')).toEqual([]);
  });

  it('loses no text', () => {
    const text = 'a https://x.co/1, b\n(www.y.in) https:// end.';
    expect(linkify(text).map((p) => p.text).join('')).toBe(text);
  });
});
