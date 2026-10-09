import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export type ChatMessageKind = 'TEXT' | 'CALL';
export type CallLogStatus = 'COMPLETED' | 'MISSED' | 'REJECTED';

@Schema({ timestamps: true })
export class ChatMessage extends Document {
  @Prop({ required: true })
  orderId: string;

  @Prop({ required: true })
  senderId: string;

  @Prop({ required: true })
  senderRole: string;

  @Prop({ required: true })
  content: string;

  /** CALL = dòng nhật ký cuộc gọi thoại (người gửi là người gọi), content là chữ dự phòng cho client cũ. */
  @Prop({ type: String, enum: ['TEXT', 'CALL'], default: 'TEXT' })
  kind: ChatMessageKind;

  @Prop({
    type: { status: { type: String, enum: ['COMPLETED', 'MISSED', 'REJECTED'] }, durationSec: Number },
    _id: false,
    default: undefined,
  })
  call?: { status: CallLogStatus; durationSec?: number };

  @Prop({ type: [String], default: [] })
  readBy: string[];
}

export const ChatMessageSchema = SchemaFactory.createForClass(ChatMessage);
ChatMessageSchema.index({ orderId: 1, createdAt: 1 });
