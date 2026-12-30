/** Two-digit country calling codes. Besides these and 1 and 7, codes have three digits (ITU-T E.164). */
const TWO_DIGIT_CODES = new Set(
  '20 27 30 31 32 33 34 36 39 40 41 43 44 45 46 47 48 49 51 52 53 54 55 56 57 58 60 61 62 63 64 65 66 81 82 84 86 90 91 92 93 94 95 98'.split(' '),
);

/** An E.164 number's digits after its country code: "+919000022222" → "9000022222". */
function nationalDigits(e164: string): string {
  const d = e164.replace(/\D/g, '');
  if (d[0] === '1' || d[0] === '7') return d.slice(1);
  return d.slice(TWO_DIGIT_CODES.has(d.slice(0, 2)) ? 2 : 3);
}

/**
 * Whether `typed` is the whole of `e164`, however it was written: with the
 * country code ("+91 90000 22222", "0091…", "9190000…") or as dialled at home
 * ("90000 22222", "090000 22222"). Part of a number never matches.
 */
export function isWholeNumber(typed: string, e164: string): boolean {
  const digits = typed.replace(/\D/g, '');
  const full = e164.replace(/\D/g, '');
  if (!digits || !full) return false;
  if (typed.trim().startsWith('+')) return digits === full;
  return digits === full || digits === `00${full}` || digits.replace(/^0/, '') === nationalDigits(e164);
}
