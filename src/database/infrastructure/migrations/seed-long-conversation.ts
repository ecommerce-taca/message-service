import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import mongoose from 'mongoose';
import { loadAppConfig } from '../../../config/app-config';
import {
  ContextType,
  ConversationStatus,
  ConversationType,
  MessageStatus,
  ParticipantRole,
  ParticipantStatus,
  buildDeterministicParticipantKey,
} from '../../domain/enums';
import { SEED_IDS } from './seed-fixture.data';

export const LONG_DEMO_IDS = {
  conversationId: 'cv-01912fc0-0000-7000-8000-000000000010',
  shopId: 'shop-01912f31-0000-7000-8000-000000000010',
  shopName: 'Anker Official Store',
  productId: 'prod-anker-737-24k',
  productLabel: 'Pin dự phòng Anker 737 PowerCore 24K 140W',
};

function loadDotEnvIfPresent(): void {
  const envPath = resolve(process.cwd(), '.env');
  if (!existsSync(envPath)) {
    return;
  }
  const content = readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

interface RawDialogueTurn {
  sender: 'buyer' | 'seller';
  body: string | null;
  status?: MessageStatus;
  version?: number;
  attachmentIds?: string[];
  minutesOffset: number;
}

const LONG_DIALOGUE: RawDialogueTurn[] = [
  { sender: 'buyer', body: 'Chào shop, pin dự phòng Anker 737 PowerCore 24K 140W còn sẵn hàng ở kho TP.HCM không ạ?', minutesOffset: 0 },
  { sender: 'seller', body: 'Chào bạn Minh Khang! Dạ mẫu Anker 737 24K 140W bên mình đang sẵn hàng chính hãng tại kho TP.HCM ạ.', minutesOffset: 2 },
  { sender: 'buyer', body: 'Pin này có sạc nhanh được cho MacBook Pro 16 inch M3 Pro không shop? Mình hay đi công tác nên cần công suất ổn định.', minutesOffset: 4 },
  { sender: 'seller', body: 'Dạ hoàn toàn được ạ! Cổng USB-C1 hỗ trợ PD 3.1 công suất tối đa 140W, sạc MacBook Pro 16 inch từ 0% lên 50% chỉ khoảng 30 phút.', minutesOffset: 6 },
  { sender: 'buyer', body: 'Còn nếu mình sạc cùng lúc 1 laptop và 1 iPhone 15 Pro thì công suất chia như thế nào?', minutesOffset: 8 },
  { sender: 'seller', body: 'Khi cắm đồng thời 2 cổng USB-C, tổng công suất vẫn giữ mức 140W (chia thông minh khoảng 100W + 40W hoặc 110W + 30W tùy thiết bị).', minutesOffset: 10 },
  { sender: 'buyer', body: 'Trong hộp có kèm sẵn cáp sạc C-to-C 140W chưa shop, hay mình phải mua thêm?', minutesOffset: 12 },
  {
    sender: 'seller',
    body: 'Dạ trong hộp có sẵn cáp USB-C to USB-C 140W dài 0.6m và túi vải đựng pin chính hãng ạ (đã cập nhật lại chiều dài cáp chính xác).',
    status: MessageStatus.EDITED,
    version: 2,
    minutesOffset: 14,
  },
  { sender: 'buyer', body: 'Pin 24.000mAh tương đương bao nhiêu Wh? Mình mang lên máy bay nội địa và quốc tế có bị giữ lại không?', minutesOffset: 17 },
  { sender: 'seller', body: 'Dung lượng định mức là 86.4Wh, nhỏ hơn giới hạn 100Wh của hàng không nên bạn mang hành lý xách tay lên máy bay hoàn toàn hợp lệ ạ.', minutesOffset: 19 },
  { sender: 'buyer', body: 'Chế độ bảo hành của shop thế nào ạ? Có bảo hành điện tử theo serial không?', minutesOffset: 22 },
  { sender: 'seller', body: 'Bảo hành chính hãng 18 tháng 1 đổi 1 nếu lỗi nhà sản xuất. Bạn chỉ cần quét mã QR tem bảo hành trên hộp là kích hoạt điện tử ngay.', minutesOffset: 24 },
  { sender: 'buyer', body: 'Hiện tại giá trên sàn đang là 2.490.000đ, shop có mã giảm giá nào cho khách mua hôm nay không?', minutesOffset: 27 },
  { sender: 'seller', body: 'Dạ shop vừa gửi bạn voucher ANKER150 giảm thêm 150.000đ cho đơn từ 2 triệu, áp dụng chung được với mã freeship của Taca ạ!', minutesOffset: 29 },
  { sender: 'buyer', body: null, status: MessageStatus.DELETED, version: 2, minutesOffset: 31 },
  { sender: 'buyer', body: 'Xin lỗi mình gõ nhầm dòng trên. Nếu mình đặt hỏa tốc ngay bây giờ về TP. Thủ Đức thì khoảng mấy giờ nhận được?', minutesOffset: 32 },
  { sender: 'seller', body: 'Nếu bạn lên đơn trước 16h, kho đóng gói trong 15 phút và giao hỏa tốc trong khoảng 1.5 - 2 tiếng là tới TP. Thủ Đức ạ.', minutesOffset: 34 },
  { sender: 'buyer', body: 'Tuyệt vời! Mình vừa đặt đơn #TACA-20261219-8842 rồi nhé. Nhờ shop kiểm tra seal kỹ và bọc chống sốc cẩn thận giúp mình.', minutesOffset: 38 },
  {
    sender: 'seller',
    body: 'Shop đã nhận đơn #TACA-20261219-8842! Mình gửi bạn ảnh sản phẩm nguyên seal và phiếu bảo hành trước khi đóng gói nhé.',
    attachmentIds: [SEED_IDS.attReady],
    minutesOffset: 41,
  },
  { sender: 'buyer', body: 'Mình thấy ảnh rõ ràng lắm, hộp nguyên seal đẹp. Cảm ơn shop hỗ trợ siêu nhanh!', minutesOffset: 43 },
  { sender: 'seller', body: 'Dạ shop đã bàn giao cho shipper hỏa tốc. Dự kiến khoảng 1 tiếng nữa shipper sẽ gọi bạn nhận hàng nhé.', minutesOffset: 46 },
  { sender: 'seller', body: 'Mẹo nhỏ khi mới nhận pin: bạn cắm sạc đầy 100% lần đầu bằng củ sạc PD >= 65W để màn hình LCD cân chỉnh dung lượng chuẩn nhất ạ.', minutesOffset: 48 },
  { sender: 'seller', body: 'Ngoài ra màn hình thông minh trên thân pin có thể bấm nút bên hông để xem nhiệt độ lõi pin và số chu kỳ sạc đó bạn.', minutesOffset: 50 },
  { sender: 'seller', body: 'Nếu khi nhận hàng có bất kỳ vấn đề gì về ngoại quan hay công suất sạc, bạn nhắn trực tiếp ở đây để shop hỗ trợ 1-1 ngay nhé!', minutesOffset: 52 },
];

async function main(): Promise<void> {
  loadDotEnvIfPresent();
  const config = loadAppConfig();
  if (!config.mongoUri) {
    throw new Error('MONGO_URI is required to inject long demo conversation');
  }

  const conn = await mongoose.connect(config.mongoUri);
  try {
    const db = conn.connection.db;
    if (!db) {
      throw new Error('MongoDB connection db handle is unavailable');
    }

    const baseTime = new Date('2026-12-19T14:00:00.000Z');
    const lastTurn = LONG_DIALOGUE[LONG_DIALOGUE.length - 1];
    const lastAt = new Date(baseTime.getTime() + lastTurn.minutesOffset * 60_000);
    const totalMessages = LONG_DIALOGUE.length;

    const participantKey = buildDeterministicParticipantKey({
      type: ConversationType.BUYER_SELLER,
      participantUserIds: [SEED_IDS.buyerId, SEED_IDS.sellerId],
      shopId: LONG_DEMO_IDS.shopId,
      contextType: ContextType.PRODUCT,
      contextId: LONG_DEMO_IDS.productId,
    });

    await db.collection('conversations').replaceOne(
      { _id: LONG_DEMO_IDS.conversationId as never },
      {
        _id: LONG_DEMO_IDS.conversationId,
        type: ConversationType.BUYER_SELLER,
        status: ConversationStatus.ACTIVE,
        participant_key: participantKey,
        context_type: ContextType.PRODUCT,
        context_id: LONG_DEMO_IDS.productId,
        context_label: LONG_DEMO_IDS.productLabel,
        shop_id: LONG_DEMO_IDS.shopId,
        shop_name: LONG_DEMO_IDS.shopName,
        shop_logo_url: 'https://cdn.taca.vn/shops/anker-official-logo.png',
        last_message_sequence: totalMessages,
        last_message_preview: lastTurn.body,
        last_message_sender_id: SEED_IDS.sellerId,
        last_message_at: lastAt,
        created_by: SEED_IDS.buyerId,
        created_at: baseTime,
        updated_at: lastAt,
      } as never,
      { upsert: true },
    );

    const participants = [
      {
        conversation_id: LONG_DEMO_IDS.conversationId,
        user_id: SEED_IDS.buyerId,
        role: ParticipantRole.BUYER,
        display_name: 'Nguyễn Minh Khang',
        status: ParticipantStatus.ACTIVE,
        muted: false,
        joined_at: baseTime,
        left_at: null,
        updated_at: lastAt,
      },
      {
        conversation_id: LONG_DEMO_IDS.conversationId,
        user_id: SEED_IDS.sellerId,
        role: ParticipantRole.SELLER,
        display_name: LONG_DEMO_IDS.shopName,
        status: ParticipantStatus.ACTIVE,
        muted: false,
        joined_at: baseTime,
        left_at: null,
        updated_at: lastAt,
      },
    ];

    for (const p of participants) {
      await db.collection('participants').updateOne(
        { conversation_id: p.conversation_id, user_id: p.user_id },
        { $set: p },
        { upsert: true },
      );
    }

    for (let i = 0; i < LONG_DIALOGUE.length; i += 1) {
      const turn = LONG_DIALOGUE[i];
      const seq = i + 1;
      const msgId = `msg-long-${String(seq).padStart(2, '0')}`;
      const createdAt = new Date(baseTime.getTime() + turn.minutesOffset * 60_000);
      await db.collection('messages').replaceOne(
        { _id: msgId as never },
        {
          _id: msgId,
          conversation_id: LONG_DEMO_IDS.conversationId,
          sequence: seq,
          sender_id: turn.sender === 'buyer' ? SEED_IDS.buyerId : SEED_IDS.sellerId,
          body: turn.body,
          attachment_ids: turn.attachmentIds ?? [],
          status: turn.status ?? MessageStatus.ACCEPTED,
          version: turn.version ?? 1,
          idempotency_key: `idem-long-${String(seq).padStart(2, '0')}`,
          idempotency_payload_hash: null,
          client_message_id: null,
          created_at: createdAt,
          updated_at: createdAt,
        } as never,
        { upsert: true },
      );
    }

    const readStates = [
      {
        conversation_id: LONG_DEMO_IDS.conversationId,
        user_id: SEED_IDS.buyerId,
        delivered_sequence: totalMessages,
        last_read_sequence: totalMessages - 3, // 3 tin chưa đọc để test unread_count = 3
        delivered_at: lastAt,
        read_at: new Date(baseTime.getTime() + 46 * 60_000),
        updated_at: lastAt,
      },
      {
        conversation_id: LONG_DEMO_IDS.conversationId,
        user_id: SEED_IDS.sellerId,
        delivered_sequence: totalMessages,
        last_read_sequence: totalMessages, // Seller đã đọc hết -> unread_count = 0
        delivered_at: lastAt,
        read_at: lastAt,
        updated_at: lastAt,
      },
    ];

    for (const rs of readStates) {
      await db.collection('read_states').updateOne(
        { conversation_id: rs.conversation_id, user_id: rs.user_id },
        { $set: rs },
        { upsert: true },
      );
    }

    process.stdout.write(
      JSON.stringify({
        event: 'db.seed.long_conversation.completed',
        conversation_id: LONG_DEMO_IDS.conversationId,
        message_count: totalMessages,
        buyer_unread_count: 3,
        seller_unread_count: 0,
      }) + '\n',
    );
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err: unknown) => {
  process.stderr.write(
    JSON.stringify({
      event: 'db.seed.long_conversation.failed',
      message: err instanceof Error ? err.message : String(err),
    }) + '\n',
  );
  process.exit(1);
});
