import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import {
  NoSingleVehicleCapacityEventSchema,
  RedispatchExhaustedEventSchema,
  parseAgentEvent,
  type AgentEventInput,
  type NoSingleVehicleCapacityEvent,
  type RedispatchExhaustedEvent,
} from '../contracts/agent-events';
import { UuidSchema } from '../contracts/agent.schemas';

/** Inject only an authenticated read-only connection to the producer's existing
 * outbox. No business DataSource creation or startup registration occurs here. */
export class AgentProducerEventReader {
  constructor(
    private readonly read: (
      sql: string,
      parameters: readonly string[],
    ) => Promise<unknown>,
  ) {}
  async retainedByManifest(
    manifestIdInput: string,
  ): Promise<RedispatchExhaustedEvent> {
    const manifestId = UuidSchema.parse(manifestIdInput).toLowerCase();
    const rows = z
      .array(z.strictObject({ payload: RedispatchExhaustedEventSchema }))
      .length(1)
      .parse(
        await this.read(
          `SELECT payload FROM public.stop_status_event_outbox
       WHERE aggregate_type='Manifest' AND aggregate_id=$1 AND event_type='dispatch.redispatch_exhausted.v1' LIMIT 2`,
          [manifestId],
        ),
      );
    const event = rows[0].payload;
    if (event.manifestId.toLowerCase() !== manifestId)
      throw new Error('AGENT_PRODUCER_SCOPE');
    return event;
  }
  /** Looked up by event id: one order may retain several split events, each after its cooldown. */
  async retainedSplitEvent(
    eventIdInput: string,
    orderIdInput: string,
  ): Promise<NoSingleVehicleCapacityEvent> {
    const eventId = UuidSchema.parse(eventIdInput).toLowerCase();
    const orderId = UuidSchema.parse(orderIdInput).toLowerCase();
    const rows = z
      .array(
        z.strictObject({ payload: NoSingleVehicleCapacityEventSchema }),
      )
      .length(1)
      .parse(
        await this.read(
          `SELECT payload FROM public.stop_status_event_outbox
       WHERE id=$1 AND aggregate_type='Order' AND aggregate_id=$2 AND event_type='dispatch.no_single_vehicle_capacity.v1' LIMIT 2`,
          [eventId, orderId],
        ),
      );
    const event = rows[0].payload;
    if (
      event.eventId.toLowerCase() !== eventId ||
      event.orderId.toLowerCase() !== orderId
    )
      throw new Error('AGENT_PRODUCER_SCOPE');
    return event;
  }
  async attestEvent(input: AgentEventInput): Promise<void> {
    const event = parseAgentEvent(input);
    const retained =
      event.eventType === 'dispatch.no_single_vehicle_capacity.v1'
        ? await this.retainedSplitEvent(event.eventId, event.orderId)
        : await this.retainedByManifest(event.manifestId);
    if (!isDeepStrictEqual(event, retained))
      throw new Error('AGENT_PRODUCER_EVENT_MISMATCH');
  }
}
