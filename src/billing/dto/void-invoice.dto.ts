import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';

export class VoidInvoiceDto {
  @ApiProperty({ example: 'Issued against the wrong lease' })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;
}
