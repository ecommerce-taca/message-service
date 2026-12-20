import { Global, Module } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { AllExceptionsFilter } from './filters/all-exceptions.filter';
import { ResponseEnvelopeInterceptor } from './interceptors/response-envelope.interceptor';
import { LOGGER_PORT, StructuredJsonLogger } from './observability/structured-logger.service';
import { HttpRateLimitGuard } from './security/rate-limit.guard';
import { ID_GENERATOR_PORT, UuidV7Generator } from './utils/uuidv7';

@Global()
@Module({
  providers: [
    {
      provide: LOGGER_PORT,
      useClass: StructuredJsonLogger,
    },
    {
      provide: ID_GENERATOR_PORT,
      useClass: UuidV7Generator,
    },
    {
      provide: APP_FILTER,
      useClass: AllExceptionsFilter,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: ResponseEnvelopeInterceptor,
    },
    HttpRateLimitGuard,
  ],
  exports: [LOGGER_PORT, ID_GENERATOR_PORT, HttpRateLimitGuard],
})
export class CommonModule {}
