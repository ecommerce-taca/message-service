import { Type } from 'class-transformer';
import { IsInt, IsNotEmpty, IsString, MaxLength, Min } from 'class-validator';

export class CreateUploadUrlDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  content_type!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  size_bytes!: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  sha256!: string;
}
