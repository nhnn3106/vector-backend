import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { AuthenticatedRequest, JwtAuthGuard } from '../chat/jwt-auth.guard';
import { AssistantService } from './assistant.service';
import { AssistantActionsService, ConfirmInput } from './actions/assistant-actions.service';
import { AssistantFilesService } from './files/assistant-files.service';
import { MAX_DOCUMENT_BYTES } from './files/document-file';
import { OrderPatch } from './orders/order-action';

class SendAssistantMessageDto {
  conversationId?: string;
  content: string;
  /** Id file đã tải lên qua POST /attachments. */
  attachmentIds?: string[];
}

type UploadedTableFile = { originalname: string; mimetype: string; size: number; buffer: Buffer };

/** Trợ lý AI cho web doanh nghiệp và admin. Gateway chuyển /api/v1/chat/** sang chat-service. */
@ApiTags('AI Assistant')
@Controller('api/v1/chat/assistant')
@UseGuards(JwtAuthGuard)
export class AssistantController {
  constructor(
    private readonly assistant: AssistantService,
    private readonly actions: AssistantActionsService,
    private readonly files: AssistantFilesService,
  ) {}

  private caller(request: AuthenticatedRequest) {
    this.assistant.requireScope(request.user);
    return { userId: request.user.id, authorization: request.headers.authorization as string };
  }

  @ApiOperation({ summary: 'Danh sach cuoc tro chuyen voi tro ly AI cua nguoi dung' })
  @Get('conversations')
  async list(@Req() request: AuthenticatedRequest) {
    return { success: true, data: await this.assistant.listConversations(request.user) };
  }

  @ApiOperation({ summary: 'Noi dung mot cuoc tro chuyen (kem trang thai cac the thao tac)' })
  @ApiParam({ name: 'id' })
  @Get('conversations/:id')
  async get(@Req() request: AuthenticatedRequest, @Param('id') id: string) {
    return {
      success: true,
      data: await this.assistant.getConversation(request.user, request.headers.authorization as string, id),
    };
  }

  @ApiOperation({ summary: 'Xoa mot cuoc tro chuyen' })
  @ApiParam({ name: 'id' })
  @Delete('conversations/:id')
  async remove(@Req() request: AuthenticatedRequest, @Param('id') id: string) {
    await this.assistant.deleteConversation(request.user, id);
    return { success: true, data: null };
  }

  @ApiOperation({ summary: 'Gui cau hoi cho tro ly AI; bo trong conversationId de bat dau cuoc moi' })
  @Post('messages')
  async send(@Req() request: AuthenticatedRequest, @Body() body: SendAssistantMessageDto) {
    const data = await this.assistant.sendMessage(request.user, request.headers.authorization, body ?? ({} as any));
    return { success: true, data };
  }

  @ApiOperation({
    summary: 'Tai len file dinh kem cau hoi: Excel/CSV (toi da 2MB) hoac anh JPG/PNG/WEBP, PDF (toi da 5MB); file tu xoa sau 24 gio',
  })
  @ApiConsumes('multipart/form-data')
  @Post('attachments')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_DOCUMENT_BYTES, files: 1 } }))
  async upload(@Req() request: AuthenticatedRequest, @UploadedFile() file: UploadedTableFile) {
    const caller = this.caller(request);
    return { success: true, data: await this.files.upload(caller.userId, file) };
  }

  @ApiOperation({ summary: 'Tai ve file do tro ly tao (CSV) hoac file anh/PDF da dinh kem' })
  @ApiParam({ name: 'id' })
  @Get('files/:id/download')
  async download(@Req() request: AuthenticatedRequest, @Param('id') id: string, @Res() response: Response) {
    const caller = this.caller(request);
    const file = await this.files.download(caller.userId, id);
    const asciiName = file.fileName.normalize('NFD').replace(/[^\x20-\x7E]/g, '').replace(/"/g, '') || 'file.csv';
    response.setHeader('Content-Type', file.mimeType);
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
    );
    response.send(file.body);
  }

  @ApiOperation({ summary: 'Trang thai va ban xem truoc cua mot the thao tac' })
  @ApiParam({ name: 'id' })
  @Get('actions/:id')
  async getAction(@Req() request: AuthenticatedRequest, @Param('id') id: string) {
    return { success: true, data: await this.actions.get(this.caller(request), id) };
  }

  @ApiOperation({
    summary: 'Nguoi dung bam xac nhan: thuc hien thao tac tren the (chi mot lan)',
    description: 'The rut tien can confirmAmount = so tien go lai; don doc tu anh/PDF can reviewed = true.',
  })
  @ApiParam({ name: 'id' })
  @Post('actions/:id/confirm')
  async confirm(@Req() request: AuthenticatedRequest, @Param('id') id: string, @Body() body: ConfirmInput) {
    return { success: true, data: await this.actions.confirm(this.caller(request), id, body ?? {}) };
  }

  @ApiOperation({ summary: 'Bo the thao tac' })
  @ApiParam({ name: 'id' })
  @Post('actions/:id/cancel')
  async cancel(@Req() request: AuthenticatedRequest, @Param('id') id: string) {
    return { success: true, data: await this.actions.cancel(this.caller(request), id) };
  }

  @ApiOperation({ summary: 'Sua ban nhap tren the (ghim lai vi tri, bo chon don, gop don cung nguoi nhan, bao gia lai)' })
  @ApiParam({ name: 'id' })
  @Patch('actions/:id')
  async revise(@Req() request: AuthenticatedRequest, @Param('id') id: string, @Body() body: OrderPatch) {
    return { success: true, data: await this.actions.revise(this.caller(request), id, body) };
  }
}
