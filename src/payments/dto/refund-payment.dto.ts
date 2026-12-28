import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsDate,
  IsEnum,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  IsUrl,
  MaxLength,
  MinLength,
} from 'class-validator';
import { PaymentMethod } from '../../generated/prisma/client';

export class RefundPaymentDto {
  @ApiPropertyOptional({
    example: 1500,
    description:
      'How much to give back. Omit it to refund everything not yet refunded. ' +
      'A smaller amount is a partial refund: the payment stays confirmed, and ' +
      'the part of its allocations that the refund uncovers (newest first) goes ' +
      'back onto the invoices.',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @IsPositive()
  @Type(() => Number)
  amount?: number;

  @ApiProperty({
    example: 'Duplicate GCash transfer — refunded to the sender',
    description:
      'Refunding reverses the allocations, so the invoices it settled are owed ' +
      'again. The reason is kept on the refund record and the audit trail.',
  })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;

  @ApiPropertyOptional({
    enum: PaymentMethod,
    description: 'How the money went back. Defaults to how it was paid.',
  })
  @IsOptional()
  @IsEnum(PaymentMethod)
  method?: PaymentMethod;

  @ApiPropertyOptional({
    description: 'When the money went back. Defaults to now.',
  })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  refundedAt?: Date;

  @ApiPropertyOptional({
    example: 'GCash ref 8123 4567',
    description: 'Transfer reference or receipt number.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reference?: string;

  @ApiPropertyOptional({ description: 'Link to a receipt or transfer slip.' })
  @IsOptional()
  @IsUrl({ require_tld: false })
  @MaxLength(500)
  proofUrl?: string;
}
