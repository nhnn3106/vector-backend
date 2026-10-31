import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export type ChatMessageKind = 'TEXT' | 'CALL';
export type CallLogStatus = 'COMPLETED' | 'MISSED' | 'REJECTED';

@Schema({ timestamps: true })
export class ChatMessage extends Document {
  /** Hội thoại theo đơn (doanh nghiệp ↔ tài xế). Có đúng một trong orderId / incidentId. */
  @Prop()
  orderId?: string;

  /** Hội thoại theo sự cố (tài xế ↔ quản trị viên) — doanh nghiệp không thấy. */
  @Prop()
  incidentId?: string;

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
ChatMessageSchema.index({ incidentId: 1, createdAt: 1 });
ChatMessageSchema.pre('validate', function (next) {
  if (!this.orderId === !this.incidentId) {
    next(new Error('A chat message belongs to exactly one order or one incident.'));
    return;
  }
  next();
});
