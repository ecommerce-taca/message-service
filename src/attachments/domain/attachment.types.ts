import { AttachmentStatus } from '../../database/domain/enums';

export interface ObjectHeadResult {
  contentLength: number;
  contentType: string | null;
  etag: string | null;
}

export interface PersistedAttachmentDoc {
  _id: string;
  media_id: string;
  conversation_id: string;
  message_id: string | null;
  uploader_id: string;
  object_key: string;
  content_type: string;
  size_bytes: number;
  sha256: string;
  status: AttachmentStatus;
  sort_order: number;
  created_at: Date;
  updated_at: Date;
}

export interface UploadUrlView {
  attachment_id: string;
  object_key: string;
  upload_url: string;
  expires_at: string;
  status: AttachmentStatus;
}

export interface CompletedAttachmentView {
  attachment_id: string;
  status: AttachmentStatus;
  content_type: string;
  size_bytes: number;
  url: string;
}
