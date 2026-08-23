import { Injectable, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { DispatcherOrder } from './entities/dispatcher-order.entity';
import { Manifest } from './entities/manifest.entity';
import { Merchant } from './entities/merchant.entity';
import { connect, ChannelModel, Channel } from 'amqplib';
import { DispatchService } from './dispatch/dispatch.service';

@Injectable()
export class AppService implements OnModuleInit, OnModuleDestroy {
  private connection: ChannelModel | null = null;
  private channel: Channel | null = null;

  constructor(
    @InjectRepository(DispatcherOrder)
    private orderRepo: Repository<DispatcherOrder>,
    @InjectRepository(Manifest)
    private manifestRepo: Repository<Manifest>,
    @InjectRepository(Merchant)
    private merchantRepo: Repository<Merchant>,
    private readonly dispatchService: DispatchService,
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
        merchantId: data.customerId || data.merchantId || '00000000-0000-0000-0000-000000000000', // Use customerId from order-service, fallback for safety
      });
      await this.orderRepo.save(dispatcherOrder);
      console.log(`[Dispatcher] Saved order ${data.orderId} to local DB.`);

      // 2. Automatically plan and dispatch this single order using AI Routing
      console.log(`[Dispatcher] Auto-dispatching order ${data.orderId} via VRP...`);
      
      const orderInput = {
        orderId: data.orderId,
        orderCode: data.orderCode,
        weightKg: data.totalWeight || 0,
        pickup: {
          lat: data.senderLat || 10.8,
          lng: data.senderLng || 106.6,
          address: data.senderAddress || 'Unknown Pickup'
        },
        delivery: {
          lat: data.receiverLat || 10.8,
          lng: data.receiverLng || 106.6,
          address: data.receiverAddress || 'Unknown Delivery'
        }
      };

      await this.dispatchService.planAutoDispatch({
        orders: [orderInput]
      });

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

  async handleIncidentReported(data: any) {
    try {
      console.log(`[Dispatcher] Processing IncidentReported:`, data);
      
      // We broadcast it to the Admin Web so they can show an alert immediately
      const alertPayload = {
        title: '⚠️ Báo Cáo Sự Cố',
        message: `Tài xế ${data.driverId || 'N/A'} gặp sự cố: ${data.description || 'Không rõ'}`,
        incidentId: data.incidentId,
        severity: data.severity,
        type: data.type,
      };
      
      this.dispatchService['dispatchGateway'].emitIncidentAlert(alertPayload);
    } catch (error) {
      console.error(`[Dispatcher] Error handling incident reported:`, error);
    }
  }
}
