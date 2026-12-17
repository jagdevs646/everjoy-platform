import sharp from 'sharp';
import { readFileRecord, storeFile } from './file-records.js';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import { db } from './db.js';
import type { AuthedRequest } from './auth.js';
import { HttpError, handle } from './util.js';

// Read fallback for photos saved to disk by older local installs.
export const uploadDir = path.resolve(process.env.UPLOAD_DIR || 'uploads');

const types: Record<string, string> = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/heic': '.heic', 'image/heif': '.heif' };

export const photoUpload = multer({
  storage: multer.memoryStorage(),
  // Every multipart part is bounded, not just the file: text fields are kept in memory too.
  // These forms use flat fields. Reject bracket paths before Multer expands them.
  limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 10, fieldSize: 4 * 1024, fieldNameSize: 64, fieldNestingDepth: 0, parts: 12, headerPairs: 50 },
  fileFilter: (_req, file, cb) => (types[file.mimetype] ? cb(null, true) : cb(new HttpError(400, 'Only photos (JPG, PNG, WEBP, HEIC) can be attached.'))),
});

/** The browser's content type is only a claim: check the file really starts like that kind of image. */
function looksLike(mime: string, b: Buffer) {
  const at = (i: number, ...bytes: number[]) => bytes.every((x, j) => b[i + j] === x);
  const ascii = (i: number, t: string) => b.subarray(i, i + t.length).toString('latin1') === t;
  switch (mime) {
    case 'image/jpeg': return at(0, 0xff, 0xd8, 0xff);
    case 'image/png': return at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
    case 'image/webp': return ascii(0, 'RIFF') && ascii(8, 'WEBP');
    case 'image/heic': case 'image/heif': return ascii(4, 'ftyp') && /^(heic|heix|hevc|hevx|heim|heis|mif1|msf1|avif)$/.test(b.subarray(8, 12).toString('latin1'));
    default: return false;
  }
}

/** Save a private image and return the stable name used by existing clients. */
export async function savePhoto(file: Express.Multer.File): Promise<string> {
  if (!looksLike(file.mimetype, file.buffer)) throw new HttpError(400, 'That file is not a photo. Attach a JPG, PNG, WEBP or HEIC picture.');
  return storeFile(file.mimetype, types[file.mimetype], file.buffer);
}

/** True when an old on-disk upload with this name exists. */
async function onDisk(file: string) {
  try { return (await fs.promises.stat(file)).isFile(); } catch { return false; }
}

const thumbnails = new Map<string, Buffer>();
async function profileThumbnail(name: string, bytes: Buffer) {
  const existing = thumbnails.get(name);
  if (existing) return existing;
  try {
    const thumbnail = await sharp(bytes, { limitInputPixels: 24_000_000 })
      .rotate().resize(192, 192, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 78 }).toBuffer();
    if (thumbnails.size >= 128) thumbnails.delete(thumbnails.keys().next().value!);
    thumbnails.set(name, thumbnail);
    return thumbnail;
  } catch { return undefined; } // Legacy or unsupported formats remain readable at their original size.
}

/** Complaint photos are private: only staff/admin or the student who raised it may open them. */
export const serveFile = handle(async (req, res) => {
  const user = (req as AuthedRequest).user;
  if (!user) throw new HttpError(401, 'Please sign in.');
  const name = path.basename(String(req.params.name));
  // Complaint photos: the student who raised it, and staff. Profile photos: the person themself, and staff.
  const complaint = await db.get<{ student_id: number }>('SELECT student_id FROM complaints WHERE photo = ?', [name]);
  const profile = complaint ? undefined : await db.get<{ id: number }>('SELECT id FROM users WHERE photo = ?', [name]);
  // Register signatures: the student who signed, and staff.
  const signed = complaint || profile ? undefined : await db.get<{ student_id: number }>('SELECT student_id FROM order_signoffs WHERE signature = ?', [name]);
  const ownerId = complaint?.student_id ?? profile?.id ?? signed?.student_id;
  if (ownerId === undefined) throw new HttpError(404, 'File not found.');
  if (user.role === 'STUDENT' && ownerId !== user.id) throw new HttpError(403, 'You do not have access to this file.');
  const row = await readFileRecord(name);
  if (row) {
    res.setHeader('Cache-Control', 'private, max-age=3600');
    const thumbnail = profile && req.query.variant === 'thumbnail' && await profileThumbnail(name, Buffer.from(row.data));
    if (thumbnail) { res.type('image/webp').send(thumbnail); return; }
    res.type(row.mime).send(Buffer.from(row.data));
    return;
  }
  // Photos from older local installs were saved to disk.
  const legacy = path.join(uploadDir, name);
  if (!(await onDisk(legacy))) throw new HttpError(404, 'File not found.');
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.sendFile(legacy);
});
