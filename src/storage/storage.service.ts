import {
  BadRequestException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { BlobNotFoundError, del, get, head, put } from '@vercel/blob';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';

/** Signed links are for viewing now, not for keeping. */
const URL_TTL_SECONDS = 15 * 60;

const IMAGE_TYPES: {
  ext: string;
  mime: string;
  magic: (b: Buffer) => boolean;
}[] = [
  {
    ext: 'jpg',
    mime: 'image/jpeg',
    magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  },
  {
    ext: 'png',
    mime: 'image/png',
    magic: (b) =>
      b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])),
  },
  {
    ext: 'webp',
    mime: 'image/webp',
    magic: (b) =>
      b.toString('latin1', 0, 4) === 'RIFF' &&
      b.toString('latin1', 8, 12) === 'WEBP',
  },
];

/** Where public images live when they are kept on this server's disk. */
const publicUploadsDir = () => resolve(process.cwd(), 'uploads');
const PUBLIC_UPLOADS_URL = '/uploads/';

export type StoredFile =
  { path: string } | { stream: Readable; contentType: string };

export const PHOTO_KEY_PATTERN =
  /^[a-z0-9_]+\/utility\/[0-9a-f-]{36}\.(jpg|png|webp)$/i;

/**
 * Private object storage.
 *
 * STORAGE_DRIVER=blob uses Vercel Blob: a private store for these files and a
 * public store for property images. Vercel supplies BLOB_STORE_ID and the
 * credentials for it at run time.
 *
 * STORAGE_DRIVER=s3 talks to any S3-compatible service. The default `local`
 * driver is for development only and refuses to run in production: files on
 * one instance's disk are invisible to the next.
 */
@Injectable()
export class StorageService {
  private readonly driver: 'blob' | 's3' | 'local' =
    process.env.STORAGE_DRIVER === 'blob'
      ? 'blob'
      : process.env.STORAGE_DRIVER === 's3'
        ? 's3'
        : 'local';
  private readonly localDir = resolve(
    process.env.STORAGE_LOCAL_DIR || 'storage',
  );
  private readonly bucket = process.env.S3_BUCKET ?? '';
  private client?: S3Client;

  private imageType(data: Buffer) {
    const type = IMAGE_TYPES.find((candidate) => candidate.magic(data));
    if (!type) {
      // Checked on the bytes: the declared mime type is the uploader's claim.
      throw new BadRequestException(
        'Only JPEG, PNG, or WEBP images are allowed',
      );
    }
    return type;
  }

