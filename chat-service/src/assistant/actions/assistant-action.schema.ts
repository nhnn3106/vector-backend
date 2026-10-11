import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema } from 'mongoose';

export type AssistantActionType = 'CREATE_ORDER' | 'CREATE_ORDERS_BATCH' | 'CREATE_WITHDRAWAL';

/**
 * PENDING  — chờ người dùng bấm xác nhận (sửa được trên thẻ).
 * EXECUTING — đang thực hiện (chỉ một lượt nhờ chuyển trạng thái nguyên tử).
 * PARTIAL  — đợt nhiều đơn mới tạo được một phần; xác nhận lại để làm tiếp phần còn lại.
 * (Lệnh rút tiền chưa rõ kết quả thì quay về PENDING; xác nhận lại sẽ đối chiếu trước khi gửi.)
 * DONE / FAILED / CANCELED / EXPIRED — kết thúc.
 */
export type AssistantActionStatus = 'PENDING' | 'EXECUTING' | 'PARTIAL' | 'DONE' | 'FAILED' | 'CANCELED' | 'EXPIRED';

/** Nháp hết hạn nếu bỏ đó quá lâu (báo giá chỉ giữ 10 phút; mỗi lần sửa/xác nhận gia hạn lại). */
export const ACTION_TTL_MS = 30 * 60 * 1000;

/**
 * Một thao tác thay đổi dữ liệu do trợ lý AI soạn. AI chỉ tạo bản ghi này
 * (status PENDING); việc thật chỉ chạy khi chính người dùng bấm nút xác nhận
 * trên giao diện — không bao giờ theo câu chữ trong hội thoại.
 */
@Schema({ timestamps: true, collection: 'assistant_actions' })
export class AssistantAction extends Document {
  @Prop({ required: true, index: true })
  userId: string;

  @Prop({ required: true, index: true })
  conversationId: string;

  @Prop({ required: true, enum: ['CREATE_ORDER', 'CREATE_ORDERS_BATCH', 'CREATE_WITHDRAWAL'] })
  type: AssistantActionType;

  @Prop({ required: true, enum: ['PENDING', 'EXECUTING', 'PARTIAL', 'DONE', 'FAILED', 'CANCELED', 'EXPIRED'] })
  status: AssistantActionStatus;

  /** Dữ liệu nháp riêng của từng loại thao tác (gồm cả trạng thái gửi đi của từng phần). */
  @Prop({ type: MongooseSchema.Types.Mixed, required: true })
  draft: any;

  @Prop({ type: MongooseSchema.Types.Mixed })
  result?: any;

  /** Lỗi/ghi chú của lần thực hiện gần nhất, hiện trên thẻ. */
  @Prop()
  error?: string;

  @Prop({ required: true })
  expiresAt: Date;

  updatedAt?: Date;
  createdAt?: Date;
}

export const AssistantActionSchema = SchemaFactory.createForClass(AssistantAction);
