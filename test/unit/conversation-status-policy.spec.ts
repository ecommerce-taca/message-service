import { HttpStatus } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AttachmentsService } from '../../src/attachments/application/attachments.service';
import { AttachmentRepositoryPort } from '../../src/attachments/domain/attachment.repository.port';
import { ObjectStoragePort } from '../../src/attachments/domain/object-storage.port';
import { DomainException } from '../../src/common/errors/domain.exception';
import { MessageErrorCode } from '../../src/common/errors/error-codes';
import { ActorContext } from '../../src/common/security/actor-context';
import {
  WRITABLE_CONVERSATION_STATUSES,
  assertConversationWritable,
  isConversationWritable,
} from '../../src/conversations/domain/conversation-policy';
import { IConversationRepository } from '../../src/conversations/domain/conversation.repository.port';
import {
  AttachmentStatus,
  ConversationStatus,
  ConversationType,
  MessageStatus,
  ParticipantRole,
  ParticipantStatus,
} from '../../src/database/domain/enums';
import { MessagesService } from '../../src/messages/application/messages.service';
import { MessageRepositoryPort } from '../../src/messages/domain/message.repository.port';
import {
  assertConversationWritable as messageAssertWritable,
  isConversationWritable as messageIsWritable,
} from '../../src/messages/domain/message-policy';

const VALID_SHA = 'a'.repeat(64);
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);

const ALL_STATUSES = [
  ConversationStatus.ACTIVE,
  ConversationStatus.CLOSED,
  ConversationStatus.BLOCKED,
  ConversationStatus.ARCHIVED,
] as const;

const buyer: ActorContext = {
  userId: 'buyer-1',
  roles: ['BUYER'],
  permissions: [],
  shopScope: [],
};

const seller: ActorContext = {
  userId: 'seller-1',
  roles: ['SELLER'],
  permissions: [],
  shopScope: ['shop-1'],
};

const outsider: ActorContext = {
  userId: 'outsider-99',
  roles: ['BUYER'],
  permissions: [],
  shopScope: [],
};

