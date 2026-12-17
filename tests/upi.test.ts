import { PNG } from 'pngjs';
import { afterEach, expect, it, vi } from 'vitest';
import { readFileRecord } from '../apps/api/file-records.js';
import { upiRecipientFromPng } from '../apps/api/upi.js';

vi.mock('../apps/api/file-records.js', () => ({ readFileRecord: vi.fn() }));
afterEach(() => vi.restoreAllMocks());

const image = new PNG({ width: 1, height: 1 });
image.data.fill(0);
const png = PNG.sync.write(image);

it.each([
  ['duplicate header', () => Buffer.concat([
    png.subarray(0, 33),
    // An empty chunk with no replacement metadata. The decoder must never see it.
    Buffer.from('000000004948445200000000', 'hex'),
    png.subarray(33),
  ])],
  ['truncated chunk', () => png.subarray(0, -1)],
  ['interlaced header', () => {
    const bytes = Buffer.from(png);
    bytes[28] = 1;
    return bytes;
  }],
  ['oversized header', () => {
    const bytes = Buffer.from(png);
    bytes.writeUInt32BE(4_000_001, 16);
    return bytes;
  }],
] as const)('rejects a PNG with a %s before decoding', async (name, fixture) => {
  vi.mocked(readFileRecord).mockResolvedValueOnce({ mime: 'image/png', data: Buffer.from(fixture()) });
  const decode = vi.spyOn(PNG.sync, 'read').mockImplementation(() => { throw new Error('unexpected decode'); });

  expect(await upiRecipientFromPng(1, name)).toBe('');
  expect(decode).not.toHaveBeenCalled();
});
