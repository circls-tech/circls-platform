import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { shrinkPhoto } from './shrink';

const photo = (format: 'png' | 'webp' | 'jpeg') =>
  sharp({ create: { width: 2000, height: 1500, channels: 4, background: '#ff0000' } }).toFormat(format).toBuffer();

describe('shrinkPhoto', () => {
  it.each(['png', 'webp', 'jpeg'] as const)('makes a %s the size of its box, as a JPEG', async (format) => {
    const url = await shrinkPhoto(await photo(format), 480, 630);
    const meta = await sharp(Buffer.from(url!.split(',')[1]!, 'base64')).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(['jpeg', 480, 630]);
  });

  it('gives null for something that is not a picture', async () => {
    expect(await shrinkPhoto(Buffer.from('<html>'), 480, 630)).toBeNull();
  });
});
