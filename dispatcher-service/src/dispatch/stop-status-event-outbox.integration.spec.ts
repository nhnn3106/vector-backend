import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { connect } from 'amqplib';
import { Manifest } from '../entities/manifest.entity';
import { ManifestStop } from '../entities/manifest-stop.entity';
import { StopStatusEventOutbox1760000000000 } from '../migrations/1760000000000-StopStatusEventOutbox';
import { StopStatusEventOutboxService } from './stop-status-event-outbox.service';
import { StopStatusEventPublisher } from './stop-status-event-publisher.service';
import { RabbitPublisher } from '../messaging/rabbit-publisher.service';

// Set only to a disposable, dedicated PostgreSQL database. This suite writes
// fixtures and a temporary trigger to verify actual transaction rollback.
const databaseUrl = process.env.OUTBOX_TEST_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;

integration('stop status PostgreSQL outbox integration', () => {
  let database: DataSource;
  let service: StopStatusEventOutboxService;
  const manifestIds: string[] = [];

  beforeAll(async () => {
    database = new DataSource({
      type: 'postgres',
      url: databaseUrl,
      entities: [Manifest, ManifestStop],
      migrations: [StopStatusEventOutbox1760000000000],
      migrationsRun: true,
      synchronize: true,
    });
    await database.initialize();
    service = new StopStatusEventOutboxService(database);
  });

  afterEach(async () => {
    if (!database?.isInitialized) return;
    await database.query('DELETE FROM stop_status_event_outbox');
  });

  afterAll(async () => {
    if (!database?.isInitialized) return;
    await database.query(
      'DROP TRIGGER IF EXISTS test_reject_status_outbox ON stop_status_event_outbox',
    );
    await database.query('DROP FUNCTION IF EXISTS test_reject_status_outbox()');
    for (const id of manifestIds) {
      await database.query(
        'DELETE FROM stop_status_event_outbox WHERE aggregate_id IN (SELECT id FROM manifest_stops WHERE manifest_id = $1)',
        [id],
      );
      await database.query(
        'DELETE FROM manifest_stops WHERE manifest_id = $1',
        [id],
      );
      await database.query('DELETE FROM manifests WHERE id = $1', [id]);
    }
    await database.destroy();
  });

  async function fixture(): Promise<ManifestStop> {
    const manifest = await database.getRepository(Manifest).save({
      manifestCode: `TEST-${randomUUID()}`,
      driverId: randomUUID(),
      status: 'IN_PROGRESS',
    });
    manifestIds.push(manifest.id);
    return database.getRepository(ManifestStop).save({
      manifestId: manifest.id,
      orderId: randomUUID(),
      sequenceOrder: 1,
      stopType: 'DELIVERY',
      status: 'PENDING',
    });
  }

  it('rolls back stop update when event insertion fails', async () => {
    const stop = await fixture();
    await database.query(`CREATE FUNCTION test_reject_status_outbox() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'injected outbox failure'; END; $$ LANGUAGE plpgsql`);
    await database.query(`CREATE TRIGGER test_reject_status_outbox BEFORE INSERT ON stop_status_event_outbox
      FOR EACH ROW EXECUTE FUNCTION test_reject_status_outbox()`);
    try {
      await expect(
        service.transition({ stopId: stop.id, status: 'IN_PROGRESS' }),
      ).rejects.toThrow('injected outbox failure');
      expect(
        (
          await database
            .getRepository(ManifestStop)
            .findOneByOrFail({ id: stop.id })
        ).status,
      ).toBe('PENDING');
      const rows = await database.query(
        'SELECT id FROM stop_status_event_outbox WHERE aggregate_id = $1',
        [stop.id],
      );
      expect(rows).toHaveLength(0);
    } finally {
      await database.query(
        'DROP TRIGGER test_reject_status_outbox ON stop_status_event_outbox',
      );
      await database.query('DROP FUNCTION test_reject_status_outbox()');
    }
  });

  it('commits one event for concurrent duplicate status requests', async () => {
    const stop = await fixture();
    const operationKey = randomUUID();
    const [first, second] = await Promise.all([
      service.transition({
        stopId: stop.id,
        status: 'IN_PROGRESS',
        operationKey,
      }),
      service.transition({
        stopId: stop.id,
        status: 'IN_PROGRESS',
        operationKey,
      }),
    ]);
    expect([first.changed, second.changed].sort()).toEqual([false, true]);
    const rows = await database.query(
      'SELECT * FROM stop_status_event_outbox WHERE aggregate_id = $1',
      [stop.id],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].payload.eventId).toBe(rows[0].id);
    await expect(
      service.transition({ stopId: stop.id, status: 'FAILED', operationKey }),
    ).rejects.toThrow('different operation');
  });

  it('does not reuse a previous transition note in a later event', async () => {
    const stop = await fixture();

    await service.transition({
      stopId: stop.id,
      status: 'IN_PROGRESS',
      notes: 'Transition A',
    });
    await service.transition({ stopId: stop.id, status: 'ARRIVED' });

    const rows = await database.query(
      `SELECT payload
       FROM stop_status_event_outbox
       WHERE aggregate_id = $1
       ORDER BY created_at`,
      [stop.id],
    );

    expect(rows).toHaveLength(2);
    expect(rows[0].payload).toMatchObject({
      eventType: 'task.status.changed',
      previousStatus: 'PENDING',
      newStatus: 'IN_PROGRESS',
      notes: 'Transition A',
    });
    expect(rows[1].payload).toMatchObject({
      eventType: 'task.status.changed',
      previousStatus: 'IN_PROGRESS',
      newStatus: 'ARRIVED',
      notes: null,
    });

    const persistedStop = await database
      .getRepository(ManifestStop)
      .findOneByOrFail({ id: stop.id });
    expect(persistedStop.completionNotes).toBe('Transition A');
  });

  it('retains committed event while RabbitMQ is unavailable and across publisher restart', async () => {
    const stop = await fixture();
    await service.transition({ stopId: stop.id, status: 'IN_PROGRESS' });
    const oldPort = process.env.RABBITMQ_PORT;
    process.env.RABBITMQ_PORT = '1';
    try {
      await new StopStatusEventPublisher(database, new RabbitPublisher()).drain();
      let rows = await database.query(
        'SELECT status, attempt_count FROM stop_status_event_outbox WHERE aggregate_id = $1',
        [stop.id],
      );
      expect(rows[0]).toMatchObject({ status: 'RETRY_WAIT', attempt_count: 1 });
      // A new worker instance sees the same durable row after its retry time.
      await database.query(
        'UPDATE stop_status_event_outbox SET next_attempt_at = now() WHERE aggregate_id = $1',
        [stop.id],
      );
      await new StopStatusEventPublisher(database, new RabbitPublisher()).drain();
      rows = await database.query(
        'SELECT status, attempt_count FROM stop_status_event_outbox WHERE aggregate_id = $1',
        [stop.id],
      );
      expect(rows[0]).toMatchObject({ status: 'RETRY_WAIT', attempt_count: 2 });
    } finally {
      if (oldPort === undefined) delete process.env.RABBITMQ_PORT;
      else process.env.RABBITMQ_PORT = oldPort;
    }
  });

  const brokerIntegration = process.env.OUTBOX_TEST_RABBITMQ_URL ? it : it.skip;
  brokerIntegration(
    'publishes a retained event after broker recovery with publisher confirm',
    async () => {
      const brokerUrl = new URL(process.env.OUTBOX_TEST_RABBITMQ_URL!);
      const queueName = `outbox.qa.${randomUUID()}`;
      const connection = await connect(brokerUrl.toString());
      const channel = await connection.createChannel();
      await channel.assertExchange('vector.events', 'topic', { durable: true });
      await channel.assertQueue(queueName, {
        durable: false,
        autoDelete: true,
      });
      await channel.bindQueue(
        queueName,
        'vector.events',
        'task.status.changed',
      );
      const previous = [
        'RABBITMQ_HOST',
        'RABBITMQ_PORT',
        'RABBITMQ_USERNAME',
        'RABBITMQ_PASSWORD',
      ].map((name) => process.env[name]);
      process.env.RABBITMQ_HOST = brokerUrl.hostname;
      process.env.RABBITMQ_PORT = brokerUrl.port || '5672';
      process.env.RABBITMQ_USERNAME = decodeURIComponent(brokerUrl.username);
      process.env.RABBITMQ_PASSWORD = decodeURIComponent(brokerUrl.password);
      try {
        const stop = await fixture();
        await service.transition({ stopId: stop.id, status: 'IN_PROGRESS' });
        const rabbit = new RabbitPublisher();
        try {
          await new StopStatusEventPublisher(database, rabbit).drain();
        } finally {
          await rabbit.onModuleDestroy();
        }
        const rows = await database.query(
          'SELECT id, status FROM stop_status_event_outbox WHERE aggregate_id = $1',
          [stop.id],
        );
        expect(rows[0].status).toBe('PUBLISHED');
        const received: string[] = [];
        for (let i = 0; i < 10; i++) {
          const message = await channel.get(queueName, { noAck: true });
          if (!message) break;
          received.push(message.properties.messageId);
        }
        expect(received).toContain(rows[0].id);
      } finally {
        [
          'RABBITMQ_HOST',
          'RABBITMQ_PORT',
          'RABBITMQ_USERNAME',
          'RABBITMQ_PASSWORD',
        ].forEach((name, index) => {
          if (previous[index] === undefined) delete process.env[name];
          else process.env[name] = previous[index];
        });
        await channel.deleteQueue(queueName);
        await channel.close();
        await connection.close();
      }
    },
  );

  it('prevents concurrent workers from claiming the same record using FOR UPDATE SKIP LOCKED and lease', async () => {
    const stop = await fixture();
    await service.transition({ stopId: stop.id, status: 'IN_PROGRESS' });
    const publisherA = new StopStatusEventPublisher(database, new RabbitPublisher());
    const publisherB = new StopStatusEventPublisher(database, new RabbitPublisher());
    const [claimedA, claimedB] = await Promise.all([
      (publisherA as any).claimOne(),
      (publisherB as any).claimOne(),
    ]);
    const claimedResults = [claimedA, claimedB].filter(Boolean);
    expect(claimedResults).toHaveLength(1);
    expect(claimedResults[0].id).toBeDefined();

    // While lease is active, a third claim attempt also finds nothing
    const publisherC = new StopStatusEventPublisher(database, new RabbitPublisher());
    const claimedC = await (publisherC as any).claimOne();
    expect(claimedC).toBeNull();

    // Once lease expires, record can be claimed again
    await database.query(
      "UPDATE stop_status_event_outbox SET lease_until = now() - interval '1 second' WHERE id = $1",
      [claimedResults[0].id],
    );
    const claimedAfterLease = await (publisherC as any).claimOne();
    expect(claimedAfterLease).not.toBeNull();
    expect(claimedAfterLease.id).toBe(claimedResults[0].id);
    expect(claimedAfterLease.attempt_count).toBe(2);
  });
});
