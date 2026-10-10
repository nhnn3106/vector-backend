import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

/** Hạn giữ file: đủ cho một phiên làm việc, sau đó Mongo tự xoá (TTL index). */
export const ASSISTANT_FILE_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * File người dùng đính kèm cho trợ lý (UPLOAD — bảng đã đọc với Excel/CSV, byte
 * gốc với ảnh/PDF) hoặc file trợ lý tạo ra để tải về (GENERATED — nội dung CSV).
 * Mọi truy vấn đều lọc theo userId: chỉ chủ file đọc/tải được.
 */
@Schema({ timestamps: true, collection: 'assistant_files' })
export class AssistantFile extends Document {
  @Prop({ required: true, index: true })
  userId: string;

  @Prop()
  conversationId?: string;

  @Prop({ required: true, enum: ['UPLOAD', 'GENERATED'] })
  origin: 'UPLOAD' | 'GENERATED';

  /** TABLE = Excel/CSV đã đọc thành bảng; DOCUMENT = ảnh/PDF giữ nguyên byte để gửi cho AI. */
  @Prop({ enum: ['TABLE', 'DOCUMENT'], default: 'TABLE' })
  kind: 'TABLE' | 'DOCUMENT';

  @Prop({ required: true })
  fileName: string;

  @Prop({ required: true })
  mimeType: string;

  @Prop({ required: true })
  size: number;

  @Prop()
  sha256?: string;

  @Prop({ type: [{ name: String, rows: [[String]], truncated: Boolean, _id: false }], default: undefined })
  sheets?: { name: string; rows: string[][]; truncated?: boolean }[];

  @Prop({ type: [String], default: [] })
  notices: string[];

  /** Nội dung file GENERATED (CSV UTF-8 có BOM). */
  @Prop()
  content?: string;

  /** Byte gốc của ảnh/PDF (tối đa 5 MB, tự xoá cùng bản ghi sau 24 giờ). */
  @Prop({ type: Buffer })
  data?: Buffer;

  @Prop({ required: true })
  expiresAt: Date;
}

export const AssistantFileSchema = SchemaFactory.createForClass(AssistantFile);
AssistantFileSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
