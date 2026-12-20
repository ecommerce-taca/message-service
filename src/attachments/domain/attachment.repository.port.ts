import { AttachmentStatus } from '../../database/domain/enums';
import { PersistedAttachmentDoc } from './attachment.types';

export const ATTACHMENT_REPOSITORY_PORT = Symbol('ATTACHMENT_REPOSITORY_PORT');

export interface AttachmentRepositoryPort {
  createUploadingAttachment(doc: {
    _id: string;
    media_id: string;
    conversation_id: string;
    uploader_id: string;
    object_key: string;
    content_type: string;
    size_bytes: number;
    sha256: string;
  }): Promise<PersistedAttachmentDoc>;
  findById(attachmentId: string): Promise<PersistedAttachmentDoc | null>;
  claimForScanning(
    attachmentId: string,
    uploaderUserId: string,
  ): Promise<PersistedAttachmentDoc | null>;
  updateStatus(attachmentId: string, status: AttachmentStatus): Promise<PersistedAttachmentDoc | null>;
  findOrphans(params: {
    uploadingBefore: Date;
    readyUnattachedBefore: Date;
    limit: number;
  }): Promise<PersistedAttachmentDoc[]>;
  markDeleted(attachmentIds: string[]): Promise<number>;
}
