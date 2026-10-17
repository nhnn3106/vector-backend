import {
  type AgentExecutionContext,
  assertExecutionAuthority,
  authorizeToolResult,
} from '../contracts/agent-context';
import { UtcTimestampSchema } from '../contracts/agent.schemas';
import { OFFLINE_EVIDENCE_MAX_AGE_MS } from '../contracts/offline-decision.schemas';
import {
  InvestigationReadBundleSchema,
  InvestigationSelectionSchema,
  TrustedInvestigationResultSchema,
  type InvestigationReadPorts,
  type InvestigationSelection,
} from './investigation-read.contracts';

const same = (a: string | null, b: string | null) =>
  a !== null && b !== null && a.toLowerCase() === b.toLowerCase();
const live = ['OFFERED', 'ASSIGNED', 'IN_PROGRESS'];
// Source enums: OrderStatus, ShipmentUnitStatus and DispatcherOrder dispatchStatus.
const orderStates = [
  'PAYMENT_PENDING',
  'CREATED',
  'PARTIALLY_ASSIGNED',
  'ASSIGNED',
  'PICKING_UP',
  'PARTIALLY_PICKED_UP',
  'PICKED_UP',
  'PARTIALLY_IN_TRANSIT',
  'IN_TRANSIT',
  'PARTIALLY_DELIVERED',
  'DELIVERED',
  'DELAYED',
  'RETURNING',
  'RETURNED',
  'CANCELED',
];
const unitStates = [
  'CREATED',
  'ASSIGNED',
  'PICKING_UP',
  'PICKED_UP',
  'IN_TRANSIT',
  'DELIVERED',
  'DELAYED',
  'RETURNING',
  'RETURNED',
  'CANCELED',
];
type Verdict = 'PASS' | 'FAIL' | 'UNKNOWN';
const known = (value: string | null): value is string =>
  value !== null && value !== 'UNKNOWN';

/** No backend clients, repositories or startup hooks. Install only inside trusted
 * server composition. Injecting a port is a code trust boundary, not authentication.
 */
