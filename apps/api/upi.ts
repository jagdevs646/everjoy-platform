import { readFileRecord } from './file-records.js';
import { PNG } from 'pngjs';
import decodeQr from 'jsqr';
import { upiIdFromText } from '../../packages/shared/upi.js';

// Uploaded names are unique. Cache the result per workspace and image until it is replaced.
const recipients = new Map<string, string>();
const maxPixels = 4_000_000;

function canDecodePng(bytes: Buffer) {
  // Signature (8 bytes) followed by a complete IHDR (12 bytes of framing + 13 of data).
  if (bytes.length < 33 || bytes.readUInt32BE(8) !== 13 ||
      bytes.readUInt32BE(12) !== 0x49484452 || bytes[28] !== 0) return false;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (width === 0 || height === 0 || width * height > maxPixels) return false;

  // pngjs 5 replaces its metadata on a later IHDR. Walk chunk boundaries so it
  // can only use the checked header. With no interlace, pngjs caps inflation at
  // the scanline size times height (at most 8 bytes per pixel plus one per row).
  for (let offset = 33; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.readUInt32BE(offset + 4);
    const next = offset + 12 + length;
    if (next > bytes.length || type === 0x49484452) return false; // IHDR
    if (type === 0x49454e44) return length === 0 && next === bytes.length; // IEND
    offset = next;
  }
  return false;
}

export async function upiRecipientFromPng(workspace: number, name: string) {
  const key = workspace + '/' + name;
  const cached = recipients.get(key);
  if (cached !== undefined) return cached;
  const file = await readFileRecord(name);
  if (!file || file.mime !== 'image/png') return '';

  let recipient = '';
  const bytes = Buffer.from(file.data);
  if (canDecodePng(bytes)) {
    try {
      const png = PNG.sync.read(bytes);
      const pixels = new Uint8ClampedArray(png.data.buffer, png.data.byteOffset, png.data.byteLength);
      recipient = upiIdFromText(decodeQr(pixels, png.width, png.height)?.data ?? '');
    } catch { /* The image remains available to scan manually. */ }
  }

  if (recipients.size >= 32) recipients.clear();
  recipients.set(key, recipient);
  return recipient;
}
