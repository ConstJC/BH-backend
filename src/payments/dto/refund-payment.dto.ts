import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';

export class RefundPaymentDto {
  @ApiProperty({
    example: 'Duplicate GCash transfer — refunded to the sender',
    description:
      'Refunding reverses the allocations, so the invoices it settled are owed ' +
      'again. The reason is recorded on the audit trail.',
  })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;
}
