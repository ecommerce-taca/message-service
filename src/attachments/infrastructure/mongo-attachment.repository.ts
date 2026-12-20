import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { AttachmentStatus } from '../../database/domain/enums';
import {
  MessageAttachment,
  MessageAttachmentDocument,
} from '../../database/infrastructure/schemas/message-attachment.schema';
import { AttachmentRepositoryPort } from '../domain/attachment.repository.port';
import { PersistedAttachmentDoc } from '../domain/attachment.types';

@Injectable()
export class MongoAttachmentRepository implements AttachmentRepositoryPort {
  constructor(
    @InjectModel(MessageAttachment.name)
    private readonly attachmentModel: Model<MessageAttachmentDocument>,
  ) {}

  async createUploadingAttachment(doc: {
    _id: string;
    media_id: string;
    conversation_id: string;
    uploader_id: string;
    object_key: string;
    content_type: string;
    size_bytes: number;
    sha256: string;
  }): Promise<PersistedAttachmentDoc> {
    const created = await this.attachmentModel.create({
      ...doc,
      message_id: null,
      status: AttachmentStatus.UPLOADING,
      sort_order: 0,
    });
    return created.toObject() as PersistedAttachmentDoc;
  }

  async findById(attachmentId: string): Promise<PersistedAttachmentDoc | null> {
    const found = await this.attachmentModel.findById(attachmentId).lean<PersistedAttachmentDoc>().exec();
    return found ?? null;
  }

  async claimForScanning(
    attachmentId: string,
    uploaderUserId: string,
  ): Promise<PersistedAttachmentDoc | null> {
    const doc = await this.attachmentModel
      .findOneAndUpdate(
        {
          _id: attachmentId,
          uploader_id: uploaderUserId,
          status: AttachmentStatus.UPLOADING,
        },
        { $set: { status: AttachmentStatus.SCANNING } },
        { new: true },
      )
      .lean<PersistedAttachmentDoc>()
      .exec();
    return doc ?? null;
  }

  async updateStatus(
    attachmentId: string,
    status: AttachmentStatus,
  ): Promise<PersistedAttachmentDoc | null> {
    const updated = await this.attachmentModel
      .findByIdAndUpdate(
        attachmentId,
        { $set: { status, updated_at: new Date() } },
        { new: true },
      )
      .lean<PersistedAttachmentDoc>()
      .exec();
    return updated ?? null;
  }

  async findOrphans(params: {
    uploadingBefore: Date;
    readyUnattachedBefore: Date;
    limit: number;
  }): Promise<PersistedAttachmentDoc[]> {
    return this.attachmentModel
      .find({
        $or: [
          {
            status: AttachmentStatus.UPLOADING,
            created_at: { $lt: params.uploadingBefore },
          },
          {
            status: AttachmentStatus.REJECTED,
          },
          {
            status: AttachmentStatus.READY,
            message_id: null,
            created_at: { $lt: params.readyUnattachedBefore },
          },
        ],
      })
      .sort({ created_at: 1 })
      .limit(params.limit)
      .lean<PersistedAttachmentDoc[]>()
      .exec();
  }

  async markDeleted(attachmentIds: string[]): Promise<number> {
    if (attachmentIds.length === 0) {
      return 0;
    }
    const res = await this.attachmentModel
      .updateMany(
        { _id: { $in: attachmentIds } },
        { $set: { status: AttachmentStatus.DELETED, updated_at: new Date() } },
      )
      .exec();
    return res.modifiedCount ?? 0;
  }
}
