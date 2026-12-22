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

  it('never links other schemes or broken addresses', () => {
    expect(links('javascript:alert(1) data:text/html,hi https:// http://localhost www.')).toEqual([]);
  });

  it('loses no text', () => {
    const text = 'a https://x.co/1, b\n(www.y.in) https:// end.';
    expect(linkify(text).map((p) => p.text).join('')).toBe(text);
  });
});
