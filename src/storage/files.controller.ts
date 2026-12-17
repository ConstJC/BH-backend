import { Controller, Get, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Public } from '../common/decorators/public.decorator';
import { StorageService } from './storage.service';

/**
 * Serves local-driver files. Public on purpose: the signature in the link is the
 * authorization, exactly as it is for an S3 presigned URL.
 */
@ApiTags('Files')
@Controller('files')
export class FilesController {
  constructor(private readonly storage: StorageService) {}

  @Public()
  @Get()
  @ApiOperation({ summary: 'Download a file by signed link' })
  async download(
    @Query('key') key: string,
    @Query('exp') exp: string,
    @Query('sig') sig: string,
    @Res() response: Response,
  ) {
    const file = await this.storage.openSigned(String(key), Number(exp), sig);
    if ('path' in file) {
      response.sendFile(file.path);
      return;
    }
    response.setHeader('Content-Type', file.contentType);
    response.setHeader('Cache-Control', 'private, no-cache');
    file.stream.pipe(response);
  }
}
