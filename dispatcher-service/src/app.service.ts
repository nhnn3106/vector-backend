import { Injectable, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { DispatcherOrder } from './entities/dispatcher-order.entity';
import { Manifest } from './entities/manifest.entity';
import { Merchant } from './entities/merchant.entity';
import { connect, ChannelModel, Channel } from 'amqplib';
import { v4 as uuidv4 } from 'uuid';

@Injectable()
export class AppService implements OnModuleInit, OnModuleDestroy {
  private connection: ChannelModel;
  private channel: Channel;

  constructor(
    @InjectRepository(DispatcherOrder)
    private orderRepo: Repository<DispatcherOrder>,
    @InjectRepository(Manifest)
    private manifestRepo: Repository<Manifest>,
    @InjectRepository(Merchant)
    private merchantRepo: Repository<Merchant>,
  ) {}

  async onModuleInit() {
    try {
      const host = process.env.RABBITMQ_HOST || 'rabbitmq';
      const port = process.env.RABBITMQ_PORT || '5672';
      const user = process.env.RABBITMQ_USERNAME || 'admin';
      const pass = process.env.RABBITMQ_PASSWORD || 'rabbit123';
      const rmqUrl = process.env.RABBITMQ_URL || `amqp://${user}:${pass}@${host}:${port}`;
      this.connection = await connect(rmqUrl);
      this.channel = await this.connection.createChannel();
      console.log('[Dispatcher] Connected to RabbitMQ for publishing');
    } catch (e: any) {
      console.warn('[Dispatcher] Could not connect to RabbitMQ:', e.message);
    }
  }

  async onModuleDestroy() {
    if (this.channel) await this.channel.close();
    if (this.connection) await (this.connection as any).close();
  }

  async processNewOrder(data: any) {
    try {
      // 1. Save to DispatcherOrders
      const dispatcherOrder = this.orderRepo.create({
        orderId: data.orderId,
        merchantId: '00000000-0000-0000-0000-000000000000', // Mock merchant for now
      });
      await this.orderRepo.save(dispatcherOrder);
      console.log(`[Dispatcher] Saved order ${data.orderId} to local DB.`);

      // 2. Simulate 8-second delay to find driver
      console.log(`[Dispatcher] Finding driver for order ${data.orderId}...`);
      
      setTimeout(async () => {
        // Hardcode a valid driver ID from fleet-service mock data
        // These correspond to "Tài xế mẫu 05" to "Tài xế mẫu 09"
        const mockDriverIds = [
          '40000000-0000-0000-0000-000000000006',
          '40000000-0000-0000-0000-000000000007',
          '40000000-0000-0000-0000-000000000008',
          '40000000-0000-0000-0000-000000000009',
          '40000000-0000-0000-0000-000000000010'
        ];
        const driverId = mockDriverIds[Math.floor(Math.random() * mockDriverIds.length)];
        // 3. Create Manifest
        const manifest = this.manifestRepo.create({
          manifestCode: `MNF-${Date.now()}`,
          driverId: driverId,
          status: 'ASSIGNED',
          totalOrders: 1,
          totalWeight: data.totalWeight || 0,
        });
        await this.manifestRepo.save(manifest);
        console.log(`[Dispatcher] Manifest created: ${manifest.manifestCode} assigned to driver ${driverId}`);

        // 4. Publish DriverAssignedEvent to RMQ exchange 'vector.events'
        const eventPayload = {
          orderId: data.orderId,
          orderCode: data.orderCode,
          driverId: driverId,
          manifestCode: manifest.manifestCode,
          assignedAt: new Date().toISOString()
        };

        this.channel.publish(
          'vector.events',
          'driver.assigned',
          Buffer.from(JSON.stringify(eventPayload))
        );
        console.log(`[Dispatcher] Published driver.assigned event for order ${data.orderId}`);

      }, 8000);

    } catch (error) {
      console.error(`[Dispatcher] Error processing order:`, error);
    }
  }

  async handleEnterpriseCreated(data: any) {
    try {
      const merchant = this.merchantRepo.create({
        id: data.enterpriseId,
        merchantName: data.companyLegalName,
        phoneNumber: data.phoneNumber,
        status: 'INACTIVE', // Step 1: Create as INACTIVE
        address: data.streetAddress,
        lat: data.latitude,
        lng: data.longitude,
      });
      await this.merchantRepo.save(merchant);
      console.log(`[Dispatcher] Created INACTIVE Merchant from enterprise ${data.enterpriseId}`);
    } catch (error) {
      console.error(`[Dispatcher] Error creating merchant:`, error);
    }
  }

  async handleEnterpriseVerified(data: any) {
    try {
      if (data.verifyStatus !== 'APPROVED') {
        console.log(`[Dispatcher] Enterprise ${data.enterpriseId} verifyStatus is ${data.verifyStatus}, ignoring.`);
        return;
      }
      
      const merchant = await this.merchantRepo.findOne({ where: { id: data.enterpriseId } });
      if (merchant) {
        merchant.status = 'ACTIVE'; // Step 2: Update to ACTIVE
        await this.merchantRepo.save(merchant);
        console.log(`[Dispatcher] Activated Merchant ${data.enterpriseId} after verification.`);
      } else {
        console.warn(`[Dispatcher] Merchant ${data.enterpriseId} not found to activate.`);
      }
    } catch (error) {
      console.error(`[Dispatcher] Error verifying merchant:`, error);
    }
  }
}
