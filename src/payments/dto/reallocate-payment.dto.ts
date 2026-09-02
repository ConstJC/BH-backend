import { ApiProperty } from '@nestjs/swagger';
import { ArrayMinSize, IsArray, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { AllocationInputDto } from './record-payment.dto';

export class ReallocatePaymentDto {
  @ApiProperty({
    type: [AllocationInputDto],
    description:
      'Replaces the payment’s allocations entirely. Every affected invoice’s ' +
      'status is recomputed, including any that lose their allocation.',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => AllocationInputDto)
  allocations: AllocationInputDto[];
}
