import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model } from 'mongoose';
import { AuthenticatedUser } from '../chat/jwt-auth.guard';
import { ASSISTANT_NOT_CONFIGURED_REPLY, buildSystemInstruction } from './assistant-prompts';
import { GeminiClient, GeminiContent, GeminiPart } from './llm/gemini.client';
import {
  AssistantConversation,
  AssistantMessage,
  AssistantScope,
} from './schemas/assistant-conversation.schema';
import { ToolContext, toolsForScope } from './tools/assistant-tools';
import { AssistantFilesService } from './files/assistant-files.service';
import { ActionView, AssistantActionsService } from './actions/assistant-actions.service';

const MAX_MESSAGE_LENGTH = 2000;
/** Số lượt gần nhất đưa lại cho model làm ngữ cảnh. */
const HISTORY_WINDOW = 20;
/** Giới hạn số vòng gọi tool trong một câu hỏi, tránh lặp vô hạn. */
const MAX_TOOL_ROUNDS = 6;
const MAX_ATTACHMENTS = 3;
const RATE_LIMIT_PER_MINUTE = 15;

const ADMIN_ROLES = new Set(['SUPER_ADMIN', 'DISPATCHER']);

export function resolveAssistantScope(roles: string[]): AssistantScope | null {
  const normalized = roles.map((role) => role.replace(/^ROLE_/, ''));
  if (normalized.some((role) => ADMIN_ROLES.has(role))) return 'ADMIN';
  if (normalized.includes('BUSINESS')) return 'BUSINESS';
  return null;
}

type AssistantReply = {
  conversationId: string;
  message: AssistantMessage & { _id?: unknown };
  /** Thẻ thao tác soạn trong lượt này, để giao diện vẽ ngay không cần tải lại. */
  actions: ActionView[];
};

const attachmentNote = (attachments: { id: string; fileName: string }[]) =>
  attachments.length
    ? `\n\n[Người dùng đính kèm: ${attachments.map((file) => `"${file.fileName}" (fileId: ${file.id})`).join(', ')}]`
    : '';

@Injectable()
export class AssistantService {
  private readonly logger = new Logger(AssistantService.name);
  /** Đếm request theo người dùng trong bộ nhớ — đủ cho một instance; nhiều instance thì chuyển sang Redis. */
  private readonly recentRequests = new Map<string, number[]>();

  constructor(
    @InjectModel(AssistantConversation.name)
    private readonly conversations: Model<AssistantConversation>,
    private readonly gemini: GeminiClient,
    private readonly files: AssistantFilesService,
    private readonly actions: AssistantActionsService,
  ) {}

  requireScope(user: AuthenticatedUser): AssistantScope {
    const scope = resolveAssistantScope(user.roles);
    if (!scope) {
      throw new ForbiddenException('Trợ lý AI chỉ dành cho doanh nghiệp và quản trị viên.');
    }
    return scope;
  }

  async listConversations(user: AuthenticatedUser) {
    const scope = this.requireScope(user);
    const items = await this.conversations
      .find({ userId: user.id, scope })
      .sort({ updatedAt: -1 })
      .limit(30)
      .select({ title: 1, updatedAt: 1 })
      .lean();
    return items.map((item) => ({ id: String(item._id), title: item.title, updatedAt: item.updatedAt }));
  }

  async getConversation(user: AuthenticatedUser, authorization: string, conversationId: string) {
    const conversation = await this.findOwned(user, conversationId);
    const actionIds = conversation.messages.flatMap((message) => message.actionIds ?? []).slice(-20);
    return {
      id: String(conversation._id),
      title: conversation.title,
      messages: conversation.messages,
      actions: await this.actionViews(user.id, authorization, actionIds),
    };
  }

  private async actionViews(userId: string, authorization: string, actionIds: string[]): Promise<ActionView[]> {
    const caller = { userId, authorization };
    const views = await Promise.all(
      actionIds.map((id) => this.actions.get(caller, id).catch(() => null)),
    );
    return views.filter((view): view is ActionView => !!view);
  }

  async deleteConversation(user: AuthenticatedUser, conversationId: string) {
    const conversation = await this.findOwned(user, conversationId);
    await conversation.deleteOne();
  }

