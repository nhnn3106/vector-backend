import { ConflictException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model } from 'mongoose';
import { AssistantFilesService } from '../files/assistant-files.service';
import { ApiCaller, getAvailableBalance } from '../orders/order-api';
import {
  executeOrderDraft,
  OrderActionDraft,
  OrderDraftError,
  OrderPatch,
  orderPreview,
  orderResultTable,
  orderSummaryForModel,
  reviseOrderDraft,
} from '../orders/order-action';
import {
  ACTION_TTL_MS,
  AssistantAction,
  AssistantActionStatus,
  AssistantActionType,
} from './assistant-action.schema';

const OPEN_STATUSES: AssistantActionStatus[] = ['PENDING', 'PARTIAL'];

export type ActionView = {
  id: string;
  type: AssistantActionType;
  status: AssistantActionStatus;
  error?: string;
  result?: any;
  expiresAt: Date;
  updatedAt?: Date;
  preview: ReturnType<typeof orderPreview>;
};

/**
 * Khung "AI soạn nháp — người dùng bấm mới làm" dùng chung cho mọi thao tác
 * ghi của trợ lý. Hiện có các loại tạo đơn; thêm loại mới (rút tiền...) =
 * thêm nhánh preview/revise/execute theo `type`.
 */
@Injectable()
export class AssistantActionsService implements OnModuleInit {
  private readonly logger = new Logger(AssistantActionsService.name);

  constructor(
    @InjectModel(AssistantAction.name) private readonly actions: Model<AssistantAction>,
    private readonly files: AssistantFilesService,
  ) {}

  /** chat-service khởi động lại giữa lúc đang tạo đơn: mở lại thẻ để người dùng xác nhận tiếp (gửi lại đúng key cũ). */
  async onModuleInit(): Promise<void> {
    const stuck = await this.actions.find({ status: 'EXECUTING' });
    for (const action of stuck) {
      const draft = action.draft as OrderActionDraft;
      for (const state of draft.orders ?? []) {
        if (state.create?.status === 'SENDING') {
          state.create = {
            ...state.create,
            status: 'UNKNOWN',
            message: 'Bị gián đoạn khi đang tạo đơn — chưa rõ kết quả. Xác nhận lại để kiểm tra (không tạo trùng).',
          };
        }
      }
      const anyCreated = (draft.orders ?? []).some((state) => state.create?.status === 'CREATED');
      await this.actions.updateOne(
        { _id: action._id, status: 'EXECUTING' },
        {
          $set: {
            draft,
            status: anyCreated ? 'PARTIAL' : 'PENDING',
            error: 'Việc tạo đơn bị gián đoạn do máy chủ khởi động lại — bấm xác nhận để làm tiếp.',
            expiresAt: new Date(Date.now() + ACTION_TTL_MS),
          },
        },
      );
    }
    if (stuck.length) this.logger.warn(`Recovered ${stuck.length} interrupted assistant action(s).`);
  }

  async create(
    userId: string,
    conversationId: string,
    type: AssistantActionType,
    draft: OrderActionDraft,
  ): Promise<AssistantAction> {
    return this.actions.create({
      userId,
      conversationId,
      type,
      status: 'PENDING',
      draft,
      expiresAt: new Date(Date.now() + ACTION_TTL_MS),
    });
  }

  async view(action: AssistantAction, caller: ApiCaller): Promise<ActionView> {
    const draft = action.draft as OrderActionDraft;
    const open = OPEN_STATUSES.includes(action.status) || action.status === 'EXECUTING';
    const walletAvailable = open ? await getAvailableBalance(caller) : null;
    return {
      id: String(action._id),
      type: action.type,
      status: action.status,
      error: action.error,
      result: action.result,
      expiresAt: action.expiresAt,
      updatedAt: action.updatedAt,
      preview: orderPreview(draft, walletAvailable),
    };
  }

  async summaryForModel(action: AssistantAction, caller: ApiCaller) {
    const walletAvailable = await getAvailableBalance(caller);
    return {
      actionId: String(action._id),
      cardStatus: action.status,
      ...orderSummaryForModel(action.draft as OrderActionDraft, walletAvailable),
    };
  }

  async get(caller: ApiCaller, actionId: string): Promise<ActionView> {
    return this.view(await this.findOwned(caller.userId, actionId), caller);
  }

  /** Trạng thái ngắn của các thẻ trong một cuộc trò chuyện — để AI biết người dùng đã bấm gì ở lượt trước. */
  async statusLines(userId: string, actionIds: string[]): Promise<Map<string, string>> {
    const ids = actionIds.filter((id) => isValidObjectId(id));
    const lines = new Map<string, string>();
    if (!ids.length) return lines;
    const docs = await this.actions.find({ _id: { $in: ids }, userId });
    for (const doc of docs) {
      const draft = doc.draft as OrderActionDraft;
      const created = (draft.orders ?? []).filter((state) => state.create?.status === 'CREATED');
      const codes = created.map((state) => state.create.orderCode).filter(Boolean).slice(0, 10);
      lines.set(
        String(doc._id),
        `[Thẻ ${doc.type} id=${doc._id}: ${doc.status}` +
          (created.length ? `, đã tạo ${created.length}/${draft.orders.length} đơn${codes.length ? ` (${codes.join(', ')})` : ''}` : '') +
          (doc.error ? `, ghi chú: ${doc.error}` : '') +
          ']',
      );
    }
    return lines;
  }

  async findOwned(userId: string, actionId: string): Promise<AssistantAction> {
    if (!isValidObjectId(actionId)) throw new NotFoundException('Không tìm thấy thẻ thao tác.');
    const action = await this.actions.findOne({ _id: actionId, userId });
    if (!action) throw new NotFoundException('Không tìm thấy thẻ thao tác.');
    return this.expireIfStale(action);
  }

