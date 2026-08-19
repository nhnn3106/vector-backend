import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Manifest } from '../entities/manifest.entity';
import { ManifestStop } from '../entities/manifest-stop.entity';
import { DispatcherOrder } from '../entities/dispatcher-order.entity';
import { AutoDispatchPlanRequest, OrderInputDto, VehicleInputDto } from './dto/dispatch.dto';
import { connect, ChannelModel, Channel } from 'amqplib';
import { v4 as uuidv4 } from 'uuid';

@Injectable()
export class DispatchService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DispatchService.name);
  private connection: ChannelModel | null = null;
  private channel: Channel | null = null;

  private readonly orderServiceUrl = process.env.ORDER_SERVICE_URL || 'http://localhost:8083';
  private readonly fleetServiceUrl = process.env.FLEET_SERVICE_URL || 'http://localhost:8082';
  private readonly aiRoutingUrl = process.env.AI_ROUTING_SERVICE_URL || 'http://localhost:8087';

  constructor(
    @InjectRepository(Manifest)
    private readonly manifestRepo: Repository<Manifest>,
    @InjectRepository(ManifestStop)
    private readonly stopRepo: Repository<ManifestStop>,
    @InjectRepository(DispatcherOrder)
    private readonly orderRepo: Repository<DispatcherOrder>,
  ) {}

  async onModuleInit() {
    try {
      const host = process.env.RABBITMQ_HOST || 'localhost';
      const port = process.env.RABBITMQ_PORT || '5672';
      const user = process.env.RABBITMQ_USERNAME || 'admin';
      const pass = process.env.RABBITMQ_PASSWORD || 'rabbit123';
      const rmqUrl = `amqp://${user}:${pass}@${host}:${port}`;

      this.connection = await connect(rmqUrl);
      this.channel = await this.connection.createChannel();
      this.logger.log('[DispatchService] RabbitMQ publisher channel connected successfully.');
    } catch (err: any) {
      this.logger.warn(`[DispatchService] Could not connect to RabbitMQ broker: ${err.message}`);
    }
  }

  async onModuleDestroy() {
    try {
      if (this.channel) await this.channel.close();
      if (this.connection) await (this.connection as any).close();
    } catch (e) {
      // ignore on shutdown
    }
  }

  /**
   * Main Auto-Dispatch Optimization Endpoint Logic
   */
  async planAutoDispatch(request: AutoDispatchPlanRequest) {
    this.logger.log('Starting Auto-Dispatch Optimization process...');

    // 1. Gather Candidate Orders
    const orders = await this.gatherCandidateOrders(request);
    if (!orders || orders.length === 0) {
      return {
        success: true,
        message: 'No pending CREATED orders found to dispatch.',
        totalManifests: 0,
        manifests: [],
      };
    }

    const centerLng = orders[0]?.pickup?.lng || 106.6881;
    const centerLat = orders[0]?.pickup?.lat || 10.8225;

    let currentRadius = 3;
    const maxRadius = 50;
    const step = 2;
    let vrpResult = null;
    let vehicles: VehicleInputDto[] = [];

    // 2 & 3. Auto-expanding radius loop
    while (currentRadius <= maxRadius) {
      this.logger.log(`Searching for vehicles within ${currentRadius}km radius...`);
      vehicles = await this.gatherAvailableVehicles(request, centerLng, centerLat, currentRadius);

      if (vehicles && vehicles.length > 0) {
        try {
          vrpResult = await this.callAiRoutingVrp(orders, vehicles);
          if (vrpResult && vrpResult.manifests && vrpResult.manifests.length > 0) {
            this.logger.log(`AI Routing successfully assigned orders within ${currentRadius}km.`);
            break; // Found valid assignment
          } else {
            this.logger.log(`Vehicles found in ${currentRadius}km, but AI Routing could not assign (capacity/route issues). Expanding radius...`);
          }
        } catch (err: any) {
          this.logger.warn(`AI Routing failed at radius ${currentRadius}km: ${err.message}`);
        }
      } else {
        this.logger.log(`No vehicles found in ${currentRadius}km. Expanding radius...`);
      }

      currentRadius += step;
    }

    if (!vrpResult || !vrpResult.manifests || vrpResult.manifests.length === 0) {
      return {
        success: false,
        message: 'No vehicles could be assigned after expanding search radius to maximum limit.',
        totalManifests: 0,
        manifests: [],
      };
    }

    // 4. Persist Manifests and Stops into Database
    const savedManifests: Manifest[] = [];

    for (const plan of vrpResult.manifests) {
      const manifestCode = `MNF-${Date.now().toString().slice(-6)}-${Math.random().toString(36).substring(2, 6).toUpperCase()}`;

      const manifest = this.manifestRepo.create({
        manifestCode: manifestCode,
        driverId: plan.driverId,
        vehicleId: plan.vehicleId,
        zoneId: request.zoneId || 'HCM-ALL',
        status: 'ASSIGNED',
        totalOrders: plan.orderIds.length,
        totalWeight: plan.totalWeightKg,
        totalVolume: plan.totalVolumeCbm,
        totalDistanceKm: plan.totalDistanceKm,
        estimatedDurationMinutes: plan.estimatedMinutes,
        weightUtilizationPercent: plan.weightUtilizationPercent,
        volumeUtilizationPercent: plan.volumeUtilizationPercent,
      });

      const saved = await this.manifestRepo.save(manifest);

      // Create Stops
      const stopsToSave: ManifestStop[] = plan.stops.map((s: any) =>
        this.stopRepo.create({
          manifestId: saved.id,
          orderId: s.orderId,
          orderCode: s.orderCode,
          sequenceOrder: s.sequence,
          stopType: s.type,
          address: s.address,
          lat: s.lat,
          lng: s.lng,
          status: 'PENDING',
        }),
      );

      await this.stopRepo.save(stopsToSave);
      saved.stops = stopsToSave;
      savedManifests.push(saved);

      // 5. Publish RabbitMQ Events for Orders and Fleet
      await this.publishDispatchEvents(saved, plan);
    }

    return {
      success: true,
      message: `Successfully planned and dispatched ${savedManifests.length} manifest(s).`,
      totalOrdersDispatched: orders.length - (vrpResult.unassignedOrders?.length || 0),
      unassignedOrderIds: vrpResult.unassignedOrders || [],
      manifests: savedManifests,
    };
  }

  /**
   * Fetch orders from order-service or fallback
   */
  private async gatherCandidateOrders(request: AutoDispatchPlanRequest): Promise<OrderInputDto[]> {
    if (request.orders && request.orders.length > 0) {
      return request.orders;
    }

    try {
      const res = await fetch(`${this.orderServiceUrl}/api/v1/orders?status=CREATED`);
      if (res.ok) {
        const data = await res.json();
        const rawOrders = Array.isArray(data) ? data : data.value || data.content || data.data || [];

        return rawOrders.map((o: any) => ({
          orderId: o.id,
          orderCode: o.orderCode,
          weightKg: o.totalWeight || (o.items ? o.items.reduce((sum: number, i: any) => sum + (i.weightKg || 1), 0) : 1),
          volumeCbm: 0.05,
          pickup: {
            lat: o.contact?.senderLat || 10.8225,
            lng: o.contact?.senderLng || 106.6881,
            address: o.contact?.senderAddress || 'Pickup Address',
          },
          delivery: {
            lat: o.contact?.receiverLat || 10.7769,
            lng: o.contact?.receiverLng || 106.6953,
            address: o.contact?.receiverAddress || 'Delivery Address',
          },
        }));
      }
    } catch (e: any) {
      this.logger.warn(`Could not fetch live orders from ${this.orderServiceUrl}: ${e.message}`);
    }

    // Default mock orders if order-service has no orders or is offline
    return [
      {
        orderId: uuidv4(),
        orderCode: 'ORD-DEMO-001',
        weightKg: 15.0,
        volumeCbm: 0.1,
        pickup: { lat: 10.8225, lng: 106.6881, address: '12 Nguyen Van Bao, Go Vap' },
        delivery: { lat: 10.7769, lng: 106.6953, address: '135 Nam Ky Khoi Nghia, Q1' },
      },
      {
        orderId: uuidv4(),
        orderCode: 'ORD-DEMO-002',
        weightKg: 20.0,
        volumeCbm: 0.15,
        pickup: { lat: 10.824, lng: 106.689, address: '18 Nguyen Van Bao, Go Vap' },
        delivery: { lat: 10.801, lng: 106.711, address: '45 D2, Binh Thanh' },
      },
    ];
  }

  /**
   * Fetch vehicles from fleet-service or fallback
   */
  private async gatherAvailableVehicles(
    request: AutoDispatchPlanRequest,
    centerLng: number = 106.68,
    centerLat: number = 10.8,
    radius: number = 1000
  ): Promise<VehicleInputDto[]> {
    if (request.vehicles && request.vehicles.length > 0) {
      return request.vehicles;
    }

    try {
      const res = await fetch(`${this.fleetServiceUrl}/api/v1/vehicles`);
      if (res.ok) {
        const rawVehicles = await res.json();
        const list = Array.isArray(rawVehicles) ? rawVehicles : rawVehicles.value || rawVehicles.data || [];

        if (list.length > 0) {
          // Fetch real-time locations from location-service
          let locationMap = new Map();
          try {
            const locationUrl = process.env.LOCATION_SERVICE_URL || 'http://location-service:8085';
            // Use provided center point and radius
            const locationRes = await fetch(`${locationUrl}/api/v1/locations/nearest?longitude=${centerLng}&latitude=${centerLat}&radius=${radius}&limit=100`);
            if (locationRes.ok) {
              const locData = await locationRes.json();
              if (locData && locData.data) {
                locData.data.forEach((d: any) => {
                  locationMap.set(d.driverId, d);
                });
              }
            }
          } catch (locErr: any) {
            this.logger.warn(`Could not fetch live locations from location-service: ${locErr.message}`);
          }

          const mappedVehicles = list.map((v: any) => {
            const driverId = v.currentDriverId;
            // Only include vehicles that have a driver and are within the radius
            if (!driverId || !locationMap.has(driverId)) return null;

            const realLoc = locationMap.get(driverId);
            
            const maxW = v.maxWeight || 500.0;
            const maxV = (v.boxLength && v.boxWidth && v.boxHeight) 
                ? (v.boxLength * v.boxWidth * v.boxHeight) 
                : 4.0;

            return {
              vehicleId: v.id,
              driverId: driverId,
              plateNumber: v.plateNumber || '51K-DEFAULT',
              maxWeightKg: maxW,
              maxVolumeCbm: maxV,
              currentLocation: { lat: realLoc.latitude, lng: realLoc.longitude, address: 'Real-time Location' },
            };
          }).filter((v: any) => v !== null);

          return mappedVehicles;
        }
      }
    } catch (e: any) {
      this.logger.warn(`Could not fetch live vehicles from ${this.fleetServiceUrl}: ${e.message}`);
    }

    // Return empty array instead of mock data, so the expanding radius loop works correctly
    return [];
  }

  /**
   * Call AI Routing Service VRP Endpoint
   */
  private async callAiRoutingVrp(orders: OrderInputDto[], vehicles: VehicleInputDto[]): Promise<any> {
    const payload = { orders, vehicles };
    this.logger.log(`Calling AI Routing VRP at ${this.aiRoutingUrl}/api/v1/routing/optimize-vrp`);

    const res = await fetch(`${this.aiRoutingUrl}/api/v1/routing/optimize-vrp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`AI Routing Service returned HTTP ${res.status}: ${errText}`);
    }

    return res.json();
  }

  /**
   * Publish RabbitMQ Events for Orders and Fleet
   */
  private async publishDispatchEvents(manifest: Manifest, plan: any) {
    if (!this.channel) return;

    try {
      // 1. Publish Order Assigned & Driver Assigned Events for each order
      for (const orderId of plan.orderIds) {
        const orderCode = plan.stops?.find((s: any) => s.orderId === orderId)?.orderCode || 'ORD';
        const orderEvent = {
          orderId: orderId,
          orderCode: orderCode,
          driverId: manifest.driverId,
          manifestId: manifest.id,
          manifestCode: manifest.manifestCode,
          assignedAt: new Date().toISOString(),
        };

        this.channel.publish(
          'vector.events',
          'driver.assigned',
          Buffer.from(JSON.stringify(orderEvent)),
        );

        this.channel.publish(
          'vector.events',
          'order.assigned',
          Buffer.from(JSON.stringify(orderEvent)),
        );
      }

      // 2. Publish Manifest Created Event
      const manifestEvent = {
        manifestId: manifest.id,
        manifestCode: manifest.manifestCode,
        driverId: manifest.driverId,
        vehicleId: manifest.vehicleId,
        totalOrders: manifest.totalOrders,
        totalDistanceKm: manifest.totalDistanceKm,
        estimatedDurationMinutes: manifest.estimatedDurationMinutes,
        stops: manifest.stops,
        createdAt: manifest.createdAt,
      };

      this.channel.publish(
        'vector.events',
        'manifest.created',
        Buffer.from(JSON.stringify(manifestEvent)),
      );

      this.logger.log(`[DispatchService] Published events for Manifest ${manifest.manifestCode}`);
    } catch (e: any) {
      this.logger.error(`Failed to publish RMQ events for manifest ${manifest.manifestCode}: ${e.message}`);
    }
  }

  async getAllManifests(): Promise<Manifest[]> {
    return this.manifestRepo.find({
      relations: { stops: true },
      order: { createdAt: 'DESC' },
    });
  }

  async getManifestById(id: string): Promise<Manifest | null> {
    return this.manifestRepo.findOne({
      where: { id },
      relations: { stops: true },
    });
  }
}
