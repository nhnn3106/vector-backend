import {
  BadRequestException,
  Controller,
  Get,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { DriverAuthGuard } from '../dispatch/driver-auth.guard';
import { DemandService } from './demand.service';

@ApiTags('Demand heatmap')
@Controller('api/v1/dispatch')
export class DemandController {
  constructor(private readonly demandService: DemandService) {}

  @Get('demand-heatmap')
  @UseGuards(DriverAuthGuard)
  @ApiOperation({
    summary:
      'Aggregated order demand vs driver supply per grid cell around the driver',
  })
  async getHeatmap(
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
    );
  }
}