function createHarness(status: ConversationStatus, options?: { missingConv?: boolean }) {
  const now = new Date();
  const existingMessage = {
    _id: 'msg-1',
    conversation_id: 'cv-1',
    sequence: 1,
    sender_id: buyer.userId,
    body: 'Hello with image',
    attachment_ids: ['att-ready-1'],
    status: MessageStatus.ACCEPTED,
    version: 1,
    idempotency_key: 'idem-1',
    idempotency_payload_hash: null,
    client_message_id: null,
    created_at: now,
    updated_at: now,
  };
  const readyAttachment = {
    _id: 'att-ready-1',
    conversation_id: 'cv-1',
    content_type: 'image/png',
    size_bytes: 1024,
    status: AttachmentStatus.READY,
    public_url: 'https://cdn.taca.vn/conversations/cv-1/att-ready-1.png',
  };
  const uploadingAttachment = {
    _id: 'att-up-1',
    media_id: 'med-1',
    conversation_id: 'cv-1',
    message_id: null,
    uploader_id: buyer.userId,
    object_key: 'conversations/cv-1/att-up-1.png',
    content_type: 'image/png',
    size_bytes: 1024,
    sha256: VALID_SHA,
    status: AttachmentStatus.UPLOADING,
    sort_order: 0,
    created_at: now,
    updated_at: now,
  };

  const convRepo: jest.Mocked<Partial<IConversationRepository>> = {
    findById: jest.fn().mockResolvedValue(
      options?.missingConv
        ? null
        : {
            conversation: {
              _id: 'cv-1',
              type: ConversationType.BUYER_SELLER,
              status,
              participant_key: 'pk-1',
              context_type: null,
              context_id: null,
              context_label: null,
              shop_id: 'shop-1',
              shop_name: 'Shop 1',
              shop_logo_url: null,
              last_message_sequence: 1,
              last_message_preview: 'Hello with image',
              last_message_sender_id: buyer.userId,
              last_message_at: now,
              created_by: buyer.userId,
            },
            participants: [
              {
                _id: 'pt-1',
                conversation_id: 'cv-1',
                user_id: buyer.userId,
                display_name: 'Buyer',
                shop_id: null,
                role: ParticipantRole.BUYER,
                status: ParticipantStatus.ACTIVE,
                joined_at: now,
                left_at: null,
              },
              {
                _id: 'pt-2',
                conversation_id: 'cv-1',
                user_id: seller.userId,
                display_name: 'Seller',
                shop_id: 'shop-1',
                role: ParticipantRole.SELLER,
                status: ParticipantStatus.ACTIVE,
                joined_at: now,
                left_at: null,
              },
            ],
            actorReadState: null,
          },
    ),
  };

  const messageRepo: jest.Mocked<Partial<MessageRepositoryPort>> = {
    findConversationAccess: jest.fn().mockResolvedValue(
      options?.missingConv
        ? null
        : {
            _id: 'cv-1',
            type: ConversationType.BUYER_SELLER,
            status,
            shop_id: 'shop-1',
            last_message_sequence: 1,
            activeParticipantUserIds: [buyer.userId, seller.userId],
          },
    ),
    findMessageById: jest.fn().mockResolvedValue(existingMessage),
    listMessages: jest.fn().mockResolvedValue({
      messages: [existingMessage],
      attachmentsById: new Map([['att-ready-1', readyAttachment]]),
      recipientReadState: null,
      hasMore: false,
    }),
    sendMessageAtomically: jest.fn().mockResolvedValue({
      created: true,
      message: { ...existingMessage, _id: 'msg-2', sequence: 2 },
      attachments: [],
      recipientReadState: null,
    }),
    editMessageAtomically: jest.fn().mockResolvedValue({
      message: { ...existingMessage, body: 'Edited', status: MessageStatus.EDITED, version: 2 },
      attachments: [readyAttachment],
      recipientReadState: null,
    }),
    softDeleteMessageAtomically: jest.fn().mockResolvedValue({
      message: { ...existingMessage, body: null, status: MessageStatus.DELETED, version: 2 },
      recipientReadState: null,
    }),
  };

  const attachmentRepo: jest.Mocked<Partial<AttachmentRepositoryPort>> = {
    createUploadingAttachment: jest.fn().mockResolvedValue(uploadingAttachment),
    findById: jest.fn().mockImplementation(async (id: string) => {
      if (id === uploadingAttachment._id) {
        return uploadingAttachment;
      }
      return null;
    }),
    claimForScanning: jest.fn().mockResolvedValue({
      ...uploadingAttachment,
      status: AttachmentStatus.SCANNING,
    }),
    updateStatus: jest.fn().mockImplementation(async (_id: string, nextStatus: AttachmentStatus) => ({
      ...uploadingAttachment,
      status: nextStatus,
    })),
  };

  const objectStorage: jest.Mocked<Partial<ObjectStoragePort>> = {
    createPresignedPutUrl: jest.fn().mockResolvedValue('http://localhost:9000/signed-put'),
    headObject: jest.fn().mockResolvedValue({
      contentLength: 1024,
      contentType: 'image/png',
      etag: '"e1"',
    }),
    readObjectHeadBytes: jest.fn().mockResolvedValue(PNG_MAGIC),
    deleteObject: jest.fn().mockResolvedValue(undefined),
  };

  const configService = {
    get: jest.fn().mockReturnValue(undefined),
  } as unknown as ConfigService;

  return {
    messagesService: new MessagesService(messageRepo as MessageRepositoryPort),
    attachmentsService: new AttachmentsService(
      convRepo as IConversationRepository,
      attachmentRepo as AttachmentRepositoryPort,
      objectStorage as ObjectStoragePort,
      configService,
    ),
    messageRepo,
    attachmentRepo,
    objectStorage,
  };
}

