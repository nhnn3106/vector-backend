import { createHash } from 'node:crypto';
import { z } from 'zod';
import { UuidSchema } from '../contracts/agent.schemas';
import {
  VrpSimulationSummarySchema,
  VERIFIED_VRP_CONSTRAINTS,
  type VrpSimulationSummary,
} from '../contracts/vrp-proposal.schemas';
import type { AgentBusinessRead } from './agent-production-read.ports';

const hash = (v: unknown) =>
  createHash('sha256').update(JSON.stringify(v)).digest('hex');
const positive = z.number().finite().positive();
const coordinate = z.object({
  lat: z.number().finite().min(-90).max(90),
  lng: z.number().finite().min(-180).max(180),
});
const windowSchema = z
  .object({
    startMin: z.number().finite().nonnegative(),
    endMin: z.number().finite().nonnegative(),
  })
  .refine((w) => w.startMin <= w.endMin);
const parcelSchema = z.object({
  orderId: UuidSchema,
  weightKg: positive,
  volumeCbm: positive,
  lengthCm: positive,
  widthCm: positive,
  heightCm: positive,
  pickup: coordinate,
  delivery: coordinate,
  pickupTimeWindow: windowSchema.optional(),
  deliveryTimeWindow: windowSchema.optional(),
});
const vehicleSchema = z.object({
  vehicleId: UuidSchema,
  driverId: UuidSchema,
  maxWeightKg: positive,
  maxVolumeCbm: positive,
  boxLengthM: positive,
  boxWidthM: positive,
  boxHeightM: positive,
  currentLocation: coordinate,
  currentWeightKg: z.literal(0),
  currentVolumeCbm: z.literal(0),
  pendingStops: z.array(z.never()).length(0),
  shiftTimeWindow: windowSchema.optional(),
});
const planSchema = z.object({
  driverId: UuidSchema,
  vehicleId: UuidSchema,
  totalDistanceKm: z.number().finite().nonnegative(),
  estimatedMinutes: z.number().finite().nonnegative(),
  orderIds: z.array(UuidSchema).min(1).max(10),
  packingWarnings: z.array(z.string()).max(100),
  stops: z
    .array(
      z.object({
        sequence: z.int().positive(),
        orderId: UuidSchema,
        type: z.enum(['PICKUP', 'DELIVERY']),
        lat: z.number().finite(),
        lng: z.number().finite(),
        etaMin: z.number().finite().nonnegative().nullish(),
      }),
    )
    .min(2)
    .max(20),
});
const responseSchema = z.object({
  success: z.boolean(),
  manifests: z.array(planSchema).max(1),
  unassignedOrders: z.array(UuidSchema).max(10),
  provenance: z.object({
    version: z.literal(1),
    executionId: UuidSchema,
    solver: z.object({
      engine: z.enum(['ORTOOLS', 'HEURISTIC', 'NONE']),
      outcome: z.string(),
    }),
    matrix: z.object({
      distanceSource: z.string(),
      durationSource: z.string(),
      complete: z.boolean(),
    }),
    returnedMetrics: z.object({
      distanceSource: z.string(),
      durationSource: z.string(),
    }),
    finalPacking: z.string(),
    inputsComplete: z.boolean(),
  }),
});
export interface AgentSimulationHttp {
  get(service: 'order' | 'fleet' | 'location', path: string): Promise<unknown>;
  post(
    path: '/api/v1/routing/optimize-vrp' | '/api/v1/routing/check-packing',
    body: unknown,
  ): Promise<unknown>;
}
const object = z.record(z.string(), z.unknown());
const rows = z.array(object).max(100);
const unwrap = (raw: unknown): Record<string, unknown> => {
  const value = object.parse(raw);
  return value.data === undefined ? value : object.parse(value.data);
};
const list = (raw: unknown) => {
  if (Array.isArray(raw)) return rows.parse(raw);
  const value = object.parse(raw);
  return rows.parse(value.data ?? value.value);
};

