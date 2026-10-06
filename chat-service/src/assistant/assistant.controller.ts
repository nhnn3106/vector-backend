import { Body, Controller, Delete, Get, Param, Post, Req, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { AuthenticatedRequest, JwtAuthGuard } from '../chat/jwt-auth.guard';
import { AssistantService } from './assistant.service';

class SendAssistantMessageDto {
  conversationId?: string;
  content: string;
}

/** Trợ lý AI cho web doanh nghiệp và admin. Gateway chuyển /api/v1/chat/** sang chat-service. */
@ApiTags('AI Assistant')
@Controller('api/v1/chat/assistant')
@UseGuards(JwtAuthGuard)
export class AssistantController {
  constructor(private readonly assistant: AssistantService) {}

  @ApiOperation({ summary: 'Danh sach cuoc tro chuyen voi tro ly AI cua nguoi dung' })
  @Get('conversations')
  async list(@Req() request: AuthenticatedRequest) {
    return { success: true, data: await this.assistant.listConversations(request.user) };
  }

  @ApiOperation({ summary: 'Noi dung mot cuoc tro chuyen' })
  @ApiParam({ name: 'id' })
  @Get('conversations/:id')
  async get(@Req() request: AuthenticatedRequest, @Param('id') id: string) {
    return { success: true, data: await this.assistant.getConversation(request.user, id) };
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
}
