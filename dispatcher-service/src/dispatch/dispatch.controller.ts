import { Controller, Post, Get, Patch, Body, Param, NotFoundException, Query } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiParam } from '@nestjs/swagger';
import { DispatchService } from './dispatch.service';
import { AddonOfferDecisionDto, AutoDispatchPlanRequest } from './dto/dispatch.dto';

@ApiTags('Dispatch & Manifests')
@Controller('api/v1')
export class DispatchController {
  constructor(private readonly dispatchService: DispatchService) {}

  @Post('dispatch/auto-plan')
  @ApiOperation({
    summary: 'Trigger AI Auto-Dispatch Optimization',
    description:
      'Gathers pending orders (CREATED) and available fleet vehicles/drivers, calls AI Routing VRP Engine, generates optimized Manifests and Stops with precedence constraints, persists to DB, and publishes events via RabbitMQ.',
  })
  @ApiResponse({ status: 200, description: 'Auto-dispatch plan successfully created.' })
  async autoPlanDispatch(@Body() request: AutoDispatchPlanRequest) {
    return this.dispatchService.planAutoDispatch(request);
  }

  @Get('manifests')
  @ApiOperation({
    summary: 'Get all Manifests',
    description: 'Retrieve all delivery manifests with associated stops and driver/vehicle assignments.',
  })
  @ApiResponse({ status: 200, description: 'List of manifests.' })
  async getAllManifests() {
    const manifests = await this.dispatchService.getAllManifests();
    return {
      success: true,
      count: manifests.length,
      data: manifests,
    };
  }

  @Get('manifests/:id')
  @ApiOperation({
    summary: 'Get Manifest by ID',
    description: 'Retrieve single manifest details including sequential stops and metrics.',
  })
  @ApiParam({ name: 'id', description: 'Manifest UUID' })
  @ApiResponse({ status: 200, description: 'Manifest details.' })
  @ApiResponse({ status: 404, description: 'Manifest not found.' })
  async getManifestById(@Param('id') id: string) {
    const manifest = await this.dispatchService.getManifestById(id);
    if (!manifest) {
      throw new NotFoundException(`Manifest with id ${id} not found.`);
    }
    return {
      success: true,
      data: manifest,
    };
  }

  @Post('manifests/:id/accept')
  @ApiOperation({
    summary: 'Driver accepts manifest',
    description: 'Updates manifest status to ASSIGNED and triggers downstream events.',
  })
  @ApiParam({ name: 'id', description: 'Manifest UUID' })
  @ApiResponse({ status: 200, description: 'Manifest accepted.' })
  async acceptManifest(@Param('id') id: string) {
    const manifest = await this.dispatchService.acceptManifest(id);
    return { success: true, data: manifest };
  }

  @Post('manifests/:id/reject')
  @ApiOperation({
    summary: 'Driver rejects manifest',
    description: 'Updates manifest status to REJECTED, cancels stops, and triggers re-dispatch for the next driver.',
  })
  @ApiParam({ name: 'id', description: 'Manifest UUID' })
  @ApiResponse({ status: 200, description: 'Manifest rejected.' })
  async rejectManifest(@Param('id') id: string) {
    const manifest = await this.dispatchService.rejectManifest(id);
    return { success: true, data: manifest };
  }

  @Get('drivers/:driverId/addon-offers')
  @ApiOperation({ summary: 'Get pending add-on offers for a driver' })
  async getDriverAddonOffers(
    @Param('driverId') driverId: string,
    @Query('status') status?: string,
  ) {
    const offers = await this.dispatchService.getDriverAddonOffers(driverId, status);
    return { success: true, data: offers };
  }

  @Post('addon-offers/:id/accept')
  @ApiOperation({ summary: 'Driver accepts an add-on route proposal' })
  async acceptAddonOffer(@Param('id') id: string, @Body() body: AddonOfferDecisionDto) {
    const manifest = await this.dispatchService.acceptAddonOffer(id, body.driverId);
    return { success: true, data: manifest };
  }

  @Post('addon-offers/:id/reject')
  @ApiOperation({ summary: 'Driver rejects an add-on route proposal' })
  async rejectAddonOffer(@Param('id') id: string, @Body() body: AddonOfferDecisionDto) {
    const offer = await this.dispatchService.rejectAddonOffer(id, body.driverId);
    return { success: true, data: offer };
  }

  @Patch('manifests/stops/:stopId/status')
  @ApiOperation({
    summary: 'Update manifest stop status',
    description: 'Updates the status of a specific stop in a manifest (e.g. COMPLETED or FAILED)',
  })
  @ApiParam({ name: 'stopId', description: 'Manifest Stop UUID' })
  @ApiResponse({ status: 200, description: 'Stop status updated.' })
  async updateStopStatus(
    @Param('stopId') stopId: string,
    @Body() body: { status: 'IN_PROGRESS' | 'COMPLETED' | 'FAILED', notes?: string }
  ) {
    const manifest = await this.dispatchService.updateStopStatus(stopId, body.status, body.notes);
    return { success: true, data: manifest };
  }
}
