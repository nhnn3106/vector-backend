import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  InvestigationReadBundleSchema,
  InvestigationSelectionSchema,
  ManifestReadSchema,
  OrderReadSchema,
  DriverReadSchema,
  VehicleReadSchema,
  LocalOrderReadSchema,
  ReservationReadSchema,
  type InvestigationSelection,
} from '../adapters/investigation-read.contracts';
import {
  CaseReferenceSchema,
  UuidSchema,
  UtcTimestampSchema,
} from '../contracts/agent.schemas';
import { AgentProducerEventReader } from './agent-producer-event.reader';
import type {
  AgentAdvisoryPorts,
  AgentCascadingPorts,
} from './agent-advisory.orchestrator';

export type AgentBusinessRead = (
  sql: string,
  parameters: readonly string[],
) => Promise<unknown>;
export type AgentBackendGet = (
  service: 'order' | 'fleet',
  path: string,
) => Promise<unknown>;
const alias = (kind: string, id: string) =>
  `${kind}_${createHash('sha256').update(id.toLowerCase()).digest('hex').slice(0, 24)}`;
const rowSchema = z.object({
  data: z.unknown(),
  updatedAt: z.preprocess(
    (value) => (value instanceof Date ? value.toISOString() : value),
    UtcTimestampSchema.nullable(),
  ),
});
const stopProjection = `jsonb_build_object('parentOrderId',s.order_id,'shipmentUnitIds',s.shipment_unit_ids,'stopType',s.stop_type,'status',s.status)`;
const stops = `(SELECT coalesce(jsonb_agg(${stopProjection} ORDER BY s.sequence_order,s.id),'[]'::jsonb) FROM public.manifest_stops s WHERE s.manifest_id=m.id)`;

/** Explicit projections against existing producer tables; the host must inject a
 * least-privilege SELECT-only connection. No connection or startup is performed.
 * The source driver/vehicle is investigated as historical context, not recommended.
 */
