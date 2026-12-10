import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsEnum,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { PaymentMethod } from '../../generated/prisma/client';

export class AllocationInputDto {
  @ApiProperty()
  @IsString()
  invoiceId: string;

  @ApiProperty({ example: 7000 })
  @IsNumber({ maxDecimalPlaces: 2 })
  @IsPositive()
  @Type(() => Number)
  amount: number;
}

export class RecordPaymentDto {
  @ApiProperty({
    description: 'A payment attaches to the lease, then allocates to invoices.',
  })
  @IsString()
  leaseId: string;

  @ApiProperty({ example: 7000, description: 'What actually arrived.' })
  @IsNumber({ maxDecimalPlaces: 2 })
  @IsPositive()
  @Type(() => Number)
  amount: number;

  @ApiProperty({ enum: PaymentMethod })
  @IsEnum(PaymentMethod)
  method: PaymentMethod;

  @ApiPropertyOptional({ description: 'Defaults to now.' })
  @IsOptional()
  @IsDateString()
  receivedAt?: string;

  @ApiPropertyOptional({
    example: 'OR-004512',
    description: 'OR number, GCash ref, deposit slip.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reference?: string;

  @ApiPropertyOptional({
    description: 'Photo of the receipt or transfer slip.',
  })
  @IsOptional()
  @IsString()
  proofUrl?: string;

  @ApiPropertyOptional({
    type: [AllocationInputDto],
    description:
      'Explicit allocation. Omit to auto-allocate oldest-issued-invoice-first. ' +
      'Anything left over stays unallocated on the payment as a credit rather ' +
      'than being forced onto an invoice.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => AllocationInputDto)
  allocations?: AllocationInputDto[];
}
