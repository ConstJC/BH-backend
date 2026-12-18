import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

export class RequestPlanDto {
  @ApiProperty({ description: 'The plan the landlord wants' })
  @IsString()
  subscriptionPlanId: string;

  @ApiPropertyOptional({ description: 'Anything the admin should know' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  message?: string;
}
