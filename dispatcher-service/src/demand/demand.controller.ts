import {
  BadRequestException,
  Controller,
  Get,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { DriverAuthGuard } from '../dispatch/driver-auth.guard';
import type { AuthenticatedDriverRequest } from '../dispatch/driver-auth.guard';
import { DemandService } from './demand.service';
import { InternalApiKeyGuard } from './internal-api-key.guard';

@ApiTags('Demand heatmap')
@Controller('api/v1/dispatch')
export class DemandController {
  constructor(private readonly demandService: DemandService) {}

  @Get('demand-heatmap')
  @UseGuards(DriverAuthGuard)
  @ApiOperation({
    summary:
      'Order count per grid cell plus positions of online drivers around the driver',
  })
  async getHeatmap(
    @Req() request: AuthenticatedDriverRequest,
    @Query('lat') lat: string,
    @Query('lng') lng: string,
    @Query('radiusKm') radiusKm?: string,
  ) {
    const latitude = Number(lat);
    const longitude = Number(lng);
    if (
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude) ||
      Math.abs(latitude) > 90 ||
      Math.abs(longitude) > 180
    ) {
      throw new BadRequestException('lat and lng must be valid coordinates.');
    }
    const radius = Number(radiusKm);
    return this.demandService.getHeatmap(
      latitude,
      longitude,
      Number.isFinite(radius) && radius > 0 ? radius : 30,
      request.driver?.id,
    );
  }

  /** order-service gọi khi báo giá để tính phụ phí cung – cầu tại điểm lấy. */
  @Get('internal/demand-pressure')
  @UseGuards(InternalApiKeyGuard)
  @ApiOperation({ summary: 'Pending-order vs online-driver pressure around a pickup point (internal, for pricing)' })
  async getPricingPressure(@Query('lat') lat: string, @Query('lng') lng: string) {
    const latitude = Number(lat);
    const longitude = Number(lng);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
      throw new BadRequestException('lat and lng must be valid coordinates.');
    }
    return this.demandService.getPricingPressure(latitude, longitude);
  }
}
