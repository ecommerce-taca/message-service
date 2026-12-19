import { Global, Module } from '@nestjs/common';
import { REALTIME_BROADCASTER_PORT } from './domain/realtime-broadcaster.port';
import { InMemoryRealtimeHub } from './infrastructure/in-memory-realtime-hub';
import { RedisRealtimeBridge } from './infrastructure/redis-realtime-bridge';

@Global()
@Module({
  providers: [
    InMemoryRealtimeHub,
    RedisRealtimeBridge,
    {
      provide: REALTIME_BROADCASTER_PORT,
      useExisting: RedisRealtimeBridge,
    },
  ],
  exports: [InMemoryRealtimeHub, RedisRealtimeBridge, REALTIME_BROADCASTER_PORT],
})
export class RealtimeModule {}
