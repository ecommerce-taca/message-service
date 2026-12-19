import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { ContextType, ConversationType } from '../../../database/domain/enums';

export class CreateConversationDto {
  @IsEnum(ConversationType)
  type: ConversationType;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(128, { each: true })
  participant_user_ids: string[];

  @IsOptional()
  @IsString()
  @MaxLength(128)
  shop_id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  shop_name?: string;

  @IsOptional()
  @IsEnum(ContextType)
  context_type?: ContextType;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  context_id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  context_label?: string;
}
