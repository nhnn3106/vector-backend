import { BadRequestException, Controller, Post, Get, Patch, Body, Param, NotFoundException, Query, Req, UseGuards, ForbiddenException, Headers, Header, ParseUUIDPipe, Optional, HttpCode, ServiceUnavailableException } from '@nestjs/common';
import { AgentApprovalService } from './agent-approval.service';
import { AgentMultiVehicleApprovalService } from './agent-multi-vehicle-approval.service';
import type { AuthenticatedDispatcherRequest } from './dispatcher-auth.guard';
import { ApiTags, ApiOperation, ApiResponse, ApiParam, ApiBearerAuth, ApiBody, ApiHeader } from '@nestjs/swagger';
import { DELIVERY_FAILURE_REASONS, StopStatusUpdateDto } from './dto/stop-status.dto';
import { DispatchService } from './dispatch.service';
import { DriverManifestListCache } from './driver-manifest-list.cache';
import {
  AddonOfferDecisionDto,
  HttpAutoDispatchPlanRequest,
  ManualAssignRequest,
} from './dto/dispatch.dto';
import { DriverAuthGuard } from './driver-auth.guard';
import { ManifestListAuthGuard } from './manifest-list-auth.guard';
import type { ManifestListRequest } from './manifest-list-auth.guard';
import type { AuthenticatedDriverRequest } from './driver-auth.guard';
import { DispatcherAuthGuard } from './dispatcher-auth.guard';
import { InternalApiKeyGuard } from '../demand/internal-api-key.guard';
import { ManifestEtaService } from './manifest-eta.service';
import { PeakHourBatchService } from './peak-hour-batch.service';
import { TriggerBatchSchema } from './dto/peak-hour-batch.dto';
import { RejectManifestBodySchema } from './dto/reject-manifest.dto';
import {
  ManifestViewerAuthGuard,
  type ManifestViewerRequest,
} from './manifest-viewer-auth.guard';
import { StopStatus } from '../entities/statuses';

class ArrivalExceptionRequestDto {
  reasonCode: string;
  reasonNote?: string;
}

class ArrivalExceptionDecisionDto {
  decision: 'APPROVED' | 'REJECTED';
  decisionNote?: string;
}

const stopStatusErrorSchema = {
  type: 'object',
  properties: {
    statusCode: { type: 'integer', example: 409 },
    message: { type: 'string', example: 'Invalid stop status transition.' },
    error: { type: 'string', example: 'Conflict' },
  },
  required: ['message'],
};

@ApiTags('Dispatch & Manifests')
@Controller('api/v1')
export class DispatchController {
  constructor(
    private readonly dispatchService: DispatchService,
    private readonly manifestEtaService: ManifestEtaService,
    @Optional() private readonly agentApproval?: AgentApprovalService,
    @Optional() private readonly peakHourBatch?: PeakHourBatchService,
    @Optional()
    private readonly agentMultiVehicleApproval?: AgentMultiVehicleApprovalService,
    @Optional() private readonly manifestListCache?: DriverManifestListCache,
  ) {}

