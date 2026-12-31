import { Inject, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MetricsService } from '../../observability/application/metrics.service';
import { DomainException } from '../../common/errors/domain.exception';
import { ActorContext } from '../../common/security/actor-context';
import { generateUuidV7 } from '../../common/utils/uuidv7';
import {
  assertConversationWritable,
  canWriteConversation,
} from '../../conversations/domain/conversation-policy';
import {
  CONVERSATION_REPOSITORY_PORT,
  IConversationRepository,
} from '../../conversations/domain/conversation.repository.port';
import { AttachmentStatus, ParticipantStatus } from '../../database/domain/enums';
import {
  assertAttachmentCompletable,
  buildAttachmentObjectKey,
  buildPublicAttachmentUrl,
  validateUploadUrlRequest,
  verifyCompletedAttachmentMatch,
  verifyMagicBytes,
} from '../domain/attachment-policy';
import {
  ATTACHMENT_REPOSITORY_PORT,
  AttachmentRepositoryPort,
} from '../domain/attachment.repository.port';
import { OBJECT_STORAGE_PORT, ObjectStoragePort } from '../domain/object-storage.port';
import { CompleteAttachmentDto } from './dto/complete-attachment.dto';
import { CreateUploadUrlDto } from './dto/create-upload-url.dto';

export interface UploadUrlResponse {
  attachment_id: string;
  object_key: string;
  upload_url: string;
  expires_at: string;
  status: AttachmentStatus;
}

export interface CompleteAttachmentResponse {
  attachment_id: string;
  status: AttachmentStatus;
  content_type: string;
  size_bytes: number;
  url: string;
}

const DEFAULT_MAX_SIZE_BYTES = 20 * 1024 * 1024;
const DEFAULT_SIGNED_URL_TTL_SEC = 600;

@Injectable()
export class AttachmentsService {
  constructor(
    @Inject(CONVERSATION_REPOSITORY_PORT)
    private readonly conversationRepo: IConversationRepository,
    @Inject(ATTACHMENT_REPOSITORY_PORT)
    private readonly attachmentRepo: AttachmentRepositoryPort,
    @Inject(OBJECT_STORAGE_PORT)
    private readonly objectStorage: ObjectStoragePort,
    private readonly configService: ConfigService,
    @Optional() private readonly metrics?: MetricsService,
  ) {}

  async createUploadUrl(
    actor: ActorContext,
    conversationId: string,
    dto: CreateUploadUrlDto,
  ): Promise<UploadUrlResponse> {
    const convResult = await this.conversationRepo.findById(conversationId);
    if (!convResult) {
      throw DomainException.conversationNotFound(conversationId);
    }

    const activeParticipantUserIds = convResult.participants
      .filter((p) => p.status === ParticipantStatus.ACTIVE)
      .map((p) => p.user_id);
    const canUpload = canWriteConversation({
      actor,
      conversationType: convResult.conversation.type,
      conversationShopId: convResult.conversation.shop_id,
      activeParticipantUserIds,
    });
    if (!canUpload) {
      throw DomainException.forbidden('Only active participants can upload attachments', {
        conversation_id: conversationId,
      });
    }

    assertConversationWritable(conversationId, convResult.conversation.status);

    const maxSizeBytes = Number(
      this.configService.get<string>('ATTACHMENT_MAX_SIZE_BYTES') ??
        this.configService.get<string>('MEDIA_MAX_SIZE_BYTES') ??
        DEFAULT_MAX_SIZE_BYTES,
    );
    const validated = validateUploadUrlRequest({
      contentType: dto.content_type,
      sizeBytes: dto.size_bytes,
      sha256: dto.sha256,
      maxSizeBytes: Number.isFinite(maxSizeBytes) && maxSizeBytes > 0 ? maxSizeBytes : DEFAULT_MAX_SIZE_BYTES,
    });

    const ttlSecRaw = Number(
      this.configService.get<string>('MEDIA_SIGNED_URL_TTL_SEC') ?? DEFAULT_SIGNED_URL_TTL_SEC,
    );
    const expiresInSec =
      Number.isFinite(ttlSecRaw) && ttlSecRaw > 0 ? ttlSecRaw : DEFAULT_SIGNED_URL_TTL_SEC;

    const attachmentId = `att-${generateUuidV7()}`;
    const mediaId = `med-${generateUuidV7()}`;
    const objectKey = buildAttachmentObjectKey(conversationId, attachmentId, validated.extension);

    const uploadUrl = await this.objectStorage.createPresignedPutUrl({
      objectKey,
      contentType: validated.contentType,
      sizeBytes: validated.sizeBytes,
      expiresInSec,
    });

    await this.attachmentRepo.createUploadingAttachment({
      _id: attachmentId,
      media_id: mediaId,
      conversation_id: conversationId,
      uploader_id: actor.userId,
      object_key: objectKey,
      content_type: validated.contentType,
      size_bytes: validated.sizeBytes,
      sha256: validated.sha256,
    });

    const expiresAt = new Date(Date.now() + expiresInSec * 1000).toISOString();

    return {
      attachment_id: attachmentId,
      object_key: objectKey,
      upload_url: uploadUrl,
      expires_at: expiresAt,
      status: AttachmentStatus.UPLOADING,
    };
  }

