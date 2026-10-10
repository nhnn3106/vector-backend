import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export type AssistantScope = 'BUSINESS' | 'ADMIN';

/** Một lượt hội thoại đã hiển thị cho người dùng (không lưu payload nội bộ của tool). */
@Schema({ _id: true, timestamps: { createdAt: true, updatedAt: false } })
export class AssistantMessage {
  @Prop({ required: true, enum: ['user', 'assistant'] })
  role: 'user' | 'assistant';

  @Prop({ required: true })
  content: string;

  /** Tên các tool agent đã gọi để trả lời lượt này, để giao diện ghi "Đã tra cứu ...". */
  @Prop({ type: [String], default: [] })
  toolsUsed: string[];

  /** File người dùng đính kèm vào lượt hỏi (id trong assistant_files); kind DOCUMENT = ảnh/PDF. */
  @Prop({ type: [{ id: String, fileName: String, kind: String, _id: false }], default: [] })
  attachments: { id: string; fileName: string; kind?: 'TABLE' | 'DOCUMENT' }[];

  /** Thẻ thao tác (assistant_actions) AI soạn trong lượt trả lời này. */
  @Prop({ type: [String], default: [] })
  actionIds: string[];

  /** File trợ lý tạo ra để tải về trong lượt trả lời này. */
  @Prop({ type: [{ id: String, fileName: String, _id: false }], default: [] })
  files: { id: string; fileName: string }[];

  /** Thẻ báo cáo tài chính (bảng kê theo kỳ) trong lượt trả lời này. */
  @Prop({ type: [{ kind: String, fromDate: String, toDate: String, _id: false }], default: [] })
  reports: { kind: 'STATEMENT'; fromDate: string; toDate: string }[];

  createdAt?: Date;
}

export const AssistantMessageSchema = SchemaFactory.createForClass(AssistantMessage);

@Schema({ timestamps: true, collection: 'assistant_conversations' })
export class AssistantConversation extends Document {
  /** Id người dùng IAM (claim sub). Mọi truy vấn đều lọc theo trường này. */
  @Prop({ required: true, index: true })
  userId: string;

  @Prop({ required: true, enum: ['BUSINESS', 'ADMIN'] })
  scope: AssistantScope;

  @Prop({ required: true })
  title: string;

  @Prop({ type: [AssistantMessageSchema], default: [] })
  messages: AssistantMessage[];

  updatedAt?: Date;
}

export const AssistantConversationSchema = SchemaFactory.createForClass(AssistantConversation);
AssistantConversationSchema.index({ userId: 1, updatedAt: -1 });