  @Post('dispatch/batch/trigger')
  @UseGuards(DispatcherAuthGuard)
  @HttpCode(200)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Chạy batch dispatch VRP toàn cục ngay',
    description:
      'Gom toàn bộ đơn STANDARD đang chờ và xe rảnh, chạy một lần VRP toàn cục bất kể giờ cao điểm. 409 nếu đang có batch chạy.',
  })
  @ApiResponse({
    status: 409,
    description: 'A batch dispatch is already running.',
  })
  async triggerBatch(@Body() body: unknown) {
    if (!this.peakHourBatch)
      throw new ServiceUnavailableException({ code: 'PEAK_BATCH_UNAVAILABLE' });
    const parsed = TriggerBatchSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    return this.peakHourBatch.triggerManual(parsed.data);
  }

  @Get('dispatch/batch/status')
  @UseGuards(DispatcherAuthGuard)
  @Header('Cache-Control', 'no-store')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Trạng thái batch dispatch giờ cao điểm' })
  async batchStatus() {
    if (!this.peakHourBatch)
      throw new ServiceUnavailableException({ code: 'PEAK_BATCH_UNAVAILABLE' });
    return this.peakHourBatch.getStatus();
  }

  @Post('dispatch/agent-proposals/:proposalId/approval')
  @UseGuards(DispatcherAuthGuard)
  @HttpCode(200)
  @ApiBearerAuth()
  async approveAgentProposal(@Param('proposalId') proposalId: string,
    @Headers('idempotency-key') key: string | undefined, @Body() body: unknown,
    @Req() request: AuthenticatedDispatcherRequest) {
    if (!this.agentApproval) throw new ServiceUnavailableException({ code: 'APPROVAL_API_UNAVAILABLE' });
    return { data: await this.agentApproval.decide(proposalId, key, body,
      request.dispatcher.userId, request.headers.authorization!) };
  }

  @Get('dispatch/agent-proposals/:proposalId/approval')
  @UseGuards(DispatcherAuthGuard)
  @Header('Cache-Control', 'no-store')
  @ApiBearerAuth()
  async readAgentApproval(@Param('proposalId') proposalId: string,
    @Query('decisionId') decisionId: string, @Req() request: AuthenticatedDispatcherRequest) {
    if (!this.agentApproval) throw new ServiceUnavailableException({ code: 'APPROVAL_API_UNAVAILABLE' });
    return { data: await this.agentApproval.read(proposalId, decisionId, request.dispatcher.userId) };
  }

  @Post('dispatch/agent-multi-vehicle-proposals/:proposalId/approval')
  @UseGuards(DispatcherAuthGuard)
  @HttpCode(200)
  @ApiBearerAuth()
  async approveMultiVehicleProposal(
    @Param('proposalId') proposalId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
    @Req() request: AuthenticatedDispatcherRequest,
  ) {
    if (!this.agentMultiVehicleApproval)
      throw new ServiceUnavailableException({
        code: 'MULTI_VEHICLE_APPROVAL_API_UNAVAILABLE',
      });
    return {
      data: await this.agentMultiVehicleApproval.decide(
        proposalId,
        key,
        body,
        request.dispatcher.userId,
        request.headers.authorization!,
      ),
    };
  }

  @Post('dispatch/auto-plan')
  @UseGuards(DispatcherAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Trigger AI Auto-Dispatch Optimization',
    description:
      'Gathers pending orders (CREATED) and available fleet vehicles/drivers, calls AI Routing VRP Engine, generates optimized Manifests and Stops with precedence constraints, persists to DB, and publishes events via RabbitMQ.',
  })
  @ApiResponse({
    status: 200,
    description: 'Auto-dispatch plan successfully created.',
  })
  @ApiResponse({ status: 401, description: 'Missing or invalid access token.' })
  @ApiResponse({ status: 403, description: 'SUPER_ADMIN required.' })
  @ApiResponse({ status: 400, description: 'Invalid fields or client-supplied business snapshots.' })
  async autoPlanDispatch(@Body() request: HttpAutoDispatchPlanRequest) {
    return this.dispatchService.planAutoDispatchFromHttp(request);
  }

  @Get('dispatch/handoffs/awaiting')
  @UseGuards(DispatcherAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Đơn chờ nhập điểm bàn giao',
    description:
      'Đơn có hàng đã lấy đang nằm ở chỗ tài xế gặp tai nạn / hỏng xe mà không có vị trí GPS. Các kiện đó không được tự điều lại cho tới khi nhập điểm bàn giao. Chỉ SUPER_ADMIN.',
  })
  async listAwaitingHandoffs() {
    return { success: true, data: await this.dispatchService.listAwaitingHandoffs() };
  }

  @Post('dispatch/orders/:orderId/handoff-location')
  @UseGuards(DispatcherAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Nhập điểm bàn giao cho đơn đang chờ',
    description:
      'Lưu nơi hàng đang nằm làm điểm lấy cho tài xế thay, mở lại điều phối tự động. Chỉ cho đơn đang chờ nhập điểm bàn giao (409 nếu không).',
  })
  @ApiBody({
    schema: {
      type: 'object',
      properties: { lat: { type: 'number', example: 10.78 }, lng: { type: 'number', example: 106.705 } },
      required: ['lat', 'lng'],
    },
  })
  @ApiResponse({ status: 400, description: 'Toạ độ không hợp lệ.' })
  @ApiResponse({ status: 409, description: 'Đơn không chờ nhập điểm bàn giao.' })
  async setHandoffLocation(
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() body: { lat?: unknown; lng?: unknown },
  ) {
    const lat = typeof body?.lat === 'number' ? body.lat : Number.parseFloat(String(body?.lat ?? ''));
    const lng = typeof body?.lng === 'number' ? body.lng : Number.parseFloat(String(body?.lng ?? ''));
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      throw new BadRequestException('lat and lng are required numbers.');
    }
    await this.dispatchService.setHandoffLocation(orderId, lat, lng);
    return { success: true };
  }

  @Post('dispatch/manual-assign')
  @UseGuards(DispatcherAuthGuard)
  @ApiOperation({
    summary:
      'Manually dispatch an order or its shipment units (Dispatch Board drag-and-drop)',
    description:
      'Exactly one destination. Drop onto a vehicle (`vehicleId`) to create a new OFFERED manifest for the chosen order or subset of shipment units. Drop onto a running manifest (`targetManifestId`) to stage a manual add-on offer against that active route. Both keep the normal OFFERED / add-on accept/reject flow. SUPER_ADMIN only.',
  })
  @ApiResponse({
    status: 200,
    description: 'Manifest offered, or add-on offer staged for the driver.',
  })
  @ApiResponse({
    status: 400,
    description:
      'Order/unit does not fit the vehicle capacity/dimensions, or invalid destination.',
  })
  @ApiResponse({
    status: 403,
    description: 'Caller is not a SUPER_ADMIN.',
  })
  @ApiResponse({
    status: 404,
    description: 'Order, vehicle, manifest, or shipment unit not found.',
  })
  @ApiResponse({
    status: 409,
    description:
      'Vehicle/driver already busy, unit already dispatched, or a pending add-on exists.',
  })
  async manualAssign(@Body() body: ManualAssignRequest) {
    const hasVehicle = Boolean(body.vehicleId);
    const hasManifest = Boolean(body.targetManifestId);
    if (hasVehicle === hasManifest) {
      throw new BadRequestException(
        'Provide exactly one of vehicleId (drop onto a vehicle) or targetManifestId (drop onto a running manifest).',
      );
    }

    if (hasManifest) {
      const offer = await this.dispatchService.manualAppendToManifest(
        body.targetManifestId!,
        body.orderId,
        body.shipmentUnitIds,
      );
      return { success: true, kind: 'addon-offer', data: offer };
    }

    const manifest = await this.dispatchService.manualAssignOrder(
      body.orderId,
      body.vehicleId!,
      body.driverId,
      body.shipmentUnitIds,
    );
    return { success: true, kind: 'manifest', data: manifest };
  }

  @Get('manifests')
  @UseGuards(ManifestListAuthGuard)
  @ApiOperation({
    summary: 'Get all Manifests',
    description:
      'Retrieve all delivery manifests with associated stops and driver/vehicle assignments.',
  })
  @ApiResponse({ status: 200, description: 'List of manifests.' })
  async getAllManifests(@Req() request: ManifestListRequest) {
    const viewer = request.manifestListViewer;
    const manifests =
      viewer.kind === 'ADMIN'
        ? await this.dispatchService.getAllManifests()
        : this.manifestListCache
          ? await this.manifestListCache.get(viewer.driverId, () =>
              this.dispatchService.getManifestsVisibleToDriver(viewer.driverId),
            )
          : await this.dispatchService.getManifestsVisibleToDriver(viewer.driverId);
    return {
      success: true,
      count: manifests.length,
      data: manifests,
    };
  }

  /**
   * order-service hỏi lúc doanh nghiệp huỷ đơn: kiện nào đã thực sự được lấy
   * (điểm PICKUP đã COMPLETED). Bản sao trạng thái kiện bên order-service cập
   * nhật qua RabbitMQ nên có thể trễ vài giây — huỷ đúng lúc đó từng bị coi là
   * "huỷ trước khi lấy" dù hàng đã trên xe (BUG-01).
   */
  @Get('dispatch/internal/orders/:orderId/completed-pickups')
  @UseGuards(InternalApiKeyGuard)
  @ApiOperation({ summary: 'Shipment units whose pickup stop is already completed (internal, for cancellation)' })
  async getCompletedPickups(@Param('orderId', ParseUUIDPipe) orderId: string) {
    return this.dispatchService.getCompletedPickups(orderId);
  }

  @Get('manifests/open')
  @ApiOperation({
    summary: 'Get open manifest offers',
    description:
      'Manifests still OFFERED and not yet expired — the pool a driver can browse and claim ("Nhận đơn").',
  })
  @ApiResponse({ status: 200, description: 'List of open manifest offers.' })
  async getOpenManifests() {
    const manifests = await this.dispatchService.getOpenManifests();
    return { success: true, count: manifests.length, data: manifests };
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

  @Get('manifests/:id/etas')
  @UseGuards(ManifestViewerAuthGuard)
  @ApiOperation({
    summary: 'Get per-stop ETA for the current manifest route',
    description:
      'Calculates ETA on demand from the latest trusted driver position and the official stop sequence. Results are cached by manifest route version. BUSINESS callers only receive their own stops; SUPER_ADMIN callers receive the full route.',
  })
  @ApiParam({ name: 'id', description: 'Manifest UUID' })
  @ApiResponse({ status: 200, description: 'Current route-version ETA.' })
  @ApiResponse({ status: 400, description: 'Invalid manifest UUID.' })
  @ApiResponse({ status: 401, description: 'Missing or invalid access token.' })
  @ApiResponse({
    status: 403,
    description: 'Caller role cannot view manifest ETA.',
  })
  @ApiResponse({
    status: 404,
    description: 'Manifest not found or not visible to this business.',
  })
  async getManifestEtas(
    @Param('id') id: string,
    @Req() request: ManifestViewerRequest,
  ) {
    const eta = await this.manifestEtaService.getManifestEtas(
      id,
      request.manifestViewer,
    );
    return { success: true, data: eta };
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
  @ApiResponse({ status: 400, description: 'Invalid rejection reason body.' })
  async rejectManifest(
    @Param('id') id: string,
    @Req() request: AuthenticatedDriverRequest,
    @Body() body?: unknown,
  ) {
    // Validate before ownership/close so a bad body never closes the offer.
    const parsed = RejectManifestBodySchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    await this.dispatchService.assertManifestOwner(id, request.driver.id);
    const manifest = await this.dispatchService.rejectManifest(
      id,
      parsed.data,
    );
    return { success: true, data: manifest };
  }

  @Get('internal/drivers/:driverId/stop-activity')
  @UseGuards(InternalApiKeyGuard)
  @ApiOperation({
    summary: 'Driver stop activity (internal, for accident detection)',
    description:
      'location-service gọi trước khi mở cảnh báo nghi tai nạn do im lặng GPS: atStop = tài xế đang ARRIVED ở một điểm dừng của chuyến đang chạy; lastStopActionAt = lần cuối tài xế tự cập nhật điểm dừng.',
  })
  @ApiParam({ name: 'driverId', description: 'Fleet driver UUID' })
  async getDriverStopActivity(@Param('driverId', ParseUUIDPipe) driverId: string) {
    return this.dispatchService.getDriverStopActivity(driverId);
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
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Update manifest stop status',
    description:
      'Driver-owned stop only. ARRIVED requires fresh server-side GPS and must never be queued offline. A successful transition commits the stop and a durable task.status.changed event in one PostgreSQL transaction; RabbitMQ delivery follows asynchronously. Reuse Idempotency-Key on retry. Reload the manifest after 409. Upload POD evidence before this request.',
  })
  @ApiParam({ name: 'stopId', description: 'Manifest Stop UUID' })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description:
      'Stable UUID for one driver operation. Reuse on retry; a changed body with the same key returns 409.',
  })
  @ApiBody({
    type: StopStatusUpdateDto,
    examples: {
      pod: {
        summary: 'POD completion after evidence upload',
        value: {
          status: 'COMPLETED', // status-literal-ok: ví dụ Swagger / lọc yêu cầu ngoại lệ vị trí
          notes: 'Recipient confirmed handover.',
          evidenceImageUrl:
            'https://example-bucket.s3.ap-southeast-1.amazonaws.com/evidences/delivery/00000000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000002.jpg',
        },
      },
      arrival: {
        summary: 'Online arrival; server obtains fresh GPS',
        value: { status: 'ARRIVED' }, // status-literal-ok: ví dụ Swagger / lọc yêu cầu ngoại lệ vị trí
      },
    },
  })
  @ApiResponse({
    status: 200,
    description: 'Applied, or identical retry (no second history/event).',
    schema: {
      example: {
        success: true,
        data: {
          id: '00000000-0000-4000-8000-000000000003',
          status: 'COMPLETED', // status-literal-ok: ví dụ Swagger / lọc yêu cầu ngoại lệ vị trí
          evidenceImageUrl:
            'https://example-bucket.s3.ap-southeast-1.amazonaws.com/evidences/delivery/photo.jpg',
        },
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Malformed status, notes, evidence URL, or operation key.',
    schema: stopStatusErrorSchema,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid bearer token.',
    schema: stopStatusErrorSchema,
  })
  @ApiResponse({
    status: 403,
    description: 'Stop belongs to another driver.',
    schema: stopStatusErrorSchema,
  })
  @ApiResponse({
    status: 404,
    description: 'Stop or manifest does not exist.',
    schema: stopStatusErrorSchema,
  })
  @ApiResponse({
    status: 409,
    description:
      'State changed, invalid transition, geofence/GPS rejection, or operation-key conflict.',
    schema: stopStatusErrorSchema,
  })
  @ApiResponse({
    status: 500,
    description:
      'Transient server failure; client may retry after reconciliation.',
    schema: stopStatusErrorSchema,
  })
  async updateStopStatus(
    @Param('stopId') stopId: string,
    @Body()
    body: StopStatusUpdateDto,
    @Req() request: AuthenticatedDriverRequest,
    @Headers('idempotency-key') operationKey?: string,
  ) {
    if (
      operationKey &&
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        operationKey,
      )
    ) {
      throw new BadRequestException('Idempotency-Key must be a UUID.');
    }
    if (
      !body ||
      !(
        [
          StopStatus.IN_PROGRESS,
          StopStatus.ARRIVED,
          StopStatus.COMPLETED,
          StopStatus.FAILED,
        ] as readonly string[]
      ).includes(body.status)
    ) {
      throw new BadRequestException('Invalid stop status.');
    }
    if (body.notes !== undefined && typeof body.notes !== 'string') {
      throw new BadRequestException('Notes must be a string.');
    }
    if (
      body.evidenceImageUrl !== undefined &&
      (typeof body.evidenceImageUrl !== 'string' ||
        !/^https:\/\//.test(body.evidenceImageUrl))
    ) {
      throw new BadRequestException('Evidence URL must be HTTPS.');
    }
    if (body.status === StopStatus.FAILED) {
      // Giao không thành công phải có lý do + ảnh hiện trường; OTHER thì phải
      // ghi rõ. Loại stop và điều kiện ARRIVED kiểm trong transaction.
      if (!body.failureReason || !(DELIVERY_FAILURE_REASONS as readonly string[]).includes(body.failureReason)) {
        throw new BadRequestException('A valid failureReason is required to report a failed stop.');
      }
      if (!body.evidenceImageUrl) {
        throw new BadRequestException('An evidence photo is required to report a failed stop.');
      }
      if (body.failureReason === 'OTHER' && !body.notes?.trim()) {
        throw new BadRequestException('Notes are required when failureReason is OTHER.');
      }
    } else if (body.failureReason !== undefined) {
      throw new BadRequestException('failureReason is only allowed with status FAILED.');
    }
    await this.dispatchService.assertStopOwner(stopId, request.driver.id);
    const manifest = await this.dispatchService.updateStopStatus(
      stopId,
      body.status,
      {
        notes: body.notes,
        evidenceImageUrl: body.evidenceImageUrl,
        failureReason: body.failureReason,
      },
      request.driver.id,
      operationKey,
    );
    return { success: true, data: manifest };
  }

  @Post('manifests/stops/:stopId/arrival-exceptions')
  @UseGuards(DriverAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Request an Arrival Exception',
    description:
      'Driver requests to bypass the geofence restriction because they cannot physically reach the destination pin.',
  })
  async requestArrivalException(
    @Param('stopId') stopId: string,
    @Body() body: ArrivalExceptionRequestDto,
    @Req() request: AuthenticatedDriverRequest,
  ) {
    const exception = await this.dispatchService.createArrivalExceptionRequest(
      stopId,
      request.driver.id,
      body.reasonCode,
      body.reasonNote,
    );
    return { success: true, data: exception };
  }

  @Patch('arrival-exceptions/:id/decide')
  @UseGuards(DispatcherAuthGuard)
  @ApiOperation({
    summary: 'Approve or reject an Arrival Exception',
    description:
      'Dispatcher or Admin decides on a pending arrival exception request.',
  })
  async decideArrivalException(
    @Param('id') id: string,
    @Body() body: ArrivalExceptionDecisionDto,
    @Req() request: any,
  ) {
    const decidedBy = request.user?.id || 'admin'; // Adjust based on actual user extraction from DispatcherAuthGuard
    const exception = await this.dispatchService.decideArrivalException(
      id,
      body.decision,
      decidedBy,
      body.decisionNote,
    );
    return { success: true, data: exception };
  }

  @Get('arrival-exceptions')
  @UseGuards(DispatcherAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'List arrival exceptions (Admin)',
    description: 'Fetch a list of arrival exception requests for review.',
  })
  async listArrivalExceptions(@Query('status') status?: 'PENDING' | 'APPROVED' | 'REJECTED') { // status-literal-ok: ví dụ Swagger / lọc yêu cầu ngoại lệ vị trí
    const exceptions = await this.dispatchService.listArrivalExceptions(status);
    return { success: true, data: exceptions };
  }

  @Get('manifests/stops/:stopId/arrival-exceptions/active')
  @UseGuards(DriverAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get active arrival exception for a stop',
    description: 'Driver checks if they have a pending/approved/rejected request for this stop.',
  })
  async getActiveArrivalException(
    @Param('stopId') stopId: string,
    @Req() request: AuthenticatedDriverRequest,
  ) {
    const exception = await this.dispatchService.getActiveArrivalException(
      stopId,
      request.driver.id,
    );
    return { success: true, data: exception };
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