export function createTrustedInvestigationAdapter(
  ports: InvestigationReadPorts,
  clock: () => string,
) {
  return async (
    context: AgentExecutionContext,
    input: InvestigationSelection,
  ) => {
    const selection = Object.freeze(InvestigationSelectionSchema.parse(input));
    const startedAt = UtcTimestampSchema.parse(clock());
    assertExecutionAuthority(context, startedAt);
    if (
      selection.caseRef !== context.references.caseRef ||
      !context.references.orderRefs.includes(selection.orderRef) ||
      !context.references.candidateRefs.includes(selection.candidateRef) ||
      [
        selection.caseEvidenceRef,
        selection.orderEvidenceRef,
        selection.fleetEvidenceRef,
      ].some((ref) => !context.references.evidenceRefs.includes(ref))
    ) {
      throw new Error('INVESTIGATION_SCOPE_MISMATCH');
    }
    // Port errors are not coerced into successful empty observations.
    const bundle = InvestigationReadBundleSchema.parse(
      await ports.read(selection),
    );
    // Bundle observation is completion of collection, NOT each dependency's read time.
    const observedAt = UtcTimestampSchema.parse(clock());
    assertExecutionAuthority(context, observedAt);
    const now = Date.parse(observedAt);
    if (now < Date.parse(startedAt)) throw new Error('CLOCK_ROLLBACK');
    const rows = Object.entries(bundle);
    if (
      new Set(rows.map(([, row]) => row.readId.toLowerCase())).size !==
      rows.length
    ) {
      throw new Error('DUPLICATE_READ_EVIDENCE');
    }
    for (const [, row] of rows) {
      if (
        Date.parse(row.observedAt) > now ||
        (row.sourceUpdatedAt !== null &&
          Date.parse(row.sourceUpdatedAt) > Date.parse(row.observedAt))
      ) {
        throw new Error('INVALID_SOURCE_CLOCK');
      }
    }
    const fresh = (row: { observedAt: string }) =>
      now - Date.parse(row.observedAt) < OFFLINE_EVIDENCE_MAX_AGE_MS;
    const m =
      bundle.manifest.availability === 'AVAILABLE'
        ? bundle.manifest.data
        : null;
    const o =
      bundle.order.availability === 'AVAILABLE' ? bundle.order.data : null;
    const l =
      bundle.localOrder.availability === 'AVAILABLE'
        ? bundle.localOrder.data
        : null;
    const r =
      bundle.reservations.availability === 'AVAILABLE'
        ? bundle.reservations.data
        : null;
    const d =
      bundle.driver.availability === 'AVAILABLE' ? bundle.driver.data : null;
    const v =
      bundle.vehicle.availability === 'AVAILABLE' ? bundle.vehicle.data : null;
    const e =
      bundle.exhaustion.availability === 'AVAILABLE'
        ? bundle.exhaustion.data
        : null;
    for (const [actual, expected] of [
      [m?.id, selection.manifestId],
      [o?.id, selection.parentOrderId],
      [l?.orderId, selection.parentOrderId],
      [d?.id, selection.driverId],
      [v?.id, selection.vehicleId],
      [e?.manifestId, selection.manifestId],
    ]) {
      if (actual && !same(actual, expected!))
        throw new Error('READ_IDENTITY_MISMATCH');
    }
    if (
      o &&
      new Set(o.shipmentUnits.map((u) => u.id.toLowerCase())).size !==
        o.shipmentUnits.length
    ) {
      throw new Error('DUPLICATE_UNIT_EVIDENCE');
    }
    if (
      o?.shipmentUnits.some(
        (u) =>
          u.updatedAt !== null &&
          Date.parse(u.updatedAt) > Date.parse(bundle.order.observedAt),
      )
    ) {
      throw new Error('INVALID_UNIT_CLOCK');
    }
    if (
      r &&
      (new Set(r.manifests.map((x) => x.id.toLowerCase())).size !==
        r.manifests.length ||
        new Set(r.addons.map((x) => x.id.toLowerCase())).size !==
          r.addons.length)
    ) {
      throw new Error('DUPLICATE_RESERVATION_EVIDENCE');
    }
    if (
      e &&
      (!e.parentOrderIds.some((id) => same(id, selection.parentOrderId)) ||
        (m !== null &&
          m.offerAttempt !== null &&
          e.offerAttempt !== m.offerAttempt) ||
        Date.parse(e.occurredAt) > Date.parse(bundle.exhaustion.observedAt))
    ) {
      throw new Error('CONFLICTING_EXHAUSTION_EVIDENCE');
    }
    const unit = o?.shipmentUnits.find((u) =>
      same(u.id, selection.shipmentUnitId),
    );
    if (
      m?.stops.some(
        (s) =>
          s.shipmentUnitIds?.some((id) => same(id, selection.shipmentUnitId)) &&
          !same(s.parentOrderId, selection.parentOrderId),
      )
    ) {
      throw new Error('UNIT_PARENT_MISMATCH');
    }
    const usable = (key: keyof typeof bundle) => {
      const row = bundle[key];
      return (
        row.availability === 'AVAILABLE' &&
        row.complete &&
        fresh(row) &&
        // Fleet DTOs have no source update timestamp; do not invent one.
        (key === 'driver' || key === 'vehicle' || row.sourceUpdatedAt !== null)
      );
    };
    const result = (
      keys: (keyof typeof bundle)[],
      evaluate: () => Verdict,
    ): Verdict => (keys.every(usable) ? evaluate() : 'UNKNOWN');
    const excluded = () => {
      if (!m) return 'UNKNOWN';
      if (
        same(m.driverId, selection.driverId) ||
        same(m.vehicleId, selection.vehicleId) ||
        m.excludedDriverIds?.some((id) => same(id, selection.driverId)) ||
        m.excludedVehicleIds?.some((id) => same(id, selection.vehicleId))
      )
        return 'FAIL';
      return m.driverId &&
        m.vehicleId &&
        m.excludedDriverIds &&
        m.excludedVehicleIds
        ? 'PASS'
        : 'UNKNOWN';
    };
    const overlap = (parent: string, units: string[] | null) =>
      same(parent, selection.parentOrderId) &&
      (!units?.length ||
        units.some((id) => same(id, selection.shipmentUnitId)));
    const sourceChecks: [string, Verdict][] = [
      [
        'SOURCE_EXHAUSTED',
        result(['manifest', 'exhaustion'], () =>
          m?.status === 'REJECTED' &&
          m.offerResolution === 'RETRY_EXHAUSTED' &&
          e
            ? 'PASS'
            : 'UNKNOWN',
        ),
      ],
      ['SOURCE_TARGET_ALLOWED', result(['manifest'], excluded)],
    ];
    const orderChecks: [string, Verdict][] = [
      [
        'PAYMENT_CLEAR',
        result(['order'], () =>
          o?.status === 'PAYMENT_PENDING'
            ? 'FAIL'
            : [
                  'CREATED',
                  'PARTIALLY_ASSIGNED',
                  'ASSIGNED',
                  'PICKING_UP',
                  'PARTIALLY_PICKED_UP',
                  'PICKED_UP',
                  'PARTIALLY_IN_TRANSIT',
                  'IN_TRANSIT',
                  'PARTIALLY_DELIVERED',
                  'DELIVERED',
                  'DELAYED',
                  'RETURNING',
                  'RETURNED',
                  'CANCELED',
                ].includes(o!.status ?? '')
              ? 'PASS'
              : 'UNKNOWN',
        ),
      ],
      [
        'NOT_CANCELED',
        result(['order', 'localOrder'], () =>
          o?.status === 'CANCELED' ||
          unit?.status === 'CANCELED' ||
          l?.dispatchStatus === 'CANCELED'
            ? 'FAIL'
            : orderStates.includes(o!.status ?? '') &&
                unit &&
                unitStates.includes(unit.status ?? '') &&
                ['PENDING', 'WAITING_FOR_DRIVER', 'DISPATCHED'].includes(
                  l!.dispatchStatus ?? '',
                )
              ? 'PASS'
              : 'UNKNOWN',
        ),
      ],
      [
        'NOT_PICKED_UP',
        result(['order'], () => {
          if (!unit || !known(unit.pickupProgress) || !known(unit.status))
            return 'UNKNOWN';
          if (
            unit.pickupProgress === 'COMPLETED' ||
            [
              'PICKED_UP',
              'IN_TRANSIT',
              'DELIVERED',
              'RETURNING',
              'RETURNED',
            ].includes(unit.status)
          )
            return 'FAIL';
          return unit.pickupProgress === 'NOT_STARTED' &&
            unit.status === 'CREATED' &&
            unit.driverId === null
            ? 'PASS'
            : 'UNKNOWN';
        }),
      ],
      [
        'RESERVATION_CLEAR',
        result(['reservations'], () => {
          if (
            r!.manifests.some(
              (x) =>
                live.includes(x.status ?? '') &&
                x.stops.some(
                  (s) =>
                    [
                      'PENDING',
                      'IN_PROGRESS',
                      'ARRIVED',
                      'SUCCESS',
                      'COMPLETED',
                    ].includes(s.status ?? '') &&
                    overlap(s.parentOrderId, s.shipmentUnitIds),
                ),
            ) ||
            r!.addons.some(
              (x) =>
                x.status === 'PENDING' &&
                (x.newOrderIds.some(
                  (id) =>
                    same(id, selection.parentOrderId) ||
                    same(id, selection.shipmentUnitId),
                ) ||
                  x.newOrderSnapshots.some(
                    (u) =>
                      same(u.parentOrderId, selection.parentOrderId) &&
                      (u.shipmentUnitId === null ||
                        same(u.shipmentUnitId, selection.shipmentUnitId)),
                  )),
            )
          )
            return 'FAIL';
          if (
            r!.manifests.some(
              (x) =>
                ![...live, 'COMPLETED', 'REJECTED', 'CANCELED'].includes(
                  x.status ?? '',
                ) ||
                (live.includes(x.status ?? '') && !x.stops.length) ||
                x.stops.some(
                  (s) =>
                    ![
                      'PENDING',
                      'IN_PROGRESS',
                      'ARRIVED',
                      'SUCCESS',
                      'COMPLETED',
                      'FAILED',
                      'CANCELED',
                    ].includes(s.status ?? ''),
                ),
            ) ||
            r!.addons.some(
              (x) =>
                ![
                  'PENDING',
                  'ACCEPTED',
                  'REJECTED',
                  'EXPIRED',
                  'SUPERSEDED',
                ].includes(x.status ?? '') ||
                (x.status === 'PENDING' &&
                  (!x.newOrderIds.length ||
                    x.newOrderIds.some(
                      (id) =>
                        !x.newOrderSnapshots.some((u) => same(u.orderId, id)),
                    ) ||
                    x.newOrderSnapshots.some((u) => u.parentOrderId === null))),
            )
          )
            return 'UNKNOWN';
          return 'PASS';
        }),
      ],
    ];
    const scope: Verdict = result(['manifest', 'order', 'localOrder'], () => {
      if (
        !['STANDARD', 'EXPRESS'].includes(o!.serviceType ?? '') ||
        !['STANDARD', 'EXPRESS'].includes(m!.serviceType ?? '')
      )
        return 'UNKNOWN';
      if (
        !unit ||
        o!.serviceType !== 'STANDARD' ||
        m!.serviceType !== 'STANDARD' ||
        l!.handoffLat !== null ||
        l!.handoffLng !== null
      )
        return 'FAIL';
      if (unit.updatedAt === null || m!.stops.some((s) => !known(s.stopType)))
        return 'UNKNOWN';
      const pickups = m!.stops.filter(
        (s) =>
          s.stopType === 'PICKUP' &&
          overlap(s.parentOrderId, s.shipmentUnitIds),
      );
      if (m!.stops.some((s) => s.stopType === 'RETURN')) return 'FAIL';
      return pickups.length &&
        pickups.every((s) =>
          s.shipmentUnitIds?.some((id) => same(id, selection.shipmentUnitId)),
        )
        ? 'PASS'
        : 'UNKNOWN';
    });
    const fleetChecks: [string, Verdict][] = [
      [
        'FLEET_ELIGIBLE',
        result(['driver', 'vehicle', 'reservations'], () => {
          if (
            d!.accountLocked === true ||
            (known(d!.verifyStatus) && d!.verifyStatus !== 'APPROVED') ||
            (known(d!.status) && d!.status !== 'AVAILABLE') ||
            (known(v!.status) && v!.status !== 'ACTIVE') ||
            r!.manifests.some(
              (x) =>
                live.includes(x.status ?? '') &&
                (same(x.driverId, selection.driverId) ||
                  same(x.vehicleId, selection.vehicleId)),
            )
          )
            return 'FAIL';
          return d!.accountLocked === false &&
            d!.verifyStatus === 'APPROVED' &&
            d!.status === 'AVAILABLE' &&
            v!.status === 'ACTIVE' &&
            r!.manifests.every((x) =>
              [...live, 'COMPLETED', 'REJECTED', 'CANCELED'].includes(
                x.status ?? '',
              ),
            )
            ? 'PASS'
            : 'UNKNOWN';
        }),
      ],
      [
        'PAIRING_VALID',
        result(['driver', 'vehicle'], () =>
          d!.currentVehicleId === null || v!.currentDriverId === null
            ? 'UNKNOWN'
            : same(d!.currentVehicleId, selection.vehicleId) &&
                same(v!.currentDriverId, selection.driverId)
              ? 'PASS'
              : 'FAIL',
        ),
      ],
    ];
    const check = ([code, verdict]: [string, Verdict], ref: string) => ({
      code,
      result: verdict,
      mandatory: true,
      evidenceRefs: [ref],
    });
    const all = [
      ...sourceChecks,
      ...orderChecks,
      ...fleetChecks,
      ['SLICE_SCOPE', scope] as [string, Verdict],
    ];
    const eligibility = all.some(([, x]) => x === 'FAIL')
      ? 'NO'
      : all.some(([, x]) => x === 'UNKNOWN')
        ? 'UNKNOWN'
        : 'YES';
    const toolResult = (kind: 'case' | 'order') => {
      const isCase = kind === 'case';
      const toolCallId = isCase
        ? selection.caseToolCallId
        : selection.orderToolCallId;
      const evidenceRefs = [
        isCase ? selection.caseEvidenceRef : selection.orderEvidenceRef,
      ];
      const codes = isCase ? sourceChecks : orderChecks;
      const checks = codes.map((x) => check(x, evidenceRefs[0]));
      const toolName = isCase
        ? ('get_redispatch_case' as const)
        : ('get_order_context' as const);
      if (
        (isCase &&
          (!usable('manifest') ||
            !usable('exhaustion') ||
            !m?.offerAttempt ||
            !e)) ||
        (!isCase &&
          (!usable('order') ||
            !['STANDARD', 'EXPRESS'].includes(o?.serviceType ?? '')))
      ) {
        return {
          schemaVersion: 1 as const,
          toolCallId,
          evidenceRefs,
          status: 'ERROR' as const,
          toolName,
          error: { code: 'INVESTIGATION_FACTS_UNAVAILABLE', retryable: false },
        };
      }
      const unknown = codes
        .filter(([, x]) => x === 'UNKNOWN')
        .map(([code]) => code);
      const data = isCase
        ? {
            toolName: 'get_redispatch_case' as const,
            caseRef: selection.caseRef,
            offerAttempt: m!.offerAttempt!,
            maxRedispatchAttempts: e!.maxRedispatchAttempts,
            orderRefs: [selection.orderRef],
            checks,
          }
        : {
            toolName: 'get_order_context' as const,
            caseRef: selection.caseRef,
            orders: [
              {
                orderRef: selection.orderRef,
                serviceType: o!.serviceType as 'STANDARD' | 'EXPRESS',
                eligible: orderChecks.some(([, x]) => x === 'FAIL')
                  ? ('NO' as const)
                  : unknown.length
                    ? ('UNKNOWN' as const)
                    : ('YES' as const),
                checks,
              },
            ],
            checks: [],
          };
      return unknown.length
        ? {
            schemaVersion: 1 as const,
            toolCallId,
            evidenceRefs,
            status: 'PARTIAL' as const,
            data,
            missingFields: isCase ? [] : ['ORDER_STATE' as const],
            unknownMandatoryConstraints: unknown,
          }
        : {
            schemaVersion: 1 as const,
            toolCallId,
            evidenceRefs,
            status: 'OK' as const,
            data,
          };
    };
    const caseResult = authorizeToolResult(
      context,
      {
        toolName: 'get_redispatch_case',
        arguments: { caseRef: selection.caseRef },
      },
      toolResult('case'),
      observedAt,
    );
    const orderResult = authorizeToolResult(
      context,
      {
        toolName: 'get_order_context',
        arguments: {
          caseRef: selection.caseRef,
          orderRefs: [selection.orderRef],
        },
      },
      toolResult('order'),
      observedAt,
    );
    return TrustedInvestigationResultSchema.parse({
      caseResult,
      orderResult,
      snapshot: {
        schemaVersion: 1,
        caseRef: selection.caseRef,
        orderRef: selection.orderRef,
        parentOrderId: selection.parentOrderId,
        observedAt,
        source: {
          manifestId: selection.manifestId,
          status:
            usable('manifest') && m?.status === 'REJECTED' ? 'REJECTED' : null,
          offerResolution:
            usable('manifest') && m?.offerResolution === 'RETRY_EXHAUSTED'
              ? 'RETRY_EXHAUSTED'
              : null,
          offerAttempt: usable('manifest') ? m!.offerAttempt : null,
          maxRedispatchAttempts: usable('exhaustion')
            ? e!.maxRedispatchAttempts
            : null,
          driverId: usable('manifest') ? m!.driverId : null,
          vehicleId: usable('manifest') ? m!.vehicleId : null,
          excludedDriverIds: usable('manifest') ? m!.excludedDriverIds : null,
          excludedVehicleIds: usable('manifest') ? m!.excludedVehicleIds : null,
        },
        selectedUnits: [
          {
            parentOrderId: selection.parentOrderId,
            shipmentUnitId: selection.shipmentUnitId,
            legacyWholeOrder: false,
          },
        ],
        taskKind: scope === 'PASS' ? 'OUTBOUND' : 'UNKNOWN',
        candidate: {
          candidateRef: selection.candidateRef,
          kind: 'NEW_MANIFEST',
          driverId: usable('driver') ? d!.id : null,
          vehicleId: usable('vehicle') ? v!.id : null,
        },
      },
      projection: {
        schemaVersion: 1,
        caseRef: selection.caseRef,
        orderRef: selection.orderRef,
        candidateRef: selection.candidateRef,
        observedAt,
        eligibility,
        checks: [
          ...sourceChecks.map((x) => check(x, selection.caseEvidenceRef)),
          ...orderChecks.map((x) => check(x, selection.orderEvidenceRef)),
          ...fleetChecks.map((x) => check(x, selection.fleetEvidenceRef)),
          check(['SLICE_SCOPE', scope], selection.caseEvidenceRef),
        ],
        receipts: rows.map(([source, row]) => ({
          source,
          availability: row.availability,
          observedAt: row.observedAt,
          sourceUpdatedAt: row.sourceUpdatedAt,
          complete: row.complete,
          fresh: fresh(row),
        })),
        executionAuthority: false,
        persistent: false,
        requiresHumanApproval: true,
        liveInferenceGate: 'BLOCKED_LIVE_INFERENCE',
      },
    });
  };
}
