import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { LocationService } from './location.service';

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
}
