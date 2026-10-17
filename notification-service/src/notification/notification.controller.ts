import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { NotificationService } from './notification.service';
import { AuthenticatedRequest, JwtAuthGuard } from './jwt-auth.guard';

class RegisterDeviceTokenDto {
  expoPushToken: string;
  platform?: string;
}

@ApiTags('Notifications')
@Controller('api/v1/notifications')
@UseGuards(JwtAuthGuard)
export class NotificationController {
  constructor(private readonly notificationService: NotificationService) {}

  @ApiOperation({ summary: 'Dang ky/cap nhat Expo push token cua thiet bi hien tai' })
  @Post('device-tokens')
  async registerDeviceToken(@Req() request: AuthenticatedRequest, @Body() body: RegisterDeviceTokenDto) {
    await this.notificationService.registerDeviceToken(
      request.user.id,
      body.expoPushToken,
      body.platform ?? 'unknown',
    );
    return { success: true, data: null };
  }

  @ApiOperation({ summary: 'Huy dang ky Expo push token cua thiet bi hien tai (vd luc dang xuat)' })
  @Delete('device-tokens')
  async unregisterDeviceToken(@Req() request: AuthenticatedRequest, @Body() body: RegisterDeviceTokenDto) {
    await this.notificationService.unregisterDeviceToken(request.user.id, body.expoPushToken);
    return { success: true, data: null };
  }

  @ApiOperation({ summary: 'Danh sach thong bao cua nguoi dung hien tai' })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  @Get()
  async list(@Req() request: AuthenticatedRequest, @Query('page') page?: string, @Query('limit') limit?: string) {
    const result = await this.notificationService.listForUser(request.user.id, {
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
    });
    return { success: true, data: result };
  }

  @ApiOperation({ summary: 'So thong bao chua doc' })
  @Get('unread-count')
  async unreadCount(@Req() request: AuthenticatedRequest) {
    const count = await this.notificationService.unreadCount(request.user.id);
    return { success: true, data: { count } };
  }

  @ApiOperation({ summary: 'Chi tiet 1 thong bao cua nguoi dung hien tai' })
  @Get(':id')
  async findOne(@Req() request: AuthenticatedRequest, @Param('id') id: string) {
    const notification = await this.notificationService.findForUser(id, request.user.id);
    return { success: true, data: notification };
  }

  @ApiOperation({ summary: 'Danh dau 1 thong bao la da doc' })
  @Patch(':id/read')
  async markAsRead(@Req() request: AuthenticatedRequest, @Param('id') id: string) {
    const notification = await this.notificationService.markAsRead(id, request.user.id);
    return { success: true, data: notification };
  }

  @ApiOperation({ summary: 'Danh dau tat ca thong bao la da doc' })
  @Patch('read-all')
  async markAllAsRead(@Req() request: AuthenticatedRequest) {
    await this.notificationService.markAllAsRead(request.user.id);
    return { success: true, data: null };
  }
}
