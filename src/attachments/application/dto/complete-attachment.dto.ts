import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class CompleteAttachmentDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  object_key!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  sha256!: string;
}
