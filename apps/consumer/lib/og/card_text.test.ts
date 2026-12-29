import { describe, expect, it } from 'vitest';
import { cardHost, needsOtherFonts } from './card_text';

describe('cardHost', () => {
  it('names a known site, and circls.app for any other host', () => {
    expect(cardHost('https://www.circls.app')).toBe('www.circls.app');
    expect(cardHost('http://localhost:3003')).toBe('localhost:3003');
    expect(cardHost('https://made-up.example')).toBe('circls.app');
    expect(cardHost('https://x1.circls.app')).toBe('circls.app');
  });
});

describe('needsOtherFonts', () => {
  it('is false for what the brand fonts can write', () => {
    expect(needsOtherFonts('Café Run – Sat, 7 Nov at 6:30\u202Fpm · “Finals”…')).toBe(false);
  });

  it('is true for other scripts and emoji', () => {
    for (const text of ['रविवार दौड़', 'ஓட்டம்', 'Sunday Smash 🏸']) expect(needsOtherFonts(text)).toBe(true);
  });
});
