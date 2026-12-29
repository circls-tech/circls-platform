/**
 * A photo cut down to the box it is shown in, as a JPEG data URL; null when
 * it can't be read. sharp works off the main thread, while the card renderer
 * decodes on it, so a 7 MB poster is made small before the renderer sees it.
 */
export async function shrinkPhoto(data: Uint8Array, width: number, height: number): Promise<string | null> {
  try {
    const { default: sharp } = await import('sharp');
    const jpeg = await sharp(data)
      .rotate() // as the camera held it
      .resize(width, height, { fit: 'cover' })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 88 })
      .toBuffer();
    return `data:image/jpeg;base64,${jpeg.toString('base64')}`;
  } catch {
    return null;
  }
}
