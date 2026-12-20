import { ObjectHeadResult } from './attachment.types';

export const OBJECT_STORAGE_PORT = Symbol('OBJECT_STORAGE_PORT');

export interface ObjectStoragePort {
  createPresignedPutUrl(params: {
    objectKey: string;
    contentType: string;
    sizeBytes: number;
    expiresInSec: number;
  }): Promise<string>;
  headObject(objectKey: string): Promise<ObjectHeadResult | null>;
  readObjectHeadBytes(objectKey: string, maxBytes: number): Promise<Buffer | null>;
  deleteObject(objectKey: string): Promise<void>;
}