export class AgentProductionReadPorts implements AgentAdvisoryPorts {
  readonly reads = {
    read: (selection: Readonly<InvestigationSelection>) => this.read(selection),
  };
  private readonly producer: AgentProducerEventReader;
  constructor(
    private readonly query: AgentBusinessRead,
    private readonly get: AgentBackendGet,
    private readonly clock: () => string = () => new Date().toISOString(),
  ) {
    this.producer = new AgentProducerEventReader(query);
  }
  attestEvent(input: Parameters<AgentProducerEventReader['attestEvent']>[0]) {
    return this.producer.attestEvent(input);
  }
  readonly cascading: AgentCascadingPorts = {
    attestCascadingEvent: (event) => this.producer.attestCascadingEvent(event),
    cascadingEvidence: (warningId) =>
      this.producer.cascadingEvidence(warningId),
    orderFacts: async (parentOrderIdInput) => {
      const parentOrderId = UuidSchema.parse(parentOrderIdInput).toLowerCase();
      try {
        // OrderController returns ApiResponse<OrderResponse>.
        const raw = z
          .object({ data: z.record(z.string(), z.unknown()) })
          .parse(
            await this.get('order', `/api/v1/orders/${parentOrderId}`),
          ).data;
        if (String(raw.id).toLowerCase() !== parentOrderId) return null;
        const text = (value: unknown) =>
          typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(value)
            ? value
            : null;
        const items = z
          .array(z.object({ declaredValue: z.unknown() }).passthrough())
          .max(100)
          .safeParse(raw.items);
        const values = items.success
          ? items.data.map((item) =>
              typeof item.declaredValue === 'number' ||
              typeof item.declaredValue === 'string'
                ? Number(item.declaredValue)
                : Number.NaN,
            )
          : [];
        // A recorded attribute only; never a basis for lowering declared value.
        const declared =
          values.length &&
          values.every((v) => Number.isSafeInteger(v) && v >= 0)
            ? String(values.reduce((sum, v) => sum + v, 0))
            : null;
        return {
          ORDER_STATUS: text(raw.status),
          PAYMENT_STATUS: text(raw.paymentStatus),
          SERVICE_TYPE: text(raw.serviceType),
          DECLARED_VALUE_TOTAL: declared,
        };
      } catch {
        // Dependency and malformed-response failures stay unknown evidence.
        return null;
      }
    },
  };
  private async manifest(id: string) {
    const rows = z
      .array(rowSchema)
      .max(1)
      .parse(
        await this.query(
          `SELECT jsonb_build_object('id',m.id,'status',m.status,'serviceType',m.service_type,'offerResolution',m.offer_resolution,'offerAttempt',m.offer_attempt,'driverId',m.driver_id,'vehicleId',m.vehicle_id,'excludedDriverIds',m.excluded_driver_ids,'excludedVehicleIds',m.excluded_vehicle_ids,'stops',${stops}) AS data, m.updated_at AS "updatedAt" FROM public.manifests m WHERE m.id=$1`,
          [id],
        ),
      );
    return rows[0] ?? null;
  }
  async select(
    manifestIdInput: string,
    caseRefInput: string,
  ): Promise<InvestigationSelection> {
    const manifestId = UuidSchema.parse(manifestIdInput).toLowerCase();
    const caseRef = CaseReferenceSchema.parse(caseRefInput);
    const row = await this.manifest(manifestId);
    if (!row) throw new Error('AGENT_SELECTION_SOURCE_MISSING');
    const manifest = ManifestReadSchema.parse(row.data);
    const retained = await this.producer.retainedByManifest(manifestId);
    const stop = manifest.stops.find(
      (s) =>
        s.shipmentUnitIds?.length &&
        retained.parentOrderIds.some(
          (id) => id.toLowerCase() === s.parentOrderId.toLowerCase(),
        ),
    );
    if (
      manifest.id.toLowerCase() !== manifestId ||
      manifest.offerResolution !== 'RETRY_EXHAUSTED' ||
      !stop ||
      !manifest.driverId ||
      !manifest.vehicleId
    )
      throw new Error('AGENT_SELECTION_SOURCE_INCOMPLETE');
    return InvestigationSelectionSchema.parse({
      caseRef,
      manifestId,
      parentOrderId: stop.parentOrderId,
      shipmentUnitId: stop.shipmentUnitIds![0],
      driverId: manifest.driverId,
      vehicleId: manifest.vehicleId,
      orderRef: alias('order', stop.parentOrderId),
      candidateRef: alias(
        'candidate',
        `${manifest.driverId}:${manifest.vehicleId}`,
      ),
      caseEvidenceRef: alias('evidence', randomUUID()),
      orderEvidenceRef: alias('evidence', randomUUID()),
      fleetEvidenceRef: alias('evidence', randomUUID()),
      caseToolCallId: randomUUID(),
      orderToolCallId: randomUUID(),
    });
  }
  private async observe(
    schema: z.ZodType,
    operation: () => Promise<{
      data: unknown;
      updatedAt: string | null;
    } | null>,
    complete = true,
  ) {
    try {
      const row = await operation();
      if (!row)
        return {
          availability: 'NOT_FOUND' as const,
          readId: randomUUID(),
          observedAt: this.clock(),
          sourceUpdatedAt: null,
          complete: false as const,
          data: null,
        };
      return {
        availability: 'AVAILABLE' as const,
        readId: randomUUID(),
        observedAt: this.clock(),
        sourceUpdatedAt: row.updatedAt,
        complete,
        data: schema.parse(row.data),
      };
    } catch {
      // Dependency, malformed-response and authorization failures are UNKNOWN
      // evidence. Never fabricate an empty successful source or log raw responses.
      return {
        availability: 'UNAVAILABLE' as const,
        readId: randomUUID(),
        observedAt: this.clock(),
        sourceUpdatedAt: null,
        complete: false as const,
        data: null,
      };
    }
  }
  private async read(input: Readonly<InvestigationSelection>) {
    const s = InvestigationSelectionSchema.parse(input);
    const [
      manifest,
      order,
      localOrder,
      reservations,
      driver,
      vehicle,
      exhaustion,
    ] = await Promise.all([
      this.observe(ManifestReadSchema, () => this.manifest(s.manifestId)),
      this.observe(OrderReadSchema, async () => {
        // OrderController returns ApiResponse<OrderResponse>; fleet returns DTO directly.
        const envelope = z
          .object({ data: z.record(z.string(), z.unknown()) })
          .parse(await this.get('order', `/api/v1/orders/${s.parentOrderId}`));
        const raw = envelope.data;
        const units = z
          .array(z.record(z.string(), z.unknown()))
          .max(100)
          .parse(raw.shipmentUnits);
        return {
          updatedAt: UtcTimestampSchema.nullable().parse(raw.updatedAt ?? null),
          data: {
            id: raw.id,
            status: raw.status,
            serviceType: raw.serviceType,
            paymentStatus: raw.paymentStatus,
            shipmentUnits: units.map((u) => ({
              id: u.id,
              status: u.status,
              pickupProgress: u.pickupProgress,
              driverId: u.driverId ?? null,
              updatedAt: u.updatedAt ?? null,
            })),
          },
        };
      }),
      this.observe(LocalOrderReadSchema, async () => {
        const rows = z
          .array(rowSchema)
          .max(1)
          .parse(
            await this.query(
              `SELECT jsonb_build_object('orderId',order_id,'dispatchStatus',dispatch_status,'handoffLat',handoff_lat,'handoffLng',handoff_lng) AS data,updated_at AS "updatedAt" FROM public.dispatcher_orders WHERE order_id=$1`,
              [s.parentOrderId],
            ),
          );
        return rows[0] ?? null;
      }),
      this.observe(ReservationReadSchema, async () => {
        const manifests = z
          .array(z.object({ data: z.unknown() }))
          .max(101)
          .parse(
            await this.query(
              `SELECT jsonb_build_object('id',m.id,'status',m.status,'driverId',m.driver_id,'vehicleId',m.vehicle_id,'stops',${stops}) AS data FROM public.manifests m WHERE m.status IN ('OFFERED','ASSIGNED','IN_PROGRESS') AND (m.driver_id=$2 OR m.vehicle_id=$3 OR EXISTS (SELECT 1 FROM public.manifest_stops x WHERE x.manifest_id=m.id AND x.order_id=$1)) ORDER BY m.id LIMIT 101`,
              [s.parentOrderId, s.driverId, s.vehicleId],
            ),
          );
        const addons = z
          .array(z.object({ data: z.unknown() }))
          .max(101)
          .parse(
            await this.query(
              `SELECT jsonb_build_object('id',a.id,'status',a.status,'newOrderIds',a.new_order_ids,'newOrderSnapshots',(SELECT coalesce(jsonb_agg(jsonb_build_object('orderId',j->>'orderId','parentOrderId',j->>'parentOrderId','shipmentUnitId',j->>'shipmentUnitId')),'[]'::jsonb) FROM jsonb_array_elements(a.new_order_snapshots) j)) AS data FROM public.manifest_addon_offers a WHERE a.status='PENDING' AND (a.driver_id=$2 OR a.vehicle_id=$3 OR a.new_order_ids @> jsonb_build_array($1::text) OR EXISTS (SELECT 1 FROM jsonb_array_elements(a.new_order_snapshots) j WHERE j->>'parentOrderId'=$1::text OR j->>'shipmentUnitId'=$4)) ORDER BY a.id LIMIT 101`,
              [s.parentOrderId, s.driverId, s.vehicleId, s.shipmentUnitId],
            ),
          );
        if (manifests.length > 100 || addons.length > 100)
          throw new Error('AGENT_RESERVATION_TRUNCATED');
        return {
          data: {
            manifests: manifests.map((r) => r.data),
            addons: addons.map((r) => r.data),
          },
          updatedAt: null,
        };
      }),
      this.observe(DriverReadSchema, async () => {
        const raw = z
          .record(z.string(), z.unknown())
          .parse(await this.get('fleet', `/api/v1/drivers/${s.driverId}`));
        return {
          updatedAt: null,
          data: {
            id: raw.id,
            status: raw.status,
            verifyStatus: raw.verifyStatus,
            accountLocked: raw.accountLocked,
            currentVehicleId: raw.currentVehicleId ?? null,
          },
        };
      }),
      this.observe(VehicleReadSchema, async () => {
        const raw = z
          .record(z.string(), z.unknown())
          .parse(await this.get('fleet', `/api/v1/vehicles/${s.vehicleId}`));
        return {
          updatedAt: null,
          data: {
            id: raw.id,
            status: raw.status,
            currentDriverId: raw.currentDriverId ?? null,
          },
        };
      }),
      this.observe(z.unknown(), async () => ({
        data: await this.producer.retainedByManifest(s.manifestId),
        updatedAt: null,
      })),
    ]);
    return InvestigationReadBundleSchema.parse({
      manifest,
      order,
      localOrder,
      reservations,
      driver,
      vehicle,
      exhaustion,
    });
  }
}
