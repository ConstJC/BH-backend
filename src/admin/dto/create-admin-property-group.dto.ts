import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEmail,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

export class CreateAdminPropertyGroupDto {
  @ApiProperty({ example: 'Acme Property Group' })
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  groupName: string;

  @ApiPropertyOptional({ example: 'PHP', default: 'PHP' })
  @IsOptional()
  @IsString()
  @MaxLength(10)
  currencyCode?: string = 'PHP';

  @ApiPropertyOptional({ example: 'Asia/Manila', default: 'Asia/Manila' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  timezone?: string = 'Asia/Manila';

  @ApiProperty({ example: 'Jane' })
  @IsString()
  @MinLength(2)
  @MaxLength(50)
  ownerFirstName: string;

  @ApiProperty({ example: 'Doe' })
  @IsString()
  @MinLength(2)
  @MaxLength(50)
  ownerLastName: string;

  @ApiProperty({
    example: 'jane@example.com',
    description: 'Owner receives a link to set their password',
  })
  @IsEmail()
  ownerEmail: string;
}