describe('Conversation Status Access Policy Matrix (Unit)', () => {
  it('shares a single writable policy between conversation-policy and message-policy', () => {
    expect(WRITABLE_CONVERSATION_STATUSES).toEqual([ConversationStatus.ACTIVE]);
    expect(messageAssertWritable).toBe(assertConversationWritable);
    expect(messageIsWritable).toBe(isConversationWritable);

    for (const status of ALL_STATUSES) {
      const expectedWritable = status === ConversationStatus.ACTIVE;
      expect(isConversationWritable(status)).toBe(expectedWritable);
      if (expectedWritable) {
        expect(() => assertConversationWritable('cv-1', status)).not.toThrow();
      } else {
        expect(() => assertConversationWritable('cv-1', status)).toThrow(
          expect.objectContaining({
            code: MessageErrorCode.CONVERSATION_CLOSED,
            httpStatus: HttpStatus.CONFLICT,
          }),
        );
      }
    }
  });

  describe.each(ALL_STATUSES)('Status = %s', (status) => {
    const isWritable = status === ConversationStatus.ACTIVE;

    it('allows reading existing messages and embedded READY attachment metadata', async () => {
      const { messagesService } = createHarness(status);
      const res = await messagesService.listMessages(buyer, 'cv-1', { limit: 20 });
      expect(res.items).toHaveLength(1);
      expect(res.items[0].attachments).toHaveLength(1);
      expect(res.items[0].attachments[0].url).toBe(
        'https://cdn.taca.vn/conversations/cv-1/att-ready-1.png',
      );
    });

    it(`${isWritable ? 'allows' : 'blocks'} sendMessage, editMessage, deleteMessage consistently`, async () => {
      const { messagesService, messageRepo } = createHarness(status);

      const sendPromise = messagesService.sendMessage(
        buyer,
        'cv-1',
        { body: 'Test body' },
        `idem-send-${status}`,
      );
      const editPromise = messagesService.editMessage(buyer, 'msg-1', {
        version: 1,
        body: 'Edited body',
      });
      const deletePromise = messagesService.deleteMessage(buyer, 'msg-1', { version: 1 });

      if (isWritable) {
        await expect(sendPromise).resolves.toMatchObject({ created: true });
        await expect(editPromise).resolves.toMatchObject({ moderation_status: MessageStatus.EDITED });
        await expect(deletePromise).resolves.toMatchObject({ deleted: true });
      } else {
        for (const p of [sendPromise, editPromise, deletePromise]) {
          await expect(p).rejects.toMatchObject({
            code: MessageErrorCode.CONVERSATION_CLOSED,
            httpStatus: HttpStatus.CONFLICT,
          });
        }
        expect(messageRepo.sendMessageAtomically).not.toHaveBeenCalled();
        expect(messageRepo.editMessageAtomically).not.toHaveBeenCalled();
        expect(messageRepo.softDeleteMessageAtomically).not.toHaveBeenCalled();
      }
    });

    it(`${isWritable ? 'allows' : 'blocks'} attachment upload-url and complete consistently`, async () => {
      const { attachmentsService, attachmentRepo, objectStorage } = createHarness(status);

      const uploadPromise = attachmentsService.createUploadUrl(buyer, 'cv-1', {
        content_type: 'image/png',
        size_bytes: 1024,
        sha256: VALID_SHA,
      });
      const completePromise = attachmentsService.completeAttachment(buyer, 'att-up-1', {
        object_key: 'conversations/cv-1/att-up-1.png',
        sha256: VALID_SHA,
      });

      if (isWritable) {
        await expect(uploadPromise).resolves.toMatchObject({ status: AttachmentStatus.UPLOADING });
        await expect(completePromise).resolves.toMatchObject({ status: AttachmentStatus.READY });
      } else {
        await expect(uploadPromise).rejects.toMatchObject({
          code: MessageErrorCode.CONVERSATION_CLOSED,
          httpStatus: HttpStatus.CONFLICT,
        });
        await expect(completePromise).rejects.toMatchObject({
          code: MessageErrorCode.CONVERSATION_CLOSED,
          httpStatus: HttpStatus.CONFLICT,
        });
        expect(objectStorage.createPresignedPutUrl).not.toHaveBeenCalled();
        expect(attachmentRepo.createUploadingAttachment).not.toHaveBeenCalled();
        expect(attachmentRepo.claimForScanning).not.toHaveBeenCalled();
        expect(attachmentRepo.updateStatus).not.toHaveBeenCalled();
      }
    });

    it('denies outsider with 403 MESSAGE_FORBIDDEN (never leaking conversation status as 409)', async () => {
      const { messagesService, attachmentsService } = createHarness(status);

      await expect(messagesService.listMessages(outsider, 'cv-1', { limit: 10 })).rejects.toMatchObject(
        {
          code: MessageErrorCode.MESSAGE_FORBIDDEN,
          httpStatus: HttpStatus.FORBIDDEN,
        },
      );
      await expect(
        messagesService.sendMessage(outsider, 'cv-1', { body: 'Hi' }, `idem-out-${status}`),
      ).rejects.toMatchObject({
        code: MessageErrorCode.MESSAGE_FORBIDDEN,
        httpStatus: HttpStatus.FORBIDDEN,
      });
      await expect(
        attachmentsService.createUploadUrl(outsider, 'cv-1', {
          content_type: 'image/png',
          size_bytes: 1024,
          sha256: VALID_SHA,
        }),
      ).rejects.toMatchObject({
        code: MessageErrorCode.MESSAGE_FORBIDDEN,
        httpStatus: HttpStatus.FORBIDDEN,
      });
      await expect(
        attachmentsService.completeAttachment(outsider, 'att-up-1', {
          object_key: 'conversations/cv-1/att-up-1.png',
          sha256: VALID_SHA,
        }),
      ).rejects.toMatchObject({
        code: MessageErrorCode.MESSAGE_FORBIDDEN,
        httpStatus: HttpStatus.FORBIDDEN,
      });
    });
  });

  it('denies non-owner from completing another participant attachment with 403', async () => {
    const { attachmentsService } = createHarness(ConversationStatus.ACTIVE);
    await expect(
      attachmentsService.completeAttachment(seller, 'att-up-1', {
        object_key: 'conversations/cv-1/att-up-1.png',
        sha256: VALID_SHA,
      }),
    ).rejects.toMatchObject({
      code: MessageErrorCode.MESSAGE_FORBIDDEN,
      httpStatus: HttpStatus.FORBIDDEN,
    });
  });

  it('returns 404 CONVERSATION_NOT_FOUND when conversation does not exist', async () => {
    const { messagesService, attachmentsService } = createHarness(ConversationStatus.ACTIVE, {
      missingConv: true,
    });

    await expect(messagesService.listMessages(buyer, 'cv-missing', { limit: 10 })).rejects.toMatchObject(
      {
        code: MessageErrorCode.CONVERSATION_NOT_FOUND,
        httpStatus: HttpStatus.NOT_FOUND,
      },
    );
    await expect(
      messagesService.sendMessage(buyer, 'cv-missing', { body: 'Hi' }, 'idem-miss'),
    ).rejects.toMatchObject({
      code: MessageErrorCode.CONVERSATION_NOT_FOUND,
      httpStatus: HttpStatus.NOT_FOUND,
    });
    await expect(
      attachmentsService.createUploadUrl(buyer, 'cv-missing', {
        content_type: 'image/png',
        size_bytes: 1024,
        sha256: VALID_SHA,
      }),
    ).rejects.toMatchObject({
      code: MessageErrorCode.CONVERSATION_NOT_FOUND,
      httpStatus: HttpStatus.NOT_FOUND,
    });
    await expect(
      attachmentsService.completeAttachment(buyer, 'att-up-1', {
        object_key: 'conversations/cv-1/att-up-1.png',
        sha256: VALID_SHA,
      }),
    ).rejects.toMatchObject({
      code: MessageErrorCode.CONVERSATION_NOT_FOUND,
      httpStatus: HttpStatus.NOT_FOUND,
    });
  });

  it('returns 400 MESSAGE_ATTACHMENT_INVALID (not 500) when attachment does not exist', async () => {
    const { attachmentsService } = createHarness(ConversationStatus.ACTIVE);
    try {
      await attachmentsService.completeAttachment(buyer, 'att-missing', {
        object_key: 'conversations/cv-1/att-missing.png',
        sha256: VALID_SHA,
      });
      throw new Error('Expected DomainException');
    } catch (err) {
      expect(err).toBeInstanceOf(DomainException);
      expect((err as DomainException).code).toBe(MessageErrorCode.MESSAGE_ATTACHMENT_INVALID);
      expect((err as DomainException).httpStatus).toBe(HttpStatus.BAD_REQUEST);
    }
  });
});
