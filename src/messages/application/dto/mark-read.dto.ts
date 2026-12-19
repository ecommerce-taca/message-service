import { Type } from 'class-transformer';
import { IsInt, IsOptional, Min } from 'class-validator';

export class MarkReadDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  last_read_sequence?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  delivered_sequence?: number;
}
