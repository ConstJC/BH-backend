import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDateString,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Min,
} from 'class-validator';

export class AssignSubscriptionDto {
  @ApiProperty({ description: 'The property group to subscribe or update' })
  @IsString()
  propertyGroupId: string;

  @ApiProperty({ description: 'The plan to put the group on' })
  @IsString()
  subscriptionPlanId: string;

  @ApiPropertyOptional({ enum: ['ACTIVE', 'TRIALING'], default: 'ACTIVE' })
  @IsOptional()
  @IsIn(['ACTIVE', 'TRIALING'])
  status?: 'ACTIVE' | 'TRIALING';

  @ApiPropertyOptional({
    example: '2027-01-31',
    description:
      'When the paid period ends. New subscriptions default to one month from now; ' +
      'an existing one keeps its current end date unless this is given.',
  })
  @IsOptional()
  @IsDateString()
  periodEnd?: string;

  @ApiPropertyOptional({
    example: 0,
    description:
      'The monthly or annual price this organization pays, kept on its ' +
      'subscription. Leave it out to copy the plan price when the plan changes. ' +
      'Use 0 for a complimentary preview, or the agreed amount for Enterprise.',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  priceAmount?: number;
}
