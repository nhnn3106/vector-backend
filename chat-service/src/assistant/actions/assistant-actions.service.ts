import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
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
  executeWithdrawal,
  WithdrawalDraft,
  withdrawalPreview,
  WithdrawalResult,
  withdrawalSummaryForModel,
} from '../wallet/withdrawal-action';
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
  preview: ReturnType<typeof orderPreview> | Awaited<ReturnType<typeof withdrawalPreview>>;
};

/** Người dùng gửi kèm khi bấm xác nhận: gõ lại số tiền (rút tiền), đã đối chiếu với ảnh gốc (đơn đọc từ ảnh/PDF). */
export type ConfirmInput = { confirmAmount?: unknown; reviewed?: unknown };

const isWithdrawal = (action: { type: AssistantActionType }) => action.type === 'CREATE_WITHDRAWAL';

/**
 * Khung "AI soạn nháp — người dùng bấm mới làm" dùng chung cho mọi thao tác
 * ghi của trợ lý: tạo đơn (một / nhiều) và lệnh rút tiền. Thêm loại mới =
 * thêm nhánh preview/execute theo `type`.
 */
@Injectable()
export class AssistantActionsService implements OnModuleInit {
  private readonly logger = new Logger(AssistantActionsService.name);

  constructor(
    @InjectModel(AssistantAction.name) private readonly actions: Model<AssistantAction>,
    private readonly files: AssistantFilesService,
  ) {}

