import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEmail,
  IsEnum,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { UserRole, UserType } from '../../generated/prisma/client';

export class CreateAdminUserPropertyGroupDto {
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
}

export class CreateAdminUserDto {
  @ApiProperty({ example: 'Jane' })
  @IsString()
  @MinLength(2)
  @MaxLength(50)
  firstName: string;

  @ApiProperty({ example: 'Doe' })
  @IsString()
  @MinLength(2)
  @MaxLength(50)
  lastName: string;

  @ApiProperty({ example: 'jane@example.com' })
  @IsEmail()
  email: string;

  @ApiPropertyOptional({
    example: true,
    default: true,
    description:
      'true: email the user a link to set their own password and complete the account. ' +
      'false: create the account directly with the password below and send no email.',
  })
  @IsOptional()
  @IsBoolean()
  sendInvite?: boolean = true;

  @ApiPropertyOptional({
    example: 'SecurePassword123!',
    description: 'Required when sendInvite is false. Ignored otherwise.',
  })
  @ValidateIf((dto: CreateAdminUserDto) => dto.sendInvite === false)
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password?: string;

  @ApiPropertyOptional({ enum: UserRole, example: UserRole.ADMIN })
  @IsOptional()
  @IsEnum(UserRole)
  role?: UserRole;

  @ApiProperty({ enum: UserType, example: UserType.LANDLORD })
  @IsEnum(UserType)
  userType: UserType;

  @ApiPropertyOptional({ example: true, default: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean = true;

  @ApiPropertyOptional({ example: '+639171234567' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  phone?: string;

  @ApiPropertyOptional({
    type: [String],
    description:
      'Team role ids. Required (at least one) for SYSTEM_ADMIN, refused for everyone else.',
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsString({ each: true })
  accessRoleIds?: string[];

  @ApiPropertyOptional({
    type: () => CreateAdminUserPropertyGroupDto,
    description: 'LANDLORD only: a new business for them to own.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => CreateAdminUserPropertyGroupDto)
  propertyGroup?: CreateAdminUserPropertyGroupDto;

  @ApiPropertyOptional({
    description:
      'LANDLORD only: add them as a co-owner of this existing property group.',
  })
  @IsOptional()
  @IsString()
  propertyGroupId?: string;
}