  async completeAttachment(
    actor: ActorContext,
    attachmentId: string,
    dto: CompleteAttachmentDto,
  ): Promise<CompleteAttachmentResponse> {
    const attachment = await this.attachmentRepo.findById(attachmentId);
    if (!attachment) {
      throw DomainException.attachmentInvalid('Attachment not found', {
        attachment_id: attachmentId,
      });
    }

    if (attachment.uploader_id !== actor.userId) {
      throw DomainException.forbidden('Only the original uploader can complete this attachment', {
        attachment_id: attachmentId,
      });
    }

    const convResult = await this.conversationRepo.findById(attachment.conversation_id);
    if (!convResult) {
      throw DomainException.conversationNotFound(attachment.conversation_id);
    }

    const activeParticipantUserIds = convResult.participants
      .filter((p) => p.status === ParticipantStatus.ACTIVE)
      .map((p) => p.user_id);
    const canComplete = canWriteConversation({
      actor,
      conversationType: convResult.conversation.type,
      conversationShopId: convResult.conversation.shop_id,
      activeParticipantUserIds,
    });
    if (!canComplete) {
      throw DomainException.forbidden('Only active participants can complete attachments', {
        conversation_id: attachment.conversation_id,
        attachment_id: attachmentId,
      });
    }

    assertConversationWritable(attachment.conversation_id, convResult.conversation.status);

    assertAttachmentCompletable(attachment.status);

    if (attachment.status === AttachmentStatus.READY) {
      if (
        attachment.object_key !== dto.object_key.trim() ||
        attachment.sha256.toLowerCase() !== dto.sha256.trim().toLowerCase()
      ) {
        throw DomainException.attachmentInvalid(
          'Provided object_key or sha256 does not match READY attachment',
          { attachment_id: attachmentId },
        );
      }
      return {
        attachment_id: attachment._id,
        status: AttachmentStatus.READY,
        content_type: attachment.content_type,
        size_bytes: attachment.size_bytes,
        url: buildPublicAttachmentUrl(attachment.object_key),
      };
    }

    const claimed = await this.attachmentRepo.claimForScanning(attachment._id, actor.userId);
    if (!claimed) {
      throw DomainException.attachmentInvalid(
        'Attachment completion is already being processed or its status changed',
        { attachment_id: attachment._id, status: AttachmentStatus.SCANNING },
      );
    }

    const head = await this.objectStorage.headObject(attachment.object_key);
    const verification = verifyCompletedAttachmentMatch({
      expectedObjectKey: attachment.object_key,
      providedObjectKey: dto.object_key,
      expectedSha256: attachment.sha256,
      providedSha256: dto.sha256,
      expectedSizeBytes: attachment.size_bytes,
      expectedContentType: attachment.content_type,
      head,
    });

    if (!verification.ok) {
      await this.attachmentRepo.updateStatus(attachment._id, AttachmentStatus.REJECTED);
      this.metrics?.recordAttachmentComplete('rejected_metadata');
      throw DomainException.attachmentInvalid(verification.reason, {
        attachment_id: attachment._id,
        ...verification.details,
      });
    }

    const headBytes = await this.objectStorage.readObjectHeadBytes(attachment.object_key, 32);
    const magicCheck = verifyMagicBytes(attachment.content_type, headBytes);
    if (!magicCheck.ok) {
      await this.attachmentRepo.updateStatus(attachment._id, AttachmentStatus.REJECTED);
      await this.objectStorage.deleteObject(attachment.object_key);
      this.metrics?.recordAttachmentComplete('rejected_magic_bytes');
      throw DomainException.attachmentInvalid(magicCheck.reason, {
        attachment_id: attachment._id,
        ...magicCheck.details,
      });
    }

    await this.attachmentRepo.updateStatus(attachment._id, AttachmentStatus.READY);
    this.metrics?.recordAttachmentComplete('ready');

    return {
      attachment_id: attachment._id,
      status: AttachmentStatus.READY,
      content_type: attachment.content_type,
      size_bytes: attachment.size_bytes,
      url: buildPublicAttachmentUrl(attachment.object_key),
    };
  }
}
