import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { LocationService } from './location.service';
import { InternalApiKeyGuard } from './internal-api-key.guard';

@Controller('api/v1/locations')
export class LocationController {
  constructor(private readonly locationService: LocationService) {}

  @Post('update')
  async updateLocation(
    @Body('driverId') driverId: string,
    @Body('longitude') longitude: number,
    @Body('latitude') latitude: number,
  ) {
    await this.locationService.updateLocation(driverId, longitude, latitude);
    return { success: true, message: 'Location updated' };
  }

  @Get('nearest')
  async getNearestDrivers(
    @Query('longitude') longitude: number,
    @Query('latitude') latitude: number,
    @Query('radius') radius: number, // in km
    @Query('limit') limit: number = 5,
  ) {
    const drivers = await this.locationService.findNearestDrivers(
      Number(longitude),
      Number(latitude),
      Number(radius),
      Number(limit)
    );
    return { success: true, data: drivers };
  }

  @Get('drivers/:driverId')
  async getDriverCurrentLocation(@Param('driverId') driverId: string) {
    const location = await this.locationService.getDriverCurrentLocation(driverId);
    return { success: true, data: location };
  }

  @Get('internal/drivers/:driverId')
  @UseGuards(InternalApiKeyGuard)
  async getInternalDriverCurrentLocation(@Param('driverId') driverId: string) {
    const location = await this.locationService.getDriverCurrentLocation(driverId);
    return { success: true, data: location };
  }

  /**
   * Vị trí cuối còn biết (kể cả đã cũ) — fleet-service gọi khi tài xế báo tai
   * nạn / hỏng xe mà không kèm toạ độ. `maxAgeSeconds` bỏ qua vị trí quá cũ.
   */
  @Get('internal/drivers/:driverId/last-known')
  @UseGuards(InternalApiKeyGuard)
  async getInternalDriverLastKnownLocation(
    @Param('driverId') driverId: string,
    @Query('maxAgeSeconds') maxAgeSeconds?: string,
  ) {
    const parsed = maxAgeSeconds != null ? Number.parseInt(maxAgeSeconds, 10) : Number.NaN;
    const location = await this.locationService.getLastKnownLocation(
      driverId,
      Number.isFinite(parsed) && parsed > 0 ? parsed : undefined,
    );
    return { success: true, data: location };
  }

  /**
   * Snapshot vi tri cua nhieu tai xe cung luc, dung de nap ban dau cho ban do
   * dispatcher (vd toan bo tai xe cua cac xe dang ACTIVE) — nhan cap nhat tiep
   * theo qua socket 'watchDriver' cho tung tai xe.
   */
  @Get('drivers')
  async getDriversCurrentLocations(@Query('ids') ids?: string) {
    const driverIds = ids
      ? [...new Set(ids.split(',').map((id) => id.trim()).filter(Boolean))]
      : [];
    const locations = await this.locationService.getDriversCurrentLocations(driverIds);
    return { success: true, data: locations };
  }
}
