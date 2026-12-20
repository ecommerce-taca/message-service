import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutBucketLifecycleConfigurationCommand,
  PutBucketPolicyCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Inject, Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DomainException } from '../../common/errors/domain.exception';
import { APP_CONFIG, AppConfig, loadAppConfig } from '../../config/app-config';
import { ObjectHeadResult } from '../domain/attachment.types';
import { ObjectStoragePort } from '../domain/object-storage.port';

@Injectable()
export class S3ObjectStorageAdapter implements ObjectStoragePort, OnModuleInit {
  private readonly logger = new Logger(S3ObjectStorageAdapter.name);
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly publicReadBucket: boolean;
  private bucketEnsured = false;

  private readonly appConfig: AppConfig;

  constructor(
    @Optional() private readonly configService?: ConfigService,
    @Optional() @Inject(APP_CONFIG) appConfig?: AppConfig,
  ) {
    this.appConfig = appConfig ?? loadAppConfig(process.env);
    this.bucket = this.configService?.get<string>('S3_BUCKET') ?? this.appConfig.s3Bucket;
    this.publicReadBucket = this.appConfig.s3PublicReadBucket;

    this.client = new S3Client({
      endpoint: this.configService?.get<string>('S3_ENDPOINT') ?? this.appConfig.s3Endpoint,
      region: this.configService?.get<string>('S3_REGION') ?? this.appConfig.s3Region,
      forcePathStyle: this.appConfig.s3ForcePathStyle,
      credentials: {
        accessKeyId: this.configService?.get<string>('S3_ACCESS_KEY') ?? this.appConfig.s3AccessKey,
        secretAccessKey:
          this.configService?.get<string>('S3_SECRET_KEY') ?? this.appConfig.s3SecretKey,
      },
    });
  }

  async onModuleInit(): Promise<void> {
    const nodeEnv = this.configService?.get<string>('NODE_ENV') ?? this.appConfig.nodeEnv;
    if (nodeEnv === 'test') {
      return;
    }
    await this.ensureBucketExistsBestEffort();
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

  private async ensurePublicReadPolicyBestEffort(): Promise<void> {
    if (!this.publicReadBucket) {
      return;
    }
    try {
      const policy = JSON.stringify({
        Version: '2012-10-17',
        Statement: [
          {
            Effect: 'Allow',
            Principal: { AWS: ['*'] },
            Action: ['s3:GetObject'],
            Resource: [`arn:aws:s3:::${this.bucket}/*`],
          },
        ],
      });
      await this.client.send(new PutBucketPolicyCommand({ Bucket: this.bucket, Policy: policy }));
    } catch (err) {
      this.logger.warn(
        `Could not apply S3 public-read policy on ${this.bucket}: ${err instanceof Error ? err.message : String(err)}`,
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
      await this.ensurePublicReadPolicyBestEffort();
    } catch (err: unknown) {
      if (this.isNotFoundError(err)) {
        try {
          await this.client.send(new CreateBucketCommand({ Bucket: this.bucket }));
          this.bucketEnsured = true;
          this.logger.log(`Created missing S3/MinIO bucket: ${this.bucket}`);
          await this.ensureLifecyclePolicyBestEffort();
          await this.ensurePublicReadPolicyBestEffort();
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
