import { describe, expect, it } from 'vitest';
import { isWholeNumber } from './phone_match.js';

describe('isWholeNumber', () => {
  it('takes a whole number however it is written', () => {
    for (const typed of ['+91 90000 22222', '9190000-22222', '00919000022222', '90000 22222', '090000 22222']) {
      expect(isWholeNumber(typed, '+919000022222')).toBe(true);
    }
    expect(isWholeNumber('(555) 555-0103', '+15555550103')).toBe(true);
    expect(isWholeNumber('050 123 4567', '+971501234567')).toBe(true);
  });

  it('never takes part of one, or another country’s', () => {
    for (const typed of ['', '000022222', '22222', '9000022', '1 90000 22222', '+90000 22222', '+1 90000 22222']) {
      expect(isWholeNumber(typed, '+919000022222')).toBe(false);
    }
  });
});
