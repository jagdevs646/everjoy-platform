import { expect, test, vi } from 'vitest';
import { Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { saveDownload } from '../packages/web/api';

vi.mock('../packages/web/platform', () => ({ isApp: true, EXPORTS_DIR: 'everjoy-exports' }));
vi.mock('@capacitor/filesystem', () => ({
  Directory: { Cache: 'CACHE' },
  Filesystem: {
    rmdir: vi.fn(async () => {}),
    writeFile: vi.fn(async ({ path }: { path: string }) => ({ uri: `file:///cache/${path}` })),
  },
}));
vi.mock('@capacitor/share', () => ({ Share: { share: vi.fn(async () => ({})) } }));

test('native exports with the same filename share separate cache URIs', async () => {
  vi.stubGlobal('FileReader', class {
    result = '';
    onload?: () => void;
    async readAsDataURL(blob: Blob) {
      this.result = `data:application/octet-stream;base64,${Buffer.from(await blob.arrayBuffer()).toString('base64')}`;
      this.onload?.();
    }
  });
  try {
    const name = 'register.xlsx';
    await saveDownload(new Blob(['first']), name);
    await saveDownload(new Blob(['second']), name);

    const writes = vi.mocked(Filesystem.writeFile).mock.calls.map(([options]) => options);
    const shares = vi.mocked(Share.share).mock.calls.map(([options]) => options);
    expect(writes).toHaveLength(2);
    expect(writes.map(({ data }) => data)).toEqual(['Zmlyc3Q=', 'c2Vjb25k']);
    expect(shares).toEqual(writes.map(({ path }) => ({ title: name, files: [`file:///cache/${path}`] })));
    expect(shares[0].files?.[0]).not.toBe(shares[1].files?.[0]);
    for (const { path } of writes) {
      expect(path.startsWith('everjoy-exports/')).toBe(true);
      expect(path.split('/').at(-1)).toBe(name);
    }
  } finally {
    vi.unstubAllGlobals();
  }
});