  async sendMessage(
    user: AuthenticatedUser,
    authorization: string,
    input: { conversationId?: string; content?: string; attachmentIds?: string[] },
  ): Promise<AssistantReply> {
    const scope = this.requireScope(user);
    const attachmentIds = Array.isArray(input.attachmentIds) ? input.attachmentIds.slice(0, MAX_ATTACHMENTS) : [];
    const attachedFiles = await this.files.findOwnedMany(user.id, attachmentIds);
    const attachments = attachedFiles.map((file) => ({ id: String(file._id), fileName: file.fileName }));
    const content = (input.content ?? '').trim() || (attachments.length ? 'Tôi gửi file này.' : '');
    if (!content) throw new BadRequestException('Nội dung tin nhắn không được để trống.');
    if (content.length > MAX_MESSAGE_LENGTH) {
      throw new BadRequestException(`Tin nhắn tối đa ${MAX_MESSAGE_LENGTH} ký tự.`);
    }
    this.assertRateLimit(user.id);

    const conversation = input.conversationId
      ? await this.findOwned(user, input.conversationId)
      : new this.conversations({ userId: user.id, scope, title: content.slice(0, 60), messages: [] });

    const history = conversation.messages.slice(-HISTORY_WINDOW);
    const context: ToolContext = {
      userId: user.id,
      scope,
      authorization,
      conversationId: String(conversation._id),
      services: { files: this.files, actions: this.actions },
      createdActionIds: [],
      generatedFiles: [],
    };
    const { text, toolsUsed } = await this.runAgent(scope, history, content + attachmentNote(attachments), context);

    conversation.messages.push({ role: 'user', content, toolsUsed: [], attachments } as AssistantMessage);
    conversation.messages.push({
      role: 'assistant',
      content: text,
      toolsUsed,
      actionIds: context.createdActionIds,
      files: context.generatedFiles,
    } as AssistantMessage);
    await conversation.save();

    return {
      conversationId: String(conversation._id),
      message: conversation.messages[conversation.messages.length - 1],
      actions: await this.actionViews(user.id, authorization, context.createdActionIds ?? []),
    };
  }

  /**
   * Vòng lặp agent: gửi hội thoại + danh sách tool cho Gemini; nếu model yêu
   * cầu gọi tool thì chạy tool rồi gửi kết quả lại, tới khi model trả văn bản.
   */
  private async runAgent(
    scope: AssistantScope,
    history: AssistantMessage[],
    question: string,
    context: ToolContext,
  ): Promise<{ text: string; toolsUsed: string[] }> {
    if (!this.gemini.isConfigured()) {
      return { text: ASSISTANT_NOT_CONFIGURED_REPLY, toolsUsed: [] };
    }

    const tools = toolsForScope(scope);
    const toolsByName = new Map(tools.map((tool) => [tool.declaration.name, tool]));
    // Trạng thái hiện tại của các thẻ đã soạn: AI cần biết người dùng đã bấm tạo/huỷ hay chưa.
    const statusLines = await this.actions.statusLines(
      context.userId,
      history.flatMap((message) => message.actionIds ?? []),
    );
    const contents: GeminiContent[] = [
      ...history.map<GeminiContent>((message) => {
        let text = message.content + attachmentNote(message.attachments ?? []);
        const cards = (message.actionIds ?? []).map((id) => statusLines.get(id)).filter(Boolean);
        if (cards.length) text += `\n${cards.join('\n')}`;
        return { role: message.role === 'assistant' ? 'model' : 'user', parts: [{ text }] };
      }),
      { role: 'user', parts: [{ text: question }] },
    ];
    const toolsUsed = new Set<string>();

    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const reply = await this.gemini.generate({
        systemInstruction: buildSystemInstruction(scope),
        contents,
        functionDeclarations: tools.map((tool) => tool.declaration),
      });

      const calls = reply.parts.filter((part) => part.functionCall);
      if (!calls.length) {
        const text = reply.parts
          .map((part) => part.text ?? '')
          .join('')
          .trim();
        return { text: text || 'Xin lỗi, tôi chưa trả lời được câu này. Bạn thử diễn đạt lại nhé.', toolsUsed: [...toolsUsed] };
      }

      // Nối nguyên content của model (kèm thoughtSignature) rồi mới tới kết quả tool.
      contents.push(reply);
      const responses: GeminiPart[] = [];
      for (const part of calls) {
        const { id, name, args } = part.functionCall;
        const tool = toolsByName.get(name);
        let result: unknown;
        if (!tool) {
          result = { error: `Tool ${name} không tồn tại hoặc không được phép.` };
        } else {
          toolsUsed.add(tool.label);
          try {
            result = await tool.execute(context, args ?? {});
          } catch (error: any) {
            this.logger.warn(`Assistant tool ${name} failed: ${error.message}`);
            result = { error: 'Tool gặp lỗi khi lấy dữ liệu.' };
          }
        }
        responses.push({ functionResponse: { id, name, response: { result } } });
      }
      contents.push({ role: 'user', parts: responses });
    }

    return {
      text: 'Câu hỏi này cần tra cứu quá nhiều bước. Bạn thử hỏi cụ thể hơn (ví dụ kèm mã đơn hoặc khoảng ngày) nhé.',
      toolsUsed: [...toolsUsed],
    };
  }

  private async findOwned(user: AuthenticatedUser, conversationId: string) {
    const scope = this.requireScope(user);
    if (!isValidObjectId(conversationId)) {
      throw new NotFoundException('Không tìm thấy cuộc trò chuyện.');
    }
    const conversation = await this.conversations.findOne({ _id: conversationId, userId: user.id, scope });
    if (!conversation) {
      throw new NotFoundException('Không tìm thấy cuộc trò chuyện.');
    }
    return conversation;
  }

  private assertRateLimit(userId: string) {
    const now = Date.now();
    const recent = (this.recentRequests.get(userId) ?? []).filter((at) => now - at < 60_000);
    if (recent.length >= RATE_LIMIT_PER_MINUTE) {
      throw new HttpException('Bạn hỏi hơi nhanh, vui lòng chờ một chút rồi thử lại.', HttpStatus.TOO_MANY_REQUESTS);
    }
    recent.push(now);
    this.recentRequests.set(userId, recent);
  }
}
