import { createHash } from 'node:crypto';
import { z } from 'zod';
import { UuidSchema } from '../contracts/agent.schemas';
import {
  MultiVehicleSplitSummarySchema,
  VERIFIED_MULTI_VEHICLE_CONSTRAINTS,
  type MultiVehicleSplitSummary,
} from '../contracts/vrp-proposal.schemas';
import type { AgentBusinessRead } from './agent-production-read.ports';
import type { AgentSimulationHttp } from './agent-vrp.simulation';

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
  orderIds: z.array(UuidSchema).min(1).max(50),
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
    .max(100),
});
const multiVehicleResponseSchema = z.object({
  success: z.boolean(),
  manifests: z.array(planSchema).max(3),
  unassignedOrders: z.array(UuidSchema).max(100),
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
const packingResultSchema = z.object({
  is_feasible: z.boolean(),
  packed_orders: z.array(UuidSchema),
  failed_orders: z.array(UuidSchema),
});

const object = z.record(z.string(), z.unknown());
const rows = z.array(object).max(500);
const unwrap = (raw: unknown): Record<string, unknown> => {
  const value = object.parse(raw);
  return value.data === undefined ? value : object.parse(value.data);
};
const list = (raw: unknown) => {
  if (Array.isArray(raw)) return rows.parse(raw);
  const value = object.parse(raw);
  return rows.parse(value.data ?? value.value);
};

type VehicleCandidate = z.infer<typeof vehicleSchema>;
type Parcel = z.infer<typeof parcelSchema>;
type VehicleCombination = VehicleCandidate[];

export class AgentMultiVehicleVrpSimulation {
  constructor(
    private readonly query: AgentBusinessRead,
    private readonly http: AgentSimulationHttp,
    private readonly clock: () => string = () => new Date().toISOString(),
  ) {}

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

  /** Unit-level for the order: other parts of the same parent may already be on a manifest. */
  private async unitsReserved(parentOrderId: string, unitIds: string[]) {
    const result = z
      .array(z.object({ blocked: z.boolean() }))
      .length(1)
      .parse(
        await this.query(
          `SELECT (EXISTS (SELECT 1 FROM public.manifests m JOIN public.manifest_stops s ON s.manifest_id=m.id WHERE m.status IN ('OFFERED','ASSIGNED','IN_PROGRESS') AND s.order_id=$1 AND (s.shipment_unit_ids IS NULL OR s.shipment_unit_ids ?| ARRAY(SELECT jsonb_array_elements_text($2::jsonb)))) OR EXISTS (SELECT 1 FROM public.manifest_addon_offers a WHERE a.status='PENDING' AND (a.new_order_ids @> jsonb_build_array($1::text) OR EXISTS (SELECT 1 FROM jsonb_array_elements(a.new_order_snapshots) j WHERE j->>'parentOrderId'=$1::text)))) AS blocked`,
          [parentOrderId, JSON.stringify(unitIds)],
        ),
      );
    return result[0].blocked;
  }

  private async vehicleBusy(driverId: string, vehicleId: string) {
    const result = z
      .array(z.object({ blocked: z.boolean() }))
      .length(1)
      .parse(
        await this.query(
          `SELECT (EXISTS (SELECT 1 FROM public.manifests m WHERE m.status IN ('OFFERED','ASSIGNED','IN_PROGRESS') AND (m.driver_id=$1 OR m.vehicle_id=$2)) OR EXISTS (SELECT 1 FROM public.manifest_addon_offers a WHERE a.status='PENDING' AND (a.driver_id=$1 OR a.vehicle_id=$2))) AS blocked`,
          [driverId, vehicleId],
        ),
      );
    return result[0].blocked;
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

  private buildVehicle(
    driver: Record<string, unknown>,
    raw: Record<string, unknown>,
    location: Record<string, unknown>,
  ): VehicleCandidate {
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

  private findCombinations(
    vehicles: VehicleCandidate[],
    totalWeight: number,
    totalVolume: number,
    largestItemWeight: number,
    largestItemVolume: number,
  ): VehicleCombination[] {
    const sorted = [...vehicles].sort((a, b) => b.maxWeightKg - a.maxWeightKg);
    const combinations: VehicleCombination[] = [];
    const maxCombinations = 10;

    for (
      let i = 0;
      i < sorted.length && combinations.length < maxCombinations;
      i++
    ) {
      if (
        sorted[i].maxWeightKg < largestItemWeight ||
        sorted[i].maxVolumeCbm < largestItemVolume
      )
        continue;
      for (
        let j = i + 1;
        j < sorted.length && combinations.length < maxCombinations;
        j++
      ) {
        const pair = [sorted[i], sorted[j]];
        const pairWeight = pair.reduce((s, v) => s + v.maxWeightKg, 0);
        const pairVolume = pair.reduce((s, v) => s + v.maxVolumeCbm, 0);
        if (pairWeight >= totalWeight && pairVolume >= totalVolume) {
          combinations.push(pair);
          continue;
        }
        for (
          let k = j + 1;
          k < sorted.length && combinations.length < maxCombinations;
          k++
        ) {
          const triple = [sorted[i], sorted[j], sorted[k]];
          const tripleWeight = triple.reduce((s, v) => s + v.maxWeightKg, 0);
          const tripleVolume = triple.reduce((s, v) => s + v.maxVolumeCbm, 0);
          if (tripleWeight >= totalWeight && tripleVolume >= totalVolume) {
            combinations.push(triple);
          }
        }
      }
    }
    return combinations;
  }

  private verifyMultiVehiclePlan(
    raw: unknown,
    parcels: Parcel[],
    vehicles: VehicleCandidate[],
  ) {
    const response = multiVehicleResponseSchema.parse(raw);
    if (
      !response.success ||
      !response.manifests.length ||
      response.unassignedOrders.length
    )
      throw new Error('NO_FEASIBLE_PLAN');
    if (response.manifests.length < 2) throw new Error('SINGLE_VEHICLE_PLAN');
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

    const vehicleMap = new Map(vehicles.map((v) => [v.vehicleId, v]));
    const allAssigned = new Set<string>();
    for (const plan of response.manifests) {
      const vehicle = vehicleMap.get(plan.vehicleId);
      if (!vehicle || plan.driverId !== vehicle.driverId)
        throw new Error('VEHICLE_MISMATCH');
      if (plan.packingWarnings.length) throw new Error('PACKING_WARNINGS');
      for (const oid of plan.orderIds) {
        if (allAssigned.has(oid)) throw new Error('DUPLICATE_ASSIGNMENT');
        allAssigned.add(oid);
      }
      const planParcels = parcels.filter((p) =>
        plan.orderIds.includes(p.orderId),
      );
      let weight = 0,
        volume = 0;
      const picked = new Set<string>(),
        delivered = new Set<string>();
      for (const [i, stop] of plan.stops.entries()) {
        const parcel = planParcels.find((p) => p.orderId === stop.orderId);
        if (!parcel || stop.sequence !== i + 1)
          throw new Error('UNIT_COVERAGE_INVALID');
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
      }
      if (delivered.size !== planParcels.length)
        throw new Error('UNIT_COVERAGE_INVALID');
    }
    if (allAssigned.size !== parcels.length)
      throw new Error('SPLIT_INCOMPLETE');
    return response.manifests;
  }

  async simulate(
    orderIdInput: string,
    shipmentUnitIdsInput: string[],
    evidenceRef: string,
  ): Promise<MultiVehicleSplitSummary> {
    const orderId = UuidSchema.parse(orderIdInput);
    const unitIds = z
      .array(UuidSchema)
      .min(2)
      .parse(shipmentUnitIdsInput)
      .sort();
    const snapshotAt = this.clock();
    let fingerprint = hash({ orderId, unitIds, snapshotAt });
    const proposals: MultiVehicleSplitSummary['proposals'] = [];
    const reasons = new Set<string>();
    let dependencyFailure = false;

    try {
      const order = unwrap(
        await this.http.get('order', `/api/v1/orders/${orderId}`),
      );
      if (order.id !== orderId) throw new Error('ORDER_SCOPE_MISMATCH');
      const local = await this.localOrder(orderId);
      if (
        !['PENDING', 'WAITING_FOR_DRIVER', 'DISPATCHED'].includes(
          String(local.dispatchStatus),
        ) ||
        local.handoffLat != null ||
        local.handoffLng != null
      )
        throw new Error('ORDER_CONTEXT_INCOMPLETE');

      const parcels = this.parcels(order, unitIds);
      if (await this.unitsReserved(orderId, unitIds))
        throw new Error('RESERVATION_BLOCKED');
      const totalWeight = parcels.reduce((s, p) => s + p.weightKg, 0);
      const totalVolume = parcels.reduce((s, p) => s + p.volumeCbm, 0);
      const largestItemWeight = Math.max(...parcels.map((p) => p.weightKg));
      const largestItemVolume = Math.max(...parcels.map((p) => p.volumeCbm));

      const [driverList, vehicleList] = await Promise.all([
        this.http.get('fleet', '/api/v1/drivers').then(list),
        this.http.get('fleet', '/api/v1/vehicles').then(list),
      ]);

      const eligibleVehicles: VehicleCandidate[] = [];
      for (const raw of vehicleList) {
        try {
          const driverId = UuidSchema.parse(raw.currentDriverId);
          const vehicleId = UuidSchema.parse(raw.id);
          const driver = driverList.find((d) => d.id === driverId);
          if (
            !driver ||
            driver.status !== 'AVAILABLE' ||
            driver.verifyStatus !== 'APPROVED' ||
            driver.accountLocked !== false
          )
            continue;
          if (await this.vehicleBusy(driverId, vehicleId)) continue;
          const [driverDetail, vehicleDetail, locationDetail] =
            await Promise.all([
              this.http
                .get('fleet', `/api/v1/drivers/${driverId}`)
                .then(unwrap),
              this.http
                .get('fleet', `/api/v1/vehicles/${vehicleId}`)
                .then(unwrap),
              this.http
                .get(
                  'location',
                  `/api/v1/locations/internal/drivers/${driverId}`,
                )
                .then(unwrap),
            ]);
          eligibleVehicles.push(
            this.buildVehicle(driverDetail, vehicleDetail, locationDetail),
          );
        } catch {
          // skip ineligible vehicles
        }
      }

      const combinations = this.findCombinations(
        eligibleVehicles,
        totalWeight,
        totalVolume,
        largestItemWeight,
        largestItemVolume,
      );
      if (!combinations.length) {
        reasons.add('NO_FEASIBLE_COMBINATION');
        return MultiVehicleSplitSummarySchema.parse({
          status: 'NO_FEASIBLE_PLAN',
          snapshotAt,
          inputFingerprint: fingerprint,
          reasonCodes: [...reasons].slice(0, 20),
          proposals: [],
        });
      }

      const inputs: unknown[] = [];
      for (const combo of combinations.slice(0, 3)) {
        try {
          const request = { orders: parcels, vehicles: combo };
          inputs.push(request);
          const plans = this.verifyMultiVehiclePlan(
            await this.http.post('/api/v1/routing/optimize-vrp', request),
            parcels,
            combo,
          );

          // Check packing per vehicle
          for (const plan of plans) {
            const vehicle = combo.find((v) => v.vehicleId === plan.vehicleId)!;
            const planParcels = parcels.filter((p) =>
              plan.orderIds.includes(p.orderId),
            );
            const packing = packingResultSchema.parse(
              await this.http.post('/api/v1/routing/check-packing', {
                orders: planParcels,
                vehicle,
              }),
            );
            if (
              !packing.is_feasible ||
              packing.failed_orders.length ||
              packing.packed_orders.length !== planParcels.length
            )
              throw new Error('PACKING_INVALID');
          }

          // Double-read verification
          const currentOrder = unwrap(
            await this.http.get('order', `/api/v1/orders/${orderId}`),
          );
          const currentLocal = await this.localOrder(orderId);
          if (
            currentOrder.id !== orderId ||
            hash(currentLocal) !== hash(local) ||
            hash(this.parcels(currentOrder, unitIds)) !== hash(parcels) ||
            (await this.unitsReserved(orderId, unitIds))
          )
            throw new Error('SNAPSHOT_CHANGED');

          for (const vehicle of combo) {
            const [cd, cv, cl] = await Promise.all([
              this.http
                .get('fleet', `/api/v1/drivers/${vehicle.driverId}`)
                .then(unwrap),
              this.http
                .get('fleet', `/api/v1/vehicles/${vehicle.vehicleId}`)
                .then(unwrap),
              this.http
                .get(
                  'location',
                  `/api/v1/locations/internal/drivers/${vehicle.driverId}`,
                )
                .then(unwrap),
            ]);
            const rechecked = this.buildVehicle(cd, cv, cl);
            if (
              hash(rechecked) !== hash(vehicle) ||
              (await this.vehicleBusy(vehicle.driverId, vehicle.vehicleId))
            )
              throw new Error('SNAPSHOT_CHANGED');
          }

          if (Date.parse(this.clock()) - Date.parse(snapshotAt) > 60000)
            throw new Error('SNAPSHOT_STALE');

          // Compute coordination window
          const arrivals = plans.map((p) => {
            const lastDelivery = p.stops
              .filter((s) => s.type === 'DELIVERY')
              .pop();
            return lastDelivery?.etaMin ?? 0;
          });
          const earliest = Math.min(...arrivals);
          const latest = Math.max(...arrivals);

          const expiresAt = new Date(
            Date.parse(snapshotAt) + 120000,
          ).toISOString();
          proposals.push({
            proposalId: hash({ orderId, request, plans }),
            status: 'ADVISORY',
            executionAuthority: false,
            parentOrderId: orderId,
            reason: 'ELIGIBLE_MULTI_VEHICLE_SPLIT_AFTER_NO_SINGLE_CAPACITY',
            splitParts: plans.map((plan, idx) => ({
              partIndex: idx,
              vehicleId: plan.vehicleId,
              driverId: plan.driverId,
              shipmentUnitIds: plan.orderIds,
              weightKg: parcels
                .filter((p) => plan.orderIds.includes(p.orderId))
                .reduce((s, p) => s + p.weightKg, 0),
              volumeCbm: parcels
                .filter((p) => plan.orderIds.includes(p.orderId))
                .reduce((s, p) => s + p.volumeCbm, 0),
              distanceKm: plan.totalDistanceKm,
              estimatedMinutes: plan.estimatedMinutes,
              stops: plan.stops.map((s) => ({
                sequence: s.sequence,
                shipmentUnitId: s.orderId,
                type: s.type,
                etaMin: s.etaMin ?? null,
              })),
            })),
            snapshotAt,
            expiresAt,
            evidenceRefs: [evidenceRef],
            verifiedConstraints: [...VERIFIED_MULTI_VEHICLE_CONSTRAINTS],
            vrpSolverStatus: 'FEASIBLE',
            coordinationWindow: {
              earliestArrival: new Date(
                Date.parse(snapshotAt) + earliest * 60000,
              ).toISOString(),
              latestArrival: new Date(
                Date.parse(snapshotAt) + latest * 60000,
              ).toISOString(),
              spreadMinutes: latest - earliest,
            },
            metricSource: 'ROUTING_OSRM_DISTANCE_SPEED_PLUS_HANDLING_ESTIMATE',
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
      return MultiVehicleSplitSummarySchema.parse({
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
      return MultiVehicleSplitSummarySchema.parse({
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
