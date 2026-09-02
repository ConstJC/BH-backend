import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';

export class CancelLeaseDto {
  @ApiProperty({ example: 'Tenant withdrew before move-in' })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;
}
