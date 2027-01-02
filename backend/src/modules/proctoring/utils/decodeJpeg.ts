/** Returns the picture, or null when it is missing or is not a JPEG. */
export function decodeJpeg(base64?: string): Buffer | null {
  if (!base64) return null;
  const bytes = Buffer.from(base64, 'base64');
  const isJpeg = bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  return isJpeg ? bytes : null;
}