  /** Stores a file that is only ever served through a signed link. */
  async putImage(prefix: string, data: Buffer): Promise<string> {
    const type = this.imageType(data);
    const key = `${prefix}/${randomUUID()}.${type.ext}`;

    if (this.driver === 's3') {
      await this.s3().send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Body: data,
          ContentType: type.mime,
        }),
      );
      return key;
    }

    if (this.driver === 'blob') {
      await put(key, data, { access: 'private', contentType: type.mime });
      return key;
    }

    this.assertLocalAllowed();
    const path = this.localPath(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data);
    return key;
  }

  async exists(key: string): Promise<boolean> {
    try {
      if (this.driver === 's3') {
        await this.s3().send(
          new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
        );
      } else if (this.driver === 'blob') {
        await head(key);
      } else {
        await stat(this.localPath(key));
      }
      return true;
    } catch (error) {
      const name = (error as { name?: string; code?: string }).name;
      const code = (error as { code?: string }).code;
      if (name === 'NotFound' || code === 'ENOENT') return false;
      if (error instanceof BlobNotFoundError) return false;
      throw error;
    }
  }

  async signedUrl(key: string): Promise<string> {
    if (this.driver === 's3') {
      return getSignedUrl(
        this.s3(),
        new GetObjectCommand({ Bucket: this.bucket, Key: key }),
        { expiresIn: URL_TTL_SECONDS },
      );
    }
    const expires = Math.floor(Date.now() / 1000) + URL_TTL_SECONDS;
    const base = process.env.APP_URL ?? 'http://localhost:3002';
    const query = new URLSearchParams({
      key,
      exp: String(expires),
      sig: this.sign(key, expires),
    });
    return `${base}/api/files?${query.toString()}`;
  }

  /**
   * Resolves a signed link to the file behind it, or refuses it. Used by the
   * local and blob drivers; S3 signs its own links.
   */
  async openSigned(
    key: string,
    expires: number,
    signature: string,
  ): Promise<StoredFile> {
    const expected = Buffer.from(this.sign(key, expires));
    const given = Buffer.from(signature ?? '');
    if (
      this.driver === 's3' ||
      !Number.isFinite(expires) ||
      expires < Date.now() / 1000 ||
      expected.length !== given.length ||
      !timingSafeEqual(expected, given)
    ) {
      // Indistinguishable from a missing file on purpose.
      throw new NotFoundException('File not found');
    }
    if (this.driver === 'blob') {
      const blob = await get(key, { access: 'private' });
      if (blob?.statusCode !== 200) {
        throw new NotFoundException('File not found');
      }
      return {
        stream: Readable.fromWeb(
          blob.stream as Parameters<typeof Readable.fromWeb>[0],
        ),
        contentType: blob.blob.contentType,
      };
    }
    const path = this.localPath(key);
    if (!(await this.exists(key))) {
      throw new NotFoundException('File not found');
    }
    return { path };
  }

  /**
   * Stores an image anyone with its URL may see (a property photo) and returns
   * that URL.
   */
  async putPublicImage(folder: string, data: Buffer): Promise<string> {
    const type = this.imageType(data);
    const name = `${folder}/${randomUUID()}.${type.ext}`;

    if (this.driver === 'blob') {
      const blob = await put(name, data, {
        access: 'public',
        contentType: type.mime,
        storeId: this.publicStoreId(),
      });
      return blob.url;
    }

    // The local and s3 drivers have no public bucket: these stay on disk and
    // are served from /uploads. The directory is created here, not at start-up,
    // because some hosts have a read-only file system.
    const path = join(publicUploadsDir(), name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data);
    const base = process.env.APP_URL ?? 'http://localhost:3002';
    return `${base}${PUBLIC_UPLOADS_URL}${name}`;
  }

  /** Removes an image stored by putPublicImage. Never fails the caller. */
  async deletePublicImage(url: string): Promise<void> {
    try {
      if (url.includes('.public.blob.vercel-storage.com/')) {
        if (this.driver === 'blob') {
          await del(url, { storeId: this.publicStoreId() });
        }
        return;
      }
      const name = url.split(PUBLIC_UPLOADS_URL)[1];
      if (!name) return;
      const dir = publicUploadsDir();
      const path = resolve(dir, name);
      if (path.startsWith(dir + sep)) await unlink(path);
    } catch {
      // Already gone: the record no longer points at it either way.
    }
  }

  private publicStoreId(): string {
    // Vercel names the variable after the prefix chosen when connecting.
    const storeId =
      process.env.PUBLIC_STORE_ID || process.env.PUBLIC_BLOB_STORE_ID;
    if (!storeId) {
      throw new ServiceUnavailableException(
        'Public image storage is not configured: PUBLIC_STORE_ID is not set',
      );
    }
    return storeId;
  }

  private sign(key: string, expires: number): string {
    const secret =
      process.env.STORAGE_SIGNING_SECRET || process.env.JWT_ACCESS_SECRET;
    if (!secret) {
      throw new ServiceUnavailableException(
        'Storage signing is not configured',
      );
    }
    return createHmac('sha256', secret)
      .update(`${key}\n${expires}`)
      .digest('hex');
  }

  private localPath(key: string): string {
    const path = resolve(this.localDir, key);
    if (!path.startsWith(this.localDir + sep)) {
      throw new NotFoundException('File not found');
    }
    return path;
  }

  private assertLocalAllowed(): void {
    if (process.env.NODE_ENV === 'production') {
      throw new ServiceUnavailableException(
        'Object storage is not configured: set STORAGE_DRIVER to blob or s3',
      );
    }
  }

  private s3(): S3Client {
    if (!this.bucket) {
      throw new ServiceUnavailableException('S3_BUCKET is not set');
    }
    // Credentials come from the SDK's usual environment variables.
    this.client ??= new S3Client({
      region: process.env.S3_REGION || 'us-east-1',
      endpoint: process.env.S3_ENDPOINT || undefined,
      forcePathStyle: process.env.S3_FORCE_PATH_STYLE === 'true',
    });
    return this.client;
  }
}
