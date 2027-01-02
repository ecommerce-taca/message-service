import { IncomingMessage } from 'node:http';
import { WebSocket } from 'ws';
import { AttachmentsService } from '../../src/attachments/application/attachments.service';
import { AttachmentRepositoryPort } from '../../src/attachments/domain/attachment.repository.port';
import { ObjectStoragePort } from '../../src/attachments/domain/object-storage.port';
import { DomainException } from '../../src/common/errors/domain.exception';
import { ActorContext } from '../../src/common/security/actor-context';
import { canViewConversation, canWriteConversation } from '../../src/conversations/domain/conversation-policy';
import { IConversationRepository } from '../../src/conversations/domain/conversation.repository.port';
import {
  AttachmentStatus,
  ConversationStatus,
  ConversationType,
  ParticipantRole,
  ParticipantStatus,
} from '../../src/database/domain/enums';
import { resolveWsHandshakeActor } from '../../src/messages/presentation/messages-ws.gateway';
import { InMemoryRealtimeHub } from '../../src/realtime/infrastructure/in-memory-realtime-hub';
import { ConfigService } from '@nestjs/config';

describe('Chat AuthZ, Realtime & UX Enhancements (P1-05 + ShopScope + Inbox Sync)', () => {
  describe('canWriteConversation vs canViewConversation', () => {
    const buyerActor: ActorContext = { userId: 'buyer-1', roles: ['BUYER'], permissions: [], shopScope: [] };
    const shopStaffActor: ActorContext = {
      userId: 'staff-2',
      roles: ['SELLER'],
      permissions: [],
      shopScope: ['shop-abc'],
    };
    const supportActor: ActorContext = {
      userId: 'support-1',
      roles: ['SUPPORT_AGENT'],
      permissions: [],
      shopScope: [],
    };
    const strangerActor: ActorContext = { userId: 'stranger-9', roles: ['BUYER'], permissions: [], shopScope: [] };

    it('allows shopScope staff to write even when not explicitly listed in participants', () => {
      expect(
        canWriteConversation({
          actor: shopStaffActor,
          conversationType: ConversationType.BUYER_SELLER,
          conversationShopId: 'shop-abc',
          activeParticipantUserIds: ['buyer-1', 'shop:shop-abc'],
        }),
      ).toBe(true);
    });

    it('keeps Support read-only on BUYER_SELLER conversations while allowing write on SUPPORT conversations', () => {
      expect(
        canViewConversation({
          actor: supportActor,
          conversationShopId: 'shop-abc',
          activeParticipantUserIds: ['buyer-1', 'seller-1'],
        }),
      ).toBe(true);

      expect(
        canWriteConversation({
          actor: supportActor,
          conversationType: ConversationType.BUYER_SELLER,
          conversationShopId: 'shop-abc',
          activeParticipantUserIds: ['buyer-1', 'seller-1'],
        }),
      ).toBe(false);

      expect(
        canWriteConversation({
          actor: supportActor,
          conversationType: ConversationType.SUPPORT,
          conversationShopId: null,
          activeParticipantUserIds: ['buyer-1'],
        }),
      ).toBe(true);
    });

    it('blocks strangers and allows direct active participants', () => {
      expect(
        canWriteConversation({
          actor: strangerActor,
          conversationType: ConversationType.BUYER_SELLER,
          conversationShopId: 'shop-abc',
          activeParticipantUserIds: ['buyer-1'],
        }),
      ).toBe(false);
      expect(
        canWriteConversation({
          actor: buyerActor,
          conversationType: ConversationType.BUYER_SELLER,
          conversationShopId: 'shop-abc',
          activeParticipantUserIds: ['buyer-1'],
        }),
      ).toBe(true);
    });
  });

  describe('AttachmentsService.createUploadUrl (P1-05 Seller shopScope fix)', () => {
    const buildService = (convType: ConversationType = ConversationType.BUYER_SELLER) => {
      const convRepo: Partial<IConversationRepository> = {
        findById: jest.fn().mockResolvedValue({
          conversation: {
            _id: 'cv-1',
            type: convType,
            status: ConversationStatus.ACTIVE,
            shop_id: 'shop-abc',
            participant_key: 'k',
            context_type: null,
            context_id: null,
            context_label: null,
            shop_name: 'Shop ABC',
            shop_logo_url: null,
            last_message_sequence: 0,
            last_message_preview: null,
            last_message_sender_id: null,
            last_message_at: null,
            created_by: 'buyer-1',
          },
          participants: [
            {
              _id: 'pt-1',
              conversation_id: 'cv-1',
              user_id: 'buyer-1',
              display_name: null,
              shop_id: 'shop-abc',
              role: ParticipantRole.BUYER,
              status: ParticipantStatus.ACTIVE,
              joined_at: new Date(),
              left_at: null,
            },
            {
              _id: 'pt-2',
              conversation_id: 'cv-1',
              user_id: 'shop:shop-abc',
              display_name: null,
              shop_id: 'shop-abc',
              role: ParticipantRole.SELLER,
              status: ParticipantStatus.ACTIVE,
              joined_at: new Date(),
              left_at: null,
            },
          ],
          actorReadState: null,
        }),
      };
      const attachmentRepo: Partial<AttachmentRepositoryPort> = {
        createUploadingAttachment: jest.fn().mockResolvedValue({
          _id: 'att-1',
          conversation_id: 'cv-1',
          uploader_id: 'seller-staff-1',
          object_key: 'k',
          content_type: 'image/png',
          size_bytes: 1024,
          sha256: 'a'.repeat(64),
          status: AttachmentStatus.UPLOADING,
        }),
      };
      const objectStorage: Partial<ObjectStoragePort> = {
        createPresignedPutUrl: jest.fn().mockResolvedValue('http://localhost:9000/signed'),
      };
      const configService = {
        get: jest.fn().mockReturnValue(undefined),
      } as unknown as ConfigService;

      return new AttachmentsService(
        convRepo as IConversationRepository,
        attachmentRepo as AttachmentRepositoryPort,
        objectStorage as ObjectStoragePort,
        configService,
      );
    };

    it('allows Seller with matching shopScope to request upload URL even when participant is shop:<id>', async () => {
      const svc = buildService(ConversationType.BUYER_SELLER);
      const sellerActor: ActorContext = {
        userId: 'seller-staff-1',
        roles: ['SELLER'],
        permissions: [],
        shopScope: ['shop-abc'],
      };
      const res = await svc.createUploadUrl(sellerActor, 'cv-1', {
        content_type: 'image/png',
        size_bytes: 1024,
        sha256: 'a'.repeat(64),
      });
      expect(res.upload_url).toBe('http://localhost:9000/signed');
      expect(res.status).toBe(AttachmentStatus.UPLOADING);
    });

    it('rejects unrelated user without matching shopScope with 403', async () => {
      const svc = buildService(ConversationType.BUYER_SELLER);
      const otherSeller: ActorContext = {
        userId: 'seller-other',
        roles: ['SELLER'],
        permissions: [],
        shopScope: ['shop-other'],
      };
      await expect(
        svc.createUploadUrl(otherSeller, 'cv-1', {
          content_type: 'image/png',
          size_bytes: 1024,
          sha256: 'a'.repeat(64),
        }),
      ).rejects.toBeInstanceOf(DomainException);
    });
  });

  describe('InMemoryRealtimeHub.broadcastToUsersAndShop', () => {
    it('delivers conversation.updated to shopScope sockets not joined to room and deduplicates dual matches', () => {
      const hub = new InMemoryRealtimeHub();
      const buyerSent: string[] = [];
      const sellerSent: string[] = [];
      const makeSocket = (bucket: string[]) =>
        ({
          readyState: WebSocket.OPEN,
          send: (msg: string) => bucket.push(msg),
          close: jest.fn(),
        }) as unknown as WebSocket;

      const buyerWs = makeSocket(buyerSent);
      const sellerWs = makeSocket(sellerSent);

      hub.registerClient(buyerWs, 'buyer-1', []);
      hub.registerClient(sellerWs, 'seller-1', ['shop-abc']);

      hub.broadcastToUsersAndShop({
        userIds: ['buyer-1', 'seller-1'],
        shopId: 'shop-abc',
        excludeUserId: 'buyer-1',
        envelope: {
          event: 'conversation.updated',
          data: { conversation_id: 'cv-99', last_message_sequence: 5 },
          trace_id: 'tr-1',
          timestamp: new Date().toISOString(),
        },
      });

      expect(buyerSent).toHaveLength(0);
      expect(sellerSent).toHaveLength(1);
      expect(JSON.parse(sellerSent[0]).event).toBe('conversation.updated');

      hub.unregisterClient(sellerWs);
      hub.broadcastToUsersAndShop({
        userIds: [],
        shopId: 'shop-abc',
        envelope: {
          event: 'conversation.updated',
          data: { conversation_id: 'cv-99', last_message_sequence: 6 },
          trace_id: 'tr-2',
          timestamp: new Date().toISOString(),
        },
      });
      expect(sellerSent).toHaveLength(1);
    });
  });

  describe('resolveWsHandshakeActor shop scope', () => {
    it('rejects unsigned JWT claims and reads Gateway actor headers', () => {
      const payload = Buffer.from(
        JSON.stringify({
          sub: 'seller-99',
          role: 'SELLER',
          shop_scope: 'shop-1, shop-2',
          shop_ids: ['shop-2', 'shop-3'],
          exp: Math.floor(Date.now() / 1000) + 3600,
        }),
      ).toString('base64url');
      const token = `hdr.${payload}.sig`;
      const req = {
        headers: { 'sec-websocket-protocol': `bearer, ${token}` },
        url: '/ws/messages',
      } as unknown as IncomingMessage;

      expect(resolveWsHandshakeActor(req)).toBeNull();

      const actor = resolveWsHandshakeActor({
        headers: {
          'x-user-id': 'seller-99',
          'x-user-roles': 'SELLER',
          'x-user-shop-scope': 'shop-1, shop-2, shop-3',
        },
        url: '/ws/messages',
      } as unknown as IncomingMessage);
      expect(actor).not.toBeNull();
      expect(actor?.userId).toBe('seller-99');
      expect(actor?.roles).toEqual(['SELLER']);
      expect(actor?.shopScope).toEqual(['shop-1', 'shop-2', 'shop-3']);
    });
  });
});
