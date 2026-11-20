import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { StopStatusEventPublisher } from './stop-status-event-publisher.service';
import { RabbitPublisher } from '../messaging/rabbit-publisher.service';

/** Separate assignment queue; reuse the existing lease/confirm/retry implementation. */
@Injectable()
export class AssignmentEventPublisher extends StopStatusEventPublisher {
  protected readonly outboxTable = 'assignment_event_outbox';
  protected readonly routingKeyProjection = 'event.routing_key';
  protected readonly supportedRoutingKeys: readonly string[] = [
    'driver.assigned',
    'manifest.created',
  ];
  constructor(dataSource: DataSource, rabbitPublisher: RabbitPublisher) {
    super(dataSource, rabbitPublisher);
  }
}
