import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_CONFIG, AppConfig, loadAppConfig } from '../../config/app-config';
import { MetricsService } from '../../observability/application/metrics.service';
import {
  ATTACHMENT_REPOSITORY_PORT,
  AttachmentRepositoryPort,
} from '../domain/attachment.repository.port';
import { OBJECT_STORAGE_PORT, ObjectStoragePort } from '../domain/object-storage.port';

export interface OrphanCleanupResult {
  scanned: number;
  deleted: number;
}

const DEFAULT_INTERVAL_MS = 30 * 60 * 1000;
const UPLOADING_TTL_MS = 15 * 60 * 1000;
const READY_UNATTACHED_TTL_MS = 24 * 60 * 60 * 1000;
const CLEANUP_BATCH_SIZE = 100;

@Injectable()
export class OrphanAttachmentCleanupService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OrphanAttachmentCleanupService.name);
  private timer: ReturnType<typeof setInterval> | null = null;
  private isRunning = false;

  constructor(
    @Inject(ATTACHMENT_REPOSITORY_PORT)
    private readonly attachmentRepo: AttachmentRepositoryPort,
    @Inject(OBJECT_STORAGE_PORT)
    private readonly objectStorage: ObjectStoragePort,
    @Optional() private readonly configService?: ConfigService,
    @Optional() private readonly metrics?: MetricsService,
    @Optional() @Inject(APP_CONFIG) private readonly appConfig?: AppConfig,
  ) {}

  onModuleInit(): void {
    const nodeEnv = this.configService?.get<string>('NODE_ENV') ?? process.env.NODE_ENV;
    const enabled =
      this.configService?.get<string>('ORPHAN_CLEANUP_ENABLED') ??
      process.env.ORPHAN_CLEANUP_ENABLED;
    if (nodeEnv === 'test' || enabled === 'false') {
      return;
    }

    const intervalRaw = Number(
      this.configService?.get<string>('ORPHAN_CLEANUP_INTERVAL_MS') ?? DEFAULT_INTERVAL_MS,
    );
    const intervalMs =
      Number.isFinite(intervalRaw) && intervalRaw >= 60_000 ? intervalRaw : DEFAULT_INTERVAL_MS;

    this.timer = setInterval(() => {
      void this.safeSweep();
    }, intervalMs);
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async safeSweep(): Promise<void> {
    if (this.isRunning) {
      return;
    }
    this.isRunning = true;
    try {
      const res = await this.cleanupOrphans();
      if (res.deleted > 0) {
        this.logger.log(`Cleaned up ${res.deleted} orphan attachment(s)`);
      }
    } catch (err) {
      this.logger.warn(
        `Orphan attachment cleanup tick failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      this.isRunning = false;
    }
  }

  async cleanupOrphans(now = new Date()): Promise<OrphanCleanupResult> {
    const cfg = this.appConfig ?? loadAppConfig(process.env);
    const uploadingTtl = cfg.orphanUploadingTtlMs || UPLOADING_TTL_MS;
    const readyTtl = cfg.orphanReadyUnattachedTtlMs || READY_UNATTACHED_TTL_MS;
    const batchLimit = cfg.orphanCleanupBatchSize || CLEANUP_BATCH_SIZE;

    const uploadingBefore = new Date(now.getTime() - uploadingTtl);
    const readyUnattachedBefore = new Date(now.getTime() - readyTtl);

    const orphans = await this.attachmentRepo.findOrphans({
      uploadingBefore,
      readyUnattachedBefore,
      limit: batchLimit,
    });

    if (orphans.length === 0) {
      return { scanned: 0, deleted: 0 };
    }

    const cleanedIds: string[] = [];
    for (const orphan of orphans) {
      await this.objectStorage.deleteObject(orphan.object_key);
      cleanedIds.push(orphan._id);
    }

    const deleted = await this.attachmentRepo.markDeleted(cleanedIds);
    this.metrics?.recordOrphansCleaned(deleted);
    return { scanned: orphans.length, deleted };
  }
}
