import { BadRequestException } from '@nestjs/common';
import { memoryStorage } from 'multer';
import type { Request } from 'express';

const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

export const propertyImageMulterOptions = {
  // Held in memory and handed to StorageService. Writing to disk here would
  // create a directory at start-up, which fails on a read-only file system.
  storage: memoryStorage(),
  fileFilter: (
    _req: Request,
    file: Express.Multer.File,
    callback: (error: Error | null, acceptFile: boolean) => void,
  ) => {
    if (!ALLOWED_MIME_TYPES.includes(file.mimetype)) {
      callback(
        new BadRequestException('Only JPEG, PNG, or WEBP images are allowed'),
        false,
      );
      return;
    }
    callback(null, true);
  },
  limits: {
    // Vercel rejects request bodies over 4.5 MB before they reach the app.
    fileSize: 4 * 1024 * 1024,
    files: 1,
  },
};