  /** Nháp bỏ quá hạn mà chưa gửi đơn nào thì hết hiệu lực (đơn đã gửi đi dở thì giữ để còn kiểm tra lại). */
  private async expireIfStale(action: AssistantAction): Promise<AssistantAction> {
    if (action.status !== 'PENDING' || action.expiresAt.getTime() > Date.now()) return action;
    const draft = action.draft as OrderActionDraft;
    if ((draft.orders ?? []).some((state) => state.create?.attempt)) return action;
    const updated = await this.actions.findOneAndUpdate(
      { _id: action._id, status: 'PENDING' },
      { $set: { status: 'EXPIRED', error: 'Bản nháp đã hết hạn — nhờ trợ lý soạn lại để có báo giá mới.' } },
      { new: true },
    );
    return updated ?? action;
  }

  async cancel(caller: ApiCaller, actionId: string): Promise<ActionView> {
    await this.findOwned(caller.userId, actionId);
    const updated = await this.actions.findOneAndUpdate(
      { _id: actionId, userId: caller.userId, status: { $in: OPEN_STATUSES } },
      { $set: { status: 'CANCELED', error: undefined } },
      { new: true },
    );
    if (!updated) throw new ConflictException('Thẻ này đã được xử lý, không huỷ được nữa.');
    return this.view(updated, caller);
  }

  async revise(caller: ApiCaller, actionId: string, patch: OrderPatch): Promise<ActionView> {
    const action = await this.findOwned(caller.userId, actionId);
    if (!OPEN_STATUSES.includes(action.status)) throw new ConflictException('Thẻ này không còn sửa được.');
    let draft: OrderActionDraft;
    try {
      draft = await reviseOrderDraft(caller, action.draft as OrderActionDraft, patch);
    } catch (error) {
      if (error instanceof OrderDraftError) throw new ConflictException(error.message);
      throw error;
    }
    // Chỉ lưu nếu thẻ vẫn đang mở — tránh ghi đè nháp khi đã có ai bấm xác nhận giữa chừng.
    const updated = await this.actions.findOneAndUpdate(
      { _id: action._id, status: { $in: OPEN_STATUSES } },
      { $set: { draft, error: undefined, expiresAt: new Date(Date.now() + ACTION_TTL_MS) } },
      { new: true },
    );
    if (!updated) throw new ConflictException('Thẻ vừa được xử lý ở nơi khác.');
    return this.view(updated, caller);
  }

  /**
   * Người dùng bấm xác nhận. Chuyển PENDING/PARTIAL → EXECUTING nguyên tử nên
   * bấm hai lần (hai tab, mạng chập chờn) cũng chỉ một lượt chạy. Đơn lẻ chạy
   * xong mới trả về; đợt nhiều đơn chạy nền, thẻ tự hỏi lại tiến độ.
   */
  async confirm(caller: ApiCaller, actionId: string): Promise<ActionView> {
    const current = await this.findOwned(caller.userId, actionId);
    if (current.status === 'EXPIRED') throw new ConflictException(current.error ?? 'Bản nháp đã hết hạn.');
    const action = await this.actions.findOneAndUpdate(
      { _id: actionId, userId: caller.userId, status: { $in: OPEN_STATUSES } },
      { $set: { status: 'EXECUTING', error: undefined } },
      { new: true },
    );
    if (!action) throw new ConflictException('Thẻ này đang được xử lý hoặc đã xong.');

    const run = this.execute(action, caller);
    if (action.type === 'CREATE_ORDERS_BATCH') {
      void run;
      return this.view(action, caller);
    }
    return this.view(await run, caller);
  }

  private async execute(action: AssistantAction, caller: ApiCaller): Promise<AssistantAction> {
    const draft = action.draft as OrderActionDraft;
    const saveProgress = async () => {
      await this.actions.updateOne({ _id: action._id }, { $set: { draft } });
    };
    let status: AssistantActionStatus;
    let error: string | undefined;
    // Trạng thái "giá đã đổi" chỉ có nghĩa trong một lượt; lượt xác nhận mới xoá đi để tạo theo giá đang hiện.
    for (const state of draft.orders ?? []) {
      if (state.create?.status === 'PRICE_CHANGED') state.create = { ...state.create, status: 'IDLE', message: undefined };
    }
    try {
      const outcome = await executeOrderDraft(caller, draft, saveProgress);
      status = outcome.status;
      error = outcome.error;
    } catch (failure: any) {
      this.logger.warn(`Assistant action ${action._id} failed: ${failure.message}`);
      status = draft.orders.some((state) => state.create?.status === 'CREATED') ? 'PARTIAL' : 'PENDING';
      error = 'Có lỗi khi tạo đơn — xác nhận lại để thử tiếp (đơn đã tạo sẽ không bị tạo trùng).';
    }

    const created = draft.orders
      .filter((state) => state.create?.status === 'CREATED')
      .map((state) => ({ orderId: state.create.orderId, orderCode: state.create.orderCode, shippingFee: state.create.chargedFee }));
    const result: any = { created };
    if (action.type === 'CREATE_ORDERS_BATCH' && draft.orders.some((state) => state.create?.attempt)) {
      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
      const base = (draft.source?.fileName ?? 'don-hang').replace(/\.[^.]+$/, '');
      result.resultFile = await this.files
        .createGenerated(caller.userId, action.conversationId, `${base}-ket-qua-${stamp}.csv`, orderResultTable(draft))
        .catch(() => undefined);
    }

    const updated = await this.actions.findOneAndUpdate(
      { _id: action._id },
      { $set: { draft, status, error, result, expiresAt: new Date(Date.now() + ACTION_TTL_MS) } },
      { new: true },
    );
    return updated ?? action;
  }
}
