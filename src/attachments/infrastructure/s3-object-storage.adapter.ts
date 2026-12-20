import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutBucketLifecycleConfigurationCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DomainException } from '../../common/errors/domain.exception';
import { ObjectHeadResult } from '../domain/attachment.types';
import { ObjectStoragePort } from '../domain/object-storage.port';

@Injectable()
export class S3ObjectStorageAdapter implements ObjectStoragePort {
  private readonly logger = new Logger(S3ObjectStorageAdapter.name);
  private readonly client: S3Client;
  private readonly bucket: string;
  private bucketEnsured = false;

  constructor(private readonly configService: ConfigService) {
    const endpoint = this.configService.get<string>('S3_ENDPOINT') ?? 'http://localhost:9000';
    const region = this.configService.get<string>('S3_REGION') ?? 'ap-southeast-1';
    const accessKeyId = this.configService.get<string>('S3_ACCESS_KEY') ?? 'minioadmin';
    const secretAccessKey = this.configService.get<string>('S3_SECRET_KEY') ?? 'minioadmin';
    this.bucket = this.configService.get<string>('S3_BUCKET') ?? 'taca-messages';

    this.client = new S3Client({
      endpoint,
      region,
      forcePathStyle: true,
      credentials: {
        accessKeyId,
        secretAccessKey,
      },
    });
  }

  private isNotFoundError(err: unknown): boolean {
    const statusCode =
      typeof err === 'object' &&
      err !== null &&
      '$metadata' in err &&
      typeof (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode ===
        'number'
        ? (err as { $metadata: { httpStatusCode: number } }).$metadata.httpStatusCode
        : undefined;
    const errName =
      typeof err === 'object' && err !== null && 'name' in err
        ? String((err as { name: unknown }).name)
        : '';
    return statusCode === 404 || errName === 'NotFound' || errName === 'NoSuchKey';
  }

  private async ensureLifecyclePolicyBestEffort(): Promise<void> {
    try {
      await this.client.send(
        new PutBucketLifecycleConfigurationCommand({
          Bucket: this.bucket,
          LifecycleConfiguration: {
            Rules: [
              {
                ID: 'abort-incomplete-multipart-1d',
                Status: 'Enabled',
                Filter: { Prefix: '' },
                AbortIncompleteMultipartUpload: {
                  DaysAfterInitiation: 1,
                },
              },
            ],
          },
        }),
      );
    } catch (err) {
      this.logger.warn(
        `Could not apply S3 lifecycle rule on ${this.bucket}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async ensureBucketExistsBestEffort(): Promise<void> {
    if (this.bucketEnsured) {
      return;
    }
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
      this.bucketEnsured = true;
      await this.ensureLifecyclePolicyBestEffort();
    } catch (err: unknown) {
      if (this.isNotFoundError(err)) {
        try {
          await this.client.send(new CreateBucketCommand({ Bucket: this.bucket }));
          this.bucketEnsured = true;
          this.logger.log(`Created missing S3/MinIO bucket: ${this.bucket}`);
          await this.ensureLifecyclePolicyBestEffort();
        } catch (createErr) {
          this.logger.warn(
            `Could not auto-create bucket ${this.bucket}: ${createErr instanceof Error ? createErr.message : String(createErr)}`,
          );
        }
      }
    }
  }

  async createPresignedPutUrl(params: {
    objectKey: string;
    contentType: string;
    sizeBytes: number;
    expiresInSec: number;
  }): Promise<string> {
    await this.ensureBucketExistsBestEffort();
    try {
      const command = new PutObjectCommand({
        Bucket: this.bucket,
        Key: params.objectKey,
        ContentType: params.contentType,
        ContentLength: params.sizeBytes,
      });
      return await getSignedUrl(this.client, command, {
        expiresIn: params.expiresInSec,
      });
    } catch (err) {
      this.logger.error(
        'Failed to generate presigned PUT URL',
        err instanceof Error ? err.stack : String(err),
      );
      throw DomainException.dependencyUnavailable({ dependency: 'object_storage' }, err);
    }
  }

  async headObject(objectKey: string): Promise<ObjectHeadResult | null> {
    try {
      const result = await this.client.send(
        new HeadObjectCommand({
          Bucket: this.bucket,
          Key: objectKey,
        }),
      );
      return {
        contentLength: result.ContentLength ?? 0,
        contentType: result.ContentType ?? null,
        etag: result.ETag ?? null,
      };
    } catch (err: unknown) {
      if (this.isNotFoundError(err)) {
        return null;
      }
      this.logger.error('Object storage HEAD failed', err instanceof Error ? err.stack : String(err));
      throw DomainException.dependencyUnavailable({ dependency: 'object_storage' }, err);
    }
  }

  async readObjectHeadBytes(objectKey: string, maxBytes: number): Promise<Buffer | null> {
    const endByte = Math.max(0, maxBytes - 1);
    try {
      const result = await this.client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: objectKey,
          Range: `bytes=0-${endByte}`,
        }),
      );
      if (!result.Body) {
        return null;
      }
      const bytes = await result.Body.transformToByteArray();
      return Buffer.from(bytes);
    } catch (err: unknown) {
      if (this.isNotFoundError(err)) {
        return null;
      }
      this.logger.error(
        'Object storage Range GET failed',
        err instanceof Error ? err.stack : String(err),
      );
      throw DomainException.dependencyUnavailable({ dependency: 'object_storage' }, err);
    }
  }

  async deleteObject(objectKey: string): Promise<void> {
    try {
      await this.client.send(
        new DeleteObjectCommand({
          Bucket: this.bucket,
          Key: objectKey,
        }),
      );
    } catch (err: unknown) {
      if (this.isNotFoundError(err)) {
        return;
      }
      this.logger.warn(
        `Failed to delete S3 object ${objectKey}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
