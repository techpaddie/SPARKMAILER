const MAX_QR_BYTES = 1_500_000;
const DATA_URL_RE = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i;

function hasImageMagic(buf: Buffer, mime: string): boolean {
  if (mime === 'image/png') {
    return buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  }
  if (mime === 'image/jpeg') {
    return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (mime === 'image/gif') {
    return buf.length >= 6 && buf.subarray(0, 3).toString('ascii') === 'GIF';
  }
  if (mime === 'image/webp') {
    return buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP';
  }
  return false;
}

export function parseWalletQrDataUrl(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw Object.assign(new Error('Upload a QR code image'), { status: 400 });
  }
  const match = DATA_URL_RE.exec(value.trim());
  if (!match) {
    throw Object.assign(new Error('QR code must be a PNG, JPEG, WEBP, or GIF image'), { status: 400 });
  }
  const mime = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
  const buffer = Buffer.from(match[2].replace(/\s/g, ''), 'base64');
  if (buffer.length < 32) {
    throw Object.assign(new Error('QR code image is too small'), { status: 400 });
  }
  if (buffer.length > MAX_QR_BYTES) {
    throw Object.assign(new Error('QR code image must be 1.5 MB or smaller'), { status: 400 });
  }
  if (!hasImageMagic(buffer, mime)) {
    throw Object.assign(new Error('QR code file is not a valid image'), { status: 400 });
  }
  return `data:${mime};base64,${buffer.toString('base64')}`;
}
