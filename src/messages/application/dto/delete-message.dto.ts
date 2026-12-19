import { Type } from 'class-transformer';
import { IsInt, Min } from 'class-validator';

export class DeleteMessageDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  version: number;
}
