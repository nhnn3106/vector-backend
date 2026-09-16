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
import { AuthenticatedRequest, JwtAuthGuard } from './jwt-auth.guard';

@ApiTags('Chat')
@Controller('api/v1/chat')
@UseGuards(JwtAuthGuard)
export class ChatController {
  constructor(
    private readonly chatService: ChatService,
    private readonly orderParticipants: OrderParticipantsService,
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
    const result = await this.chatService.getMessagesForOrder(orderId, {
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
    await this.chatService.markRead(orderId, request.user.id);
    return { success: true, data: null };
  }

  private async assertParticipant(request: AuthenticatedRequest, orderId: string): Promise<void> {
    const participants = await this.orderParticipants.resolveParticipants(orderId);
    const allowed = await this.orderParticipants.canAccessOrderRoom(request.user, participants);
    if (!allowed) {
      throw new ForbiddenException('You are not a participant of this order conversation.');
    }
  }
}
