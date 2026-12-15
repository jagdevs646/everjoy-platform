import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { createHash } from 'node:crypto';

export const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

let connection: { bucket: string; client: S3Client } | undefined;
function storage() {
  if (connection) return connection;
  const { OBJECT_STORAGE_BUCKET: bucket, OBJECT_STORAGE_REGION: region, OBJECT_STORAGE_ENDPOINT: endpoint,
    OBJECT_STORAGE_ACCESS_KEY: accessKeyId, OBJECT_STORAGE_SECRET_KEY: secretAccessKey } = process.env;
  if (!bucket || !region || !accessKeyId || !secretAccessKey) throw new Error('Private object storage is not configured');
  if (endpoint) {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' && !(process.env.NODE_ENV !== 'production' && ['localhost', '127.0.0.1'].includes(url.hostname))) {
      throw new Error('Private object storage requires HTTPS');
    }
  }
  connection = { bucket, client: new S3Client({
    endpoint, region, credentials: { accessKeyId, secretAccessKey },
    forcePathStyle: process.env.OBJECT_STORAGE_PATH_STYLE === '1',
    requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED',
    maxAttempts: 2,
  }) };
  return connection;
}

export function objectWritesEnabled(workspace: number) {
  return (process.env.OBJECT_STORAGE_WRITE_WORKSPACES ?? '').split(',').some(id => id.trim() === String(workspace));
}

async function readObject(key: string, size: number, digest: string, version?: string | null) {
  const { bucket, client } = storage();
  const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key, VersionId: version ?? undefined }),
    { abortSignal: AbortSignal.timeout(10_000) });
  const body = result.Body as (AsyncIterable<Uint8Array> & { destroy?: () => void }) | undefined;
  if (!body) throw new Error('File object is missing');
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of body) {
    length += chunk.length;
    if (length > size) {
      body.destroy?.();
      throw new Error('File object exceeds the expected size');
    }
    chunks.push(Buffer.from(chunk));
  }
  const bytes = Buffer.concat(chunks);
  if (bytes.length !== size || sha256(bytes) !== digest) throw new Error('File object checksum mismatch');
  return { bytes, version: result.VersionId ?? null };
}

export async function getObject(key: string, size: number, digest: string, version?: string | null) {
  return (await readObject(key, size, digest, version)).bytes;
}

export async function putObject(key: string, mime: string, bytes: Buffer, digest: string) {
  const { bucket, client } = storage();
  const result = await client.send(new PutObjectCommand({
    Bucket: bucket, Key: key, Body: bytes, ContentType: mime,
    Metadata: { sha256: digest }, IfNoneMatch: '*',
  }), { abortSignal: AbortSignal.timeout(10_000) }).catch(error => {
    // A resumed copy may hit an existing immutable key. Fetch and verify it below.
    if (error?.$metadata?.httpStatusCode !== 412) throw error;
    return { VersionId: undefined };
  });
  return (await readObject(key, bytes.length, digest, result.VersionId)).version;
}

export async function deleteObject(key: string, version: string | null) {
  const { bucket, client } = storage();
  await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key, VersionId: version ?? undefined }),
    { abortSignal: AbortSignal.timeout(10_000) });
}
