import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StorageService } from './storage.service';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe('StorageService public images on disk', () => {
  const cwd = process.cwd();
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'storage-'));
    process.chdir(dir);
    process.env.APP_URL = 'http://api.test';
    delete process.env.STORAGE_DRIVER;
  });

  afterAll(async () => {
    process.chdir(cwd);
    await rm(dir, { recursive: true, force: true });
  });

  it('writes under uploads/, returns its URL and removes it again', async () => {
    const storage = new StorageService();

    const url = await storage.putPublicImage('properties', PNG);
    expect(url).toMatch(
      /^http:\/\/api\.test\/uploads\/properties\/[0-9a-f-]{36}\.png$/,
    );
    const file = join('uploads', url.split('/uploads/')[1]);
    await expect(stat(file)).resolves.toBeDefined();

    await storage.deletePublicImage(url);
    await expect(stat(file)).rejects.toThrow();
  });

  it('refuses bytes that are not an image', async () => {
    await expect(
      new StorageService().putPublicImage('properties', Buffer.from('<svg/>')),
    ).rejects.toThrow('Only JPEG, PNG, or WEBP images are allowed');
  });
});