/** Narrow read-only slice: one source parent, all its retained physical units,
 * up to three AVAILABLE alternative pairs. No dispatch/Payment writer port. */
export class AgentVrpSimulation {
  constructor(
    private readonly query: AgentBusinessRead,
    private readonly http: AgentSimulationHttp,
    private readonly clock: () => string = () => new Date().toISOString(),
  ) {}

  private async source(manifestId: string) {
    const result = z
      .array(object)
      .length(1)
      .parse(
        await this.query(
          `SELECT jsonb_build_object('id',m.id,'status',m.status,'offerResolution',m.offer_resolution,'driverId',m.driver_id,'vehicleId',m.vehicle_id,'excludedDriverIds',m.excluded_driver_ids,'excludedVehicleIds',m.excluded_vehicle_ids,'stops',(SELECT coalesce(jsonb_agg(jsonb_build_object('parentOrderId',s.order_id,'shipmentUnitIds',s.shipment_unit_ids,'stopType',s.stop_type)),'[]'::jsonb) FROM public.manifest_stops s WHERE s.manifest_id=m.id)) AS data FROM public.manifests m WHERE m.id=$1`,
          [manifestId],
        ),
      );
    return object.parse(result[0].data);
  }
  private async reserved(parent: string, driver: string, vehicle: string) {
    const result = z
      .array(z.object({ blocked: z.boolean() }))
      .length(1)
      .parse(
        await this.query(
          `SELECT (EXISTS (SELECT 1 FROM public.manifests m WHERE m.status IN ('OFFERED','ASSIGNED','IN_PROGRESS') AND (m.driver_id=$2 OR m.vehicle_id=$3 OR EXISTS (SELECT 1 FROM public.manifest_stops s WHERE s.manifest_id=m.id AND s.order_id=$1))) OR EXISTS (SELECT 1 FROM public.manifest_addon_offers a WHERE a.status='PENDING' AND (a.driver_id=$2 OR a.vehicle_id=$3 OR a.new_order_ids @> jsonb_build_array($1::text) OR EXISTS (SELECT 1 FROM jsonb_array_elements(a.new_order_snapshots) j WHERE j->>'parentOrderId'=$1::text)))) AS blocked`,
          [parent, driver, vehicle],
        ),
      );
    return result[0].blocked;
  }
  private async localOrder(parentOrderId: string) {
    const localRows = z
      .array(z.object({ data: object }))
      .length(1)
      .parse(
        await this.query(
          "SELECT jsonb_build_object('dispatchStatus',dispatch_status,'handoffLat',handoff_lat,'handoffLng',handoff_lng) AS data FROM public.dispatcher_orders WHERE order_id=$1",
          [parentOrderId],
        ),
      );
    return localRows[0].data;
  }
  private parcels(order: Record<string, unknown>, unitIds: string[]) {
    if (order.serviceType !== 'STANDARD')
      throw new Error('SERVICE_TYPE_OUT_OF_SCOPE');
    if (
      !['CREATED', 'DELAYED', 'PARTIALLY_ASSIGNED'].includes(
        String(order.status),
      ) ||
      order.status === 'PAYMENT_PENDING'
    )
      throw new Error('ORDER_INELIGIBLE');
    const contact = object.parse(order.contact);
    const items = rows.parse(order.items);
    const units = rows.parse(order.shipmentUnits);
    return unitIds.map((id) => {
      const unit = units.find((u) => u.id === id);
      if (
        !unit ||
        unit.status !== 'CREATED' ||
        unit.driverId != null ||
        unit.pickupProgress !== 'NOT_STARTED'
      )
        throw new Error('UNIT_INELIGIBLE');
      const item = items.find((i) => i.id === unit.orderItemId);
      if (!item) throw new Error('PARCEL_DIMENSIONS_MISSING');
      const lengthCm = positive.parse(item.length),
        widthCm = positive.parse(item.width),
        heightCm = positive.parse(item.height);
      return parcelSchema.parse({
        orderId: id,
        weightKg: item.weight,
        volumeCbm: (lengthCm * widthCm * heightCm) / 1000000,
        lengthCm,
        widthCm,
        heightCm,
        pickup: { lat: contact.senderLat, lng: contact.senderLng },
        delivery: { lat: contact.receiverLat, lng: contact.receiverLng },
        ...(order.pickupTimeWindow == null
          ? {}
          : { pickupTimeWindow: order.pickupTimeWindow }),
        ...(order.deliveryTimeWindow == null
          ? {}
          : { deliveryTimeWindow: order.deliveryTimeWindow }),
      });
    });
  }
  private vehicle(
    driver: Record<string, unknown>,
    raw: Record<string, unknown>,
    location: Record<string, unknown>,
  ) {
    if (
      driver.verifyStatus !== 'APPROVED' ||
      driver.accountLocked !== false ||
      driver.status !== 'AVAILABLE' ||
      raw.status !== 'ACTIVE' ||
      driver.currentVehicleId !== raw.id ||
      raw.currentDriverId !== driver.id
    )
      throw new Error('FLEET_INELIGIBLE');
    const age =
      Date.parse(this.clock()) - Date.parse(String(location.lastSeenAt));
    if (
      location.driverId !== driver.id ||
      location.isStale === true ||
      !Number.isFinite(age) ||
      age < 0 ||
      age > 60000 ||
      (location.ageSeconds != null &&
        (typeof location.ageSeconds !== 'number' ||
          !Number.isFinite(location.ageSeconds) ||
          location.ageSeconds < 0 ||
          location.ageSeconds > 60))
    )
      throw new Error('LOCATION_NOT_FRESH');
    const length = positive.parse(raw.boxLength) / 100,
      width = positive.parse(raw.boxWidth) / 100,
      height = positive.parse(raw.boxHeight) / 100;
    return vehicleSchema.parse({
      driverId: driver.id,
      vehicleId: raw.id,
      maxWeightKg: raw.maxWeight,
      maxVolumeCbm: length * width * height,
      boxLengthM: length,
      boxWidthM: width,
      boxHeightM: height,
      currentLocation: { lat: location.latitude, lng: location.longitude },
      currentWeightKg: 0,
      currentVolumeCbm: 0,
      pendingStops: [],
      ...(raw.shiftTimeWindow == null
        ? {}
        : { shiftTimeWindow: raw.shiftTimeWindow }),
    });
  }
  private verifyPlan(
    raw: unknown,
    parcels: z.infer<typeof parcelSchema>[],
    vehicle: z.infer<typeof vehicleSchema>,
  ) {
    const response = responseSchema.parse(raw);
    if (
      !response.success ||
      response.manifests.length !== 1 ||
      response.unassignedOrders.length
    )
      throw new Error('NO_FEASIBLE_PLAN');
    const provenance = response.provenance;
    if (
      provenance.solver.engine !== 'ORTOOLS' ||
      provenance.solver.outcome !== 'SOLUTION' ||
      !provenance.matrix.complete ||
      provenance.matrix.distanceSource !== 'OSRM' ||
      provenance.matrix.durationSource !== 'OSRM' ||
      provenance.returnedMetrics.distanceSource !== 'OSRM' ||
      provenance.returnedMetrics.durationSource !==
        'SPEED_PLUS_HANDLING_ESTIMATE' ||
      !provenance.inputsComplete ||
      provenance.finalPacking !== 'PASS'
    )
      throw new Error('ROUTING_UNVERIFIED');
    const plan = response.manifests[0];
    if (
      plan.driverId !== vehicle.driverId ||
      plan.vehicleId !== vehicle.vehicleId ||
      plan.packingWarnings.length ||
      plan.orderIds.length !== parcels.length ||
      new Set(plan.orderIds).size !== parcels.length ||
      parcels.some((p) => !plan.orderIds.includes(p.orderId)) ||
      plan.stops.length !== parcels.length * 2
    )
      throw new Error('UNIT_COVERAGE_INVALID');
    let weight = 0,
      volume = 0,
      previousEta = -1;
    const picked = new Set<string>(),
      delivered = new Set<string>();
    for (const [i, stop] of plan.stops.entries()) {
      const parcel = parcels.find((p) => p.orderId === stop.orderId);
      if (!parcel || stop.sequence !== i + 1)
        throw new Error('UNIT_COVERAGE_INVALID');
      const point = stop.type === 'PICKUP' ? parcel.pickup : parcel.delivery;
      if (
        Math.abs(stop.lat - point.lat) > 1e-6 ||
        Math.abs(stop.lng - point.lng) > 1e-6
      )
        throw new Error('ROUTE_LOCATION_MISMATCH');
      if (stop.type === 'PICKUP') {
        if (picked.has(stop.orderId)) throw new Error('PRECEDENCE_INVALID');
        picked.add(stop.orderId);
        weight += parcel.weightKg;
        volume += parcel.volumeCbm;
      } else {
        if (!picked.has(stop.orderId) || delivered.has(stop.orderId))
          throw new Error('PRECEDENCE_INVALID');
        delivered.add(stop.orderId);
        weight -= parcel.weightKg;
        volume -= parcel.volumeCbm;
      }
      if (
        weight > vehicle.maxWeightKg + 1e-6 ||
        volume > vehicle.maxVolumeCbm + 1e-6
      )
        throw new Error('CAPACITY_EXCEEDED');
      const window =
        stop.type === 'PICKUP'
          ? parcel.pickupTimeWindow
          : parcel.deliveryTimeWindow;
      if ((window || vehicle.shiftTimeWindow) && stop.etaMin == null)
        throw new Error('TIME_WINDOWS_UNVERIFIED');
      if (stop.etaMin != null) {
        if (
          stop.etaMin < previousEta ||
          (window &&
            (stop.etaMin < window.startMin || stop.etaMin > window.endMin)) ||
          (vehicle.shiftTimeWindow &&
            (stop.etaMin < vehicle.shiftTimeWindow.startMin ||
              stop.etaMin > vehicle.shiftTimeWindow.endMin))
        )
          throw new Error('TIME_WINDOWS_INVALID');
        previousEta = stop.etaMin;
      }
    }
    if (delivered.size !== parcels.length)
      throw new Error('UNIT_COVERAGE_INVALID');
    return plan;
  }

