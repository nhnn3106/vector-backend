import {
  Controller,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiParam, ApiQuery, ApiTags } from '@nestjs/swagger';
import { ChatService } from './chat.service';
import { OrderParticipantsService } from './order-participants.service';
import { IncidentParticipantsService } from './incident-participants.service';
import { AuthenticatedRequest, JwtAuthGuard } from './jwt-auth.guard';
import { isSupportUser } from './chat-thread';

@ApiTags('Chat')
@Controller('api/v1/chat')
@UseGuards(JwtAuthGuard)
export class ChatController {
  constructor(
    private readonly chatService: ChatService,
    private readonly orderParticipants: OrderParticipantsService,
    private readonly incidentParticipants: IncidentParticipantsService,
  ) {}

  @ApiOperation({ summary: 'Lich su tin nhan cua mot don hang' })
  @ApiParam({ name: 'orderId' })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  @Get('orders/:orderId/messages')
  async getMessages(
    @Req() request: AuthenticatedRequest,
    @Param('orderId') orderId: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    await this.assertParticipant(request, orderId);
    const result = await this.chatService.getMessages({ kind: 'ORDER', id: orderId }, {
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
    });
    return { success: true, data: result };
  }

  @ApiOperation({ summary: 'Danh dau da doc toan bo tin nhan cua mot don hang' })
  @ApiParam({ name: 'orderId' })
  @Patch('orders/:orderId/read')
  async markRead(@Req() request: AuthenticatedRequest, @Param('orderId') orderId: string) {
    await this.assertParticipant(request, orderId);
    await this.chatService.markRead({ kind: 'ORDER', id: orderId }, request.user.id);
    return { success: true, data: null };
  }

  @ApiOperation({ summary: 'So tin tai xe gui ma admin chua doc, theo tung su co' })
  @Get('incidents/unread')
  async getUnreadIncidents(@Req() request: AuthenticatedRequest) {
    if (!isSupportUser(request.user.roles)) {
      throw new ForbiddenException('Only administrators can list incident conversations.');
    }
    return { success: true, data: await this.chatService.unreadIncidentCounts(request.user.id) };
  }

  @ApiOperation({ summary: 'Lich su tin nhan giua tai xe va admin cua mot su co' })
  @ApiParam({ name: 'incidentId' })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  @Get('incidents/:incidentId/messages')
  async getIncidentMessages(
    @Req() request: AuthenticatedRequest,
    @Param('incidentId') incidentId: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    const closed = await this.assertIncidentParticipant(request, incidentId);
    const result = await this.chatService.getMessages({ kind: 'INCIDENT', id: incidentId }, {
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
    });
    return { success: true, data: { ...result, closed } };
  }

  @ApiOperation({ summary: 'Danh dau da doc hoi thoai cua mot su co' })
  @ApiParam({ name: 'incidentId' })
  @Patch('incidents/:incidentId/read')
  async markIncidentRead(@Req() request: AuthenticatedRequest, @Param('incidentId') incidentId: string) {
    await this.assertIncidentParticipant(request, incidentId);
    await this.chatService.markRead({ kind: 'INCIDENT', id: incidentId }, request.user.id);
    return { success: true, data: null };
  }

  /** Trả về sự cố đã xử lý xong chưa để client khoá ô nhập ngay khi mở. */
  private async assertIncidentParticipant(request: AuthenticatedRequest, incidentId: string): Promise<boolean> {
    const participants = await this.incidentParticipants.resolve(incidentId);
    if (!this.incidentParticipants.canAccess(request.user, participants)) {
      throw new ForbiddenException('You are not a participant of this incident conversation.');
    }
    return participants.closed;
  }

  private async assertParticipant(request: AuthenticatedRequest, orderId: string): Promise<void> {
    const participants = await this.orderParticipants.resolveParticipants(orderId);
    const allowed = await this.orderParticipants.canAccessOrderRoom(request.user, participants);
    if (!allowed) {
      throw new ForbiddenException('You are not a participant of this order conversation.');
    }
  }
}