  /** chat-service khởi động lại giữa lúc đang thực hiện: mở lại thẻ để người dùng xác nhận tiếp (đối chiếu, không tạo trùng). */
  async onModuleInit(): Promise<void> {
    const stuck = await this.actions.find({ status: 'EXECUTING' });
    for (const action of stuck) {
      if (isWithdrawal(action)) {
        const draft = action.draft as WithdrawalDraft;
        if (draft.attempt) draft.attempt = { ...draft.attempt, status: 'UNKNOWN' };
        await this.actions.updateOne(
          { _id: action._id, status: 'EXECUTING' },
          {
            $set: {
              draft,
              status: 'PENDING',
              error: 'Việc gửi lệnh rút bị gián đoạn do máy chủ khởi động lại — bấm xác nhận để kiểm tra (không tạo trùng).',
              expiresAt: new Date(Date.now() + ACTION_TTL_MS),
            },
          },
        );
        continue;
      }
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
    draft: OrderActionDraft | WithdrawalDraft,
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
    const open = OPEN_STATUSES.includes(action.status) || action.status === 'EXECUTING';
    const preview = isWithdrawal(action)
      ? await withdrawalPreview(caller, action.draft as WithdrawalDraft, OPEN_STATUSES.includes(action.status))
      : orderPreview(action.draft as OrderActionDraft, open ? await getAvailableBalance(caller) : null);
    return {
      id: String(action._id),
      type: action.type,
      status: action.status,
      error: action.error,
      result: action.result,
      expiresAt: action.expiresAt,
      updatedAt: action.updatedAt,
      preview,
    };
  }

  async summaryForModel(action: AssistantAction, caller: ApiCaller) {
    const walletAvailable = await getAvailableBalance(caller);
    return {
      actionId: String(action._id),
      cardStatus: action.status,
      ...(isWithdrawal(action)
        ? withdrawalSummaryForModel(action.draft as WithdrawalDraft, walletAvailable)
        : orderSummaryForModel(action.draft as OrderActionDraft, walletAvailable)),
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
      let detail = '';
      if (isWithdrawal(doc)) {
        const draft = doc.draft as WithdrawalDraft;
        const result = doc.result as WithdrawalResult | undefined;
        detail = `, rút ${draft.amount} ₫` + (result?.requestCode ? `, đã gửi lệnh ${result.requestCode} (chờ duyệt)` : '');
      } else {
        const draft = doc.draft as OrderActionDraft;
        const created = (draft.orders ?? []).filter((state) => state.create?.status === 'CREATED');
        const codes = created.map((state) => state.create.orderCode).filter(Boolean).slice(0, 10);
        if (created.length) {
          detail = `, đã tạo ${created.length}/${draft.orders.length} đơn${codes.length ? ` (${codes.join(', ')})` : ''}`;
        }
      }
      lines.set(
        String(doc._id),
        `[Thẻ ${doc.type} id=${doc._id}: ${doc.status}${detail}${doc.error ? `, ghi chú: ${doc.error}` : ''}]`,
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

  /** Nháp bỏ quá hạn mà chưa gửi đi lần nào thì hết hiệu lực (đã gửi dở thì giữ để còn kiểm tra lại). */
  private async expireIfStale(action: AssistantAction): Promise<AssistantAction> {
    if (action.status !== 'PENDING' || action.expiresAt.getTime() > Date.now()) return action;
    const sentBefore = isWithdrawal(action)
      ? !!(action.draft as WithdrawalDraft).attempt
      : ((action.draft as OrderActionDraft).orders ?? []).some((state) => state.create?.attempt);
    if (sentBefore) return action;
    const updated = await this.actions.findOneAndUpdate(
      { _id: action._id, status: 'PENDING' },
      { $set: { status: 'EXPIRED', error: 'Bản nháp đã hết hạn — nhờ trợ lý soạn lại.' } },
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
    if (isWithdrawal(action)) {
      throw new ConflictException('Thẻ rút tiền không sửa được — nhờ trợ lý soạn lại với số tiền/tài khoản mới.');
    }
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

  /** Bước xác nhận thêm do chính người dùng làm trên thẻ — kiểm ở server, không chỉ ở giao diện. */
  private assertConfirmInput(action: AssistantAction, input: ConfirmInput) {
    if (isWithdrawal(action)) {
      const typed = Number(String(input.confirmAmount ?? '').replace(/[^\d]/g, ''));
      if (typed !== (action.draft as WithdrawalDraft).amount) {
        throw new BadRequestException('Số tiền gõ lại không khớp với số tiền rút trên thẻ.');
      }
      return;
    }
    const draft = action.draft as OrderActionDraft;
    if (draft.source?.kind === 'DOCUMENT' && input.reviewed !== true) {
      throw new BadRequestException('Đơn đọc từ ảnh/PDF: hãy đối chiếu với file gốc và tick "Đã kiểm tra" trước khi tạo.');
    }
  }

  /**
   * Người dùng bấm xác nhận. Chuyển PENDING/PARTIAL → EXECUTING nguyên tử nên
   * bấm hai lần (hai tab, mạng chập chờn) cũng chỉ một lượt chạy. Đơn lẻ và
   * lệnh rút chạy xong mới trả về; đợt nhiều đơn chạy nền, thẻ tự hỏi lại tiến độ.
   */
  async confirm(caller: ApiCaller, actionId: string, input: ConfirmInput = {}): Promise<ActionView> {
    const current = await this.findOwned(caller.userId, actionId);
    if (current.status === 'EXPIRED') throw new ConflictException(current.error ?? 'Bản nháp đã hết hạn.');
    this.assertConfirmInput(current, input ?? {});
    const action = await this.actions.findOneAndUpdate(
      { _id: actionId, userId: caller.userId, status: { $in: OPEN_STATUSES } },
      { $set: { status: 'EXECUTING', error: undefined } },
      { new: true },
    );
    if (!action) throw new ConflictException('Thẻ này đang được xử lý hoặc đã xong.');

    const run = isWithdrawal(action) ? this.executeWithdrawalAction(action, caller) : this.execute(action, caller);
    if (action.type === 'CREATE_ORDERS_BATCH') {
      void run;
      return this.view(action, caller);
    }
    return this.view(await run, caller);
  }

  private async executeWithdrawalAction(action: AssistantAction, caller: ApiCaller): Promise<AssistantAction> {
    const draft = action.draft as WithdrawalDraft;
    const saveProgress = async () => {
      await this.actions.updateOne({ _id: action._id }, { $set: { draft } });
    };
    let update: Record<string, unknown>;
    try {
      const outcome = await executeWithdrawal(caller, draft, saveProgress);
      update =
        outcome.status === 'DONE'
          ? { status: 'DONE', result: outcome.result, error: undefined }
          : { status: outcome.status, error: outcome.error };
    } catch (failure: any) {
      this.logger.warn(`Assistant withdrawal ${action._id} failed: ${failure.message}`);
      if (draft.attempt) draft.attempt = { ...draft.attempt, status: 'UNKNOWN' };
      update = { status: 'PENDING', error: 'Có lỗi khi gửi lệnh rút — bấm xác nhận lại để kiểm tra (không tạo trùng).' };
    }
    const updated = await this.actions.findOneAndUpdate(
      { _id: action._id },
      { $set: { draft, ...update, expiresAt: new Date(Date.now() + ACTION_TTL_MS) } },
      { new: true },
    );
    return updated ?? action;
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