  async simulate(
    manifestIdInput: string,
    parentOrderIdInput: string,
    evidenceRef: string,
  ): Promise<VrpSimulationSummary> {
    const manifestId = UuidSchema.parse(manifestIdInput),
      parentOrderId = UuidSchema.parse(parentOrderIdInput);
    const snapshotAt = this.clock();
    let fingerprint = hash({ manifestId, parentOrderId, snapshotAt });
    const proposals: VrpSimulationSummary['proposals'] = [],
      reasons = new Set<string>();
    let dependencyFailure = false;
    try {
      const source = await this.source(manifestId);
      if (
        source.id !== manifestId ||
        source.status !== 'REJECTED' ||
        source.offerResolution !== 'RETRY_EXHAUSTED'
      )
        throw new Error('SOURCE_NOT_EXHAUSTED');
      const stops = rows.parse(source.stops);
      const unitIds = [
        ...new Set(
          stops
            .filter(
              (s) =>
                s.parentOrderId === parentOrderId && s.stopType === 'PICKUP',
            )
            .flatMap((s) => z.array(UuidSchema).parse(s.shipmentUnitIds)),
        ),
      ].sort();
      if (!unitIds.length || unitIds.length > 10)
        throw new Error('SOURCE_UNITS_INCOMPLETE');
      const order = unwrap(
        await this.http.get('order', `/api/v1/orders/${parentOrderId}`),
      );
      if (order.id !== parentOrderId) throw new Error('ORDER_SCOPE_MISMATCH');
      const local = await this.localOrder(parentOrderId);
      if (
        !['PENDING', 'WAITING_FOR_DRIVER', 'DISPATCHED'].includes(
          String(local.dispatchStatus),
        ) ||
        local.handoffLat != null ||
        local.handoffLng != null
      )
        throw new Error('ORDER_CONTEXT_INCOMPLETE');
      const parcels = this.parcels(order, unitIds);
      const [drivers, vehicles] = await Promise.all([
        this.http.get('fleet', '/api/v1/drivers').then(list),
        this.http.get('fleet', '/api/v1/vehicles').then(list),
      ]);
      const excludedDrivers = z
        .array(UuidSchema)
        .parse(source.excludedDriverIds);
      const excludedVehicles = z
        .array(UuidSchema)
        .parse(source.excludedVehicleIds);
      const candidates = vehicles
        .filter(
          (v) =>
            v.id !== source.vehicleId &&
            !excludedVehicles.includes(String(v.id)) &&
            v.currentDriverId !== source.driverId &&
            !excludedDrivers.includes(String(v.currentDriverId)) &&
            drivers.some(
              (d) =>
                d.id === v.currentDriverId &&
                d.status === 'AVAILABLE' &&
                d.verifyStatus === 'APPROVED' &&
                d.accountLocked === false,
            ),
        )
        .sort((a, b) => String(a.id).localeCompare(String(b.id)))
        .slice(0, 3);
      if (!candidates.length) reasons.add('NO_ELIGIBLE_ALTERNATIVE');
      const inputs: unknown[] = [];
      for (const raw of candidates) {
        try {
          const driverId = UuidSchema.parse(raw.currentDriverId),
            vehicleId = UuidSchema.parse(raw.id);
          const [driver, vehicleRaw, locationRaw] = await Promise.all([
            this.http.get('fleet', `/api/v1/drivers/${driverId}`).then(unwrap),
            this.http
              .get('fleet', `/api/v1/vehicles/${vehicleId}`)
              .then(unwrap),
            this.http
              .get('location', `/api/v1/locations/internal/drivers/${driverId}`)
              .then(unwrap),
          ]);
          if (driver.id !== driverId || vehicleRaw.id !== vehicleId)
            throw new Error('FLEET_SCOPE_MISMATCH');
          const vehicle = this.vehicle(driver, vehicleRaw, locationRaw);
          if (await this.reserved(parentOrderId, driverId, vehicleId))
            throw new Error('RESOURCE_RESERVED');
          if (
            parcels.reduce((sum, p) => sum + p.weightKg, 0) >
              vehicle.maxWeightKg ||
            parcels.reduce((sum, p) => sum + p.volumeCbm, 0) >
              vehicle.maxVolumeCbm
          )
            throw new Error('CAPACITY_EXCEEDED');
          const request = { orders: parcels, vehicles: [vehicle] };
          inputs.push(request);
          const plan = this.verifyPlan(
            await this.http.post('/api/v1/routing/optimize-vrp', request),
            parcels,
            vehicle,
          );
          const packing = z
            .object({
              is_feasible: z.boolean(),
              packed_orders: z.array(UuidSchema),
              failed_orders: z.array(UuidSchema),
            })
            .parse(
              await this.http.post('/api/v1/routing/check-packing', {
                orders: parcels,
                vehicle,
              }),
            );
          if (
            !packing.is_feasible ||
            packing.failed_orders.length ||
            packing.packed_orders.length !== parcels.length ||
            new Set(packing.packed_orders).size !== parcels.length ||
            parcels.some((p) => !packing.packed_orders.includes(p.orderId))
          )
            throw new Error('PACKING_INVALID');
          // Re-read before recording a proposal. No distributed atomicity is implied.
          const [
            currentSource,
            currentOrder,
            currentDriver,
            currentVehicle,
            currentLocation,
            reserved,
            currentLocal,
          ] = await Promise.all([
            this.source(manifestId),
            this.http
              .get('order', `/api/v1/orders/${parentOrderId}`)
              .then(unwrap),
            this.http.get('fleet', `/api/v1/drivers/${driverId}`).then(unwrap),
            this.http
              .get('fleet', `/api/v1/vehicles/${vehicleId}`)
              .then(unwrap),
            this.http
              .get('location', `/api/v1/locations/internal/drivers/${driverId}`)
              .then(unwrap),
            this.reserved(parentOrderId, driverId, vehicleId),
            this.localOrder(parentOrderId),
          ]);
          if (
            hash(currentLocal) !== hash(local) ||
            hash(currentSource) !== hash(source) ||
            currentOrder.id !== parentOrderId ||
            reserved ||
            hash(this.parcels(currentOrder, unitIds)) !== hash(parcels) ||
            currentDriver.id !== driverId ||
            currentVehicle.id !== vehicleId
          )
            throw new Error('SNAPSHOT_CHANGED');
          const recheckedVehicle = this.vehicle(
            currentDriver,
            currentVehicle,
            currentLocation,
          );
          if (hash(recheckedVehicle) !== hash(vehicle))
            throw new Error('SNAPSHOT_CHANGED');
          if (Date.parse(this.clock()) - Date.parse(snapshotAt) > 60000)
            throw new Error('SNAPSHOT_STALE');
          proposals.push({
            proposalId: hash({ manifestId, parentOrderId, request, plan }),
            status: 'ADVISORY',
            executionAuthority: false,
            driverId,
            vehicleId,
            parentOrderId,
            shipmentUnitIds: unitIds,
            snapshotAt,
            expiresAt: new Date(Date.parse(snapshotAt) + 120000).toISOString(),
            reason: 'ELIGIBLE_ALTERNATIVE_AFTER_RETRY_EXHAUSTED',
            evidenceRefs: [evidenceRef],
            verifiedConstraints: [...VERIFIED_VRP_CONSTRAINTS],
            distanceKm: plan.totalDistanceKm,
            estimatedMinutes: plan.estimatedMinutes,
            metricSource: 'ROUTING_OSRM_DISTANCE_SPEED_PLUS_HANDLING_ESTIMATE',
            baseline: null,
            stops: plan.stops.map((s) => ({
              sequence: s.sequence,
              shipmentUnitId: s.orderId,
              type: s.type,
              etaMin: s.etaMin ?? null,
            })),
          });
        } catch (error) {
          const code =
            error instanceof Error && /^[A-Z][A-Z_]{0,79}$/.test(error.message)
              ? error.message
              : 'DEPENDENCY_UNAVAILABLE';
          reasons.add(code);
          if (code.includes('UNAVAILABLE') || code.includes('TIMEOUT'))
            dependencyFailure = true;
        }
      }
      if (Date.parse(this.clock()) - Date.parse(snapshotAt) > 60000) {
        proposals.length = 0;
        reasons.add('SNAPSHOT_STALE');
      }
      fingerprint = hash(inputs);
      return VrpSimulationSummarySchema.parse({
        status: proposals.length
          ? 'FEASIBLE'
          : dependencyFailure
            ? 'UNAVAILABLE'
            : 'NO_FEASIBLE_PLAN',
        snapshotAt,
        inputFingerprint: fingerprint,
        reasonCodes: [...reasons].slice(0, 20),
        proposals,
      });
    } catch (error) {
      const reason =
        error instanceof Error && /^[A-Z][A-Z_]{0,79}$/.test(error.message)
          ? error.message
          : 'DEPENDENCY_UNAVAILABLE';
      return VrpSimulationSummarySchema.parse({
        status:
          reason === 'DEPENDENCY_UNAVAILABLE' ? 'UNAVAILABLE' : 'INCOMPLETE',
        snapshotAt,
        inputFingerprint: fingerprint,
        reasonCodes: [reason],
        proposals: [],
      });
    }
  }
}
