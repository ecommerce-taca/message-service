import { Global, Module } from '@nestjs/common';
import { REALTIME_BROADCASTER_PORT } from './domain/realtime-broadcaster.port';
import { InMemoryRealtimeHub } from './infrastructure/in-memory-realtime-hub';

@Global()
@Module({
  providers: [
    InMemoryRealtimeHub,
    {
      provide: REALTIME_BROADCASTER_PORT,
      useExisting: InMemoryRealtimeHub,
    },
  ],
  exports: [InMemoryRealtimeHub, REALTIME_BROADCASTER_PORT],
})
export class RealtimeModule {}
