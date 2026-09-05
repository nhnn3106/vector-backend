import {
  Controller,
  Post,
  Get,
  Patch,
  Body,
  Param,
  NotFoundException,
  Query,
  Req,
  UseGuards,
  ForbiddenException,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiParam } from '@nestjs/swagger';
import { DispatchService } from './dispatch.service';
import {
  AddonOfferDecisionDto,
  AutoDispatchPlanRequest,
  ManualAssignRequest,
} from './dto/dispatch.dto';
import { DriverAuthGuard } from './driver-auth.guard';
import type { AuthenticatedDriverRequest } from './driver-auth.guard';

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
  @ApiResponse({
    status: 200,
    description: 'Auto-dispatch plan successfully created.',
  })
  async autoPlanDispatch(@Body() request: AutoDispatchPlanRequest) {
    return this.dispatchService.planAutoDispatch(request);
  }

  @Post('dispatch/manual-assign')
  @ApiOperation({
    summary:
      'Manually assign one order to one chosen vehicle (Dispatch Board drag-and-drop)',
    description:
      'Bypasses the auto-expand-radius VRP search: creates a single-order Manifest directly against the vehicle the dispatcher dropped the order on, still going through the normal OFFERED -> driver accept/reject flow.',
  })
  @ApiResponse({
    status: 200,
    description: 'Manifest offered to the chosen vehicle/driver.',
  })
  @ApiResponse({
    status: 400,
    description: 'Order does not fit the vehicle capacity/dimensions.',
  })
  @ApiResponse({ status: 404, description: 'Order or vehicle not found.' })
  @ApiResponse({
    status: 409,
    description: 'Vehicle/driver already busy with another manifest.',
  })
  async manualAssign(@Body() body: ManualAssignRequest) {
    const manifest = await this.dispatchService.manualAssignOrder(
      body.orderId,
      body.vehicleId,
      body.driverId,
    );
    return { success: true, data: manifest };
  }

  @Get('manifests')
  @ApiOperation({
    summary: 'Get all Manifests',
    description:
      'Retrieve all delivery manifests with associated stops and driver/vehicle assignments.',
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

  @Get('manifests/by-order/:orderId')
  @ApiOperation({
    summary: 'Get manifest summaries for an order',
    description:
      'Returns the trip codes that carry an order or any of its shipment units.',
  })
  @ApiParam({ name: 'orderId', description: 'Parent order UUID' })
  async getManifestSummariesByOrder(
    @Param('orderId') orderId: string,
    @Query('shipmentUnitIds') shipmentUnitIds?: string,
  ) {
    const unitIds =
      shipmentUnitIds
        ?.split(',')
        .map((id) => id.trim())
        .filter(Boolean) ?? [];
    const manifests = await this.dispatchService.getManifestSummariesByOrderId(
      orderId,
      unitIds,
    );
    return { success: true, data: manifests };
  }

  @Get('manifests/:id')
  @ApiOperation({
    summary: 'Get Manifest by ID',
    description:
      'Retrieve single manifest details including sequential stops and metrics.',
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
  @UseGuards(DriverAuthGuard)
  @ApiOperation({
    summary: 'Driver accepts manifest',
    description:
      'Updates manifest status to ASSIGNED and triggers downstream events.',
  })
  @ApiParam({ name: 'id', description: 'Manifest UUID' })
  @ApiResponse({ status: 200, description: 'Manifest accepted.' })
  async acceptManifest(
    @Param('id') id: string,
    @Req() request: AuthenticatedDriverRequest,
  ) {
    await this.dispatchService.assertManifestOwner(id, request.driver.id);
    const manifest = await this.dispatchService.acceptManifest(id);
    return { success: true, data: manifest };
  }

  @Post('manifests/:id/reject')
  @UseGuards(DriverAuthGuard)
  @ApiOperation({
    summary: 'Driver rejects manifest',
    description:
      'Updates manifest status to REJECTED, cancels stops, and triggers re-dispatch for the next driver.',
  })
  @ApiParam({ name: 'id', description: 'Manifest UUID' })
  @ApiResponse({ status: 200, description: 'Manifest rejected.' })
  async rejectManifest(
    @Param('id') id: string,
    @Req() request: AuthenticatedDriverRequest,
  ) {
    await this.dispatchService.assertManifestOwner(id, request.driver.id);
    const manifest = await this.dispatchService.rejectManifest(id);
    return { success: true, data: manifest };
  }

  @Get('drivers/:driverId/stats')
  @ApiOperation({
    summary: 'Driver activity statistics',
    description:
      'Số chuyến đã hoàn thành và số ngày hoạt động của tài xế. payment-service dùng để xét duyệt vay ký quỹ.',
  })
  @ApiParam({ name: 'driverId', description: 'Fleet driver UUID' })
  async getDriverStats(@Param('driverId') driverId: string) {
    return this.dispatchService.getDriverStats(driverId);
  }

  @Get('drivers/:driverId/addon-offers')
  @UseGuards(DriverAuthGuard)
  @ApiOperation({ summary: 'Get pending add-on offers for a driver' })
  async getDriverAddonOffers(
    @Param('driverId') driverId: string,
    @Query('status') status?: string,
    @Req() request?: AuthenticatedDriverRequest,
  ) {
    this.assertRequestedDriver(driverId, request!.driver.id);
    const offers = await this.dispatchService.getDriverAddonOffers(
      driverId,
      status,
    );
    return { success: true, data: offers };
  }

  @Post('addon-offers/:id/accept')
  @UseGuards(DriverAuthGuard)
  @ApiOperation({ summary: 'Driver accepts an add-on route proposal' })
  async acceptAddonOffer(
    @Param('id') id: string,
    @Body() body: AddonOfferDecisionDto,
    @Req() request: AuthenticatedDriverRequest,
  ) {
    this.assertRequestedDriver(body.driverId, request.driver.id);
    const manifest = await this.dispatchService.acceptAddonOffer(
      id,
      body.driverId,
    );
    return { success: true, data: manifest };
  }

  @Post('addon-offers/:id/reject')
  @UseGuards(DriverAuthGuard)
  @ApiOperation({ summary: 'Driver rejects an add-on route proposal' })
  async rejectAddonOffer(
    @Param('id') id: string,
    @Body() body: AddonOfferDecisionDto,
    @Req() request: AuthenticatedDriverRequest,
  ) {
    this.assertRequestedDriver(body.driverId, request.driver.id);
    const offer = await this.dispatchService.rejectAddonOffer(
      id,
      body.driverId,
    );
    return { success: true, data: offer };
  }

  @Patch('manifests/stops/:stopId/status')
  @UseGuards(DriverAuthGuard)
  @ApiOperation({
    summary: 'Update manifest stop status',
    description:
      'Advances a stop through IN_PROGRESS, ARRIVED, SUCCESS, or FAILED.',
  })
  @ApiParam({ name: 'stopId', description: 'Manifest Stop UUID' })
  @ApiResponse({ status: 200, description: 'Stop status updated.' })
  async updateStopStatus(
    @Param('stopId') stopId: string,
    @Body()
    body: {
      status: 'IN_PROGRESS' | 'ARRIVED' | 'SUCCESS' | 'COMPLETED' | 'FAILED';
      notes?: string;
      evidenceImageUrl?: string;
    },
    @Req() request: AuthenticatedDriverRequest,
  ) {
    await this.dispatchService.assertStopOwner(stopId, request.driver.id);
    const manifest = await this.dispatchService.updateStopStatus(
      stopId,
      body.status,
      {
        notes: body.notes,
        evidenceImageUrl: body.evidenceImageUrl,
      },
    );
    return { success: true, data: manifest };
  }

  private assertRequestedDriver(
    requestedDriverId: string,
    authenticatedDriverId: string,
  ): void {
    if (requestedDriverId !== authenticatedDriverId) {
      throw new ForbiddenException(
        'You can only act on your own driver resources.',
      );
    }
  }
}
