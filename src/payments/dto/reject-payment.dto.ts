import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';

export class RejectPaymentDto {
  @ApiProperty({
    example:
      'The reference number on the slip does not match any transfer we received',
    description: 'Sent to the tenant, so it has to be intelligible to them.',
  })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;
}
