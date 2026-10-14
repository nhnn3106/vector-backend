import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema } from 'mongoose';

@Schema({ timestamps: true })
export class Notification extends Document {
  @Prop()
  eventId?: string;

  @Prop({ required: true })
  userId: string;

  @Prop({ required: true })
  title: string;

  @Prop({ required: true })
  body: string;

  /** Nội dung đầy đủ (nhiều dòng) cho màn chi tiết; ``body`` chỉ là tóm tắt hiện ở chuông/push. */
  @Prop()
  detail?: string;

  @Prop({ required: true })
  type: string;

  @Prop()
  messageKey?: string;

  @Prop({ type: MongooseSchema.Types.Mixed, default: {} })
  messageParams: Record<string, string | number>;

  @Prop({ type: MongooseSchema.Types.Mixed, default: {} })
  data: Record<string, unknown>;

  @Prop({ default: false })
  read: boolean;
}

export const NotificationSchema = SchemaFactory.createForClass(Notification);
NotificationSchema.index({ userId: 1, createdAt: -1 });
NotificationSchema.index(
  { eventId: 1 },
  { unique: true, partialFilterExpression: { eventId: { $type: 'string' } } },
);
