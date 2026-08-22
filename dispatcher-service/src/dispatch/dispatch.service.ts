import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Manifest } from '../entities/manifest.entity';
import { ManifestStop } from '../entities/manifest-stop.entity';
import { DispatcherOrder } from '../entities/dispatcher-order.entity';
import { AutoDispatchPlanRequest, OrderInputDto, VehicleInputDto, ManifestStopInputDto } from './dto/dispatch.dto';
import { connect, ChannelModel, Channel } from 'amqplib';
import { v4 as uuidv4 } from 'uuid';
import { DispatchGateway } from './dispatch.gateway';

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
    private readonly dispatchGateway: DispatchGateway,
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

  private haversineDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
    const R = 6371; // km
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(dLat/2) * Math.sin(dLat/2) +
              Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
              Math.sin(dLon/2) * Math.sin(dLon/2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
    return R * c;
  }

  /**
   * Main Auto-Dispatch Optimization Endpoint Logic
   */
  async planAutoDispatch(request: AutoDispatchPlanRequest, blacklistedVehicleIds: string[] = []) {
    this.logger.log('Starting Auto-Dispatch Optimization process...');

    // 1. Gather Candidate Orders
    const orders = await this.gatherCandidateOrders(request);
    request.orders = orders; // Sync it to request object for passing around
    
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
      vehicles = await this.gatherAvailableVehicles(request, centerLng, centerLat, currentRadius, blacklistedVehicleIds);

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
      let savedManifest: Manifest;
      const isUpdate = await this.manifestRepo.findOne({ where: { vehicleId: plan.vehicleId, status: 'IN_PROGRESS' } });

      if (isUpdate) {
        try {
          // Optimistic Locking: version will increment automatically
          isUpdate.totalWeight = plan.totalWeightKg;
          isUpdate.totalVolume = plan.totalVolumeCbm;
          isUpdate.totalDistanceKm = plan.totalDistanceKm;
          isUpdate.estimatedDurationMinutes = plan.estimatedMinutes;
          
          savedManifest = await this.manifestRepo.save(isUpdate);
          
          // Delete old PENDING stops to replace with AI's new optimized sequence
          await this.stopRepo.delete({ manifestId: isUpdate.id, status: 'PENDING' });
          this.logger.log(`Successfully acquired lock and updated IN_PROGRESS manifest ${isUpdate.manifestCode}`);
        } catch (e) {
          this.logger.error(`Optimistic lock failed for manifest of vehicle ${plan.vehicleId}. Overbooking prevented.`);
          continue; // Skip, will be picked up next dispatch cycle
        }
      } else {
        const manifestCode = `MNF-${Date.now().toString().slice(-6)}-${Math.random().toString(36).substring(2, 6).toUpperCase()}`;
        const manifest = this.manifestRepo.create({
          manifestCode: manifestCode,
          driverId: plan.driverId,
          vehicleId: plan.vehicleId,
          zoneId: request.zoneId || 'HCM-ALL',
          status: 'OFFERED',
          totalOrders: plan.orderIds.length,
          totalWeight: plan.totalWeightKg,
          totalVolume: plan.totalVolumeCbm,
          totalDistanceKm: plan.totalDistanceKm,
          estimatedDurationMinutes: plan.estimatedMinutes,
          weightUtilizationPercent: plan.weightUtilizationPercent,
          volumeUtilizationPercent: plan.volumeUtilizationPercent,
        });
        savedManifest = await this.manifestRepo.save(manifest);
      }

      // Create New Pending Stops
      const stopsToSave: ManifestStop[] = plan.stops.map((s: any) => {
        let w = 0;
        let v = 0;
        
        // Find dimensions from orders or vehicle's pending stops
        const mOrder = orders.find(o => o.orderId === s.orderId);
        if (mOrder) {
           w = mOrder.weightKg || 0;
           v = mOrder.volumeCbm || 0;
        } else {
           const vDto = vehicles.find(veh => veh.vehicleId === plan.vehicleId);
           const pStop = vDto?.pendingStops?.find(ps => ps.orderId === s.orderId);
           if (pStop) {
             w = pStop.weightKg || 0;
             v = pStop.volumeCbm || 0;
           }
        }

        return this.stopRepo.create({
          manifestId: savedManifest.id,
          orderId: s.orderId,
          orderCode: s.orderCode,
          sequenceOrder: s.sequence,
          stopType: s.type,
          address: s.address,
          lat: s.lat,
          lng: s.lng,
          weightKg: w,
          volumeCbm: v,
          status: 'PENDING',
        });
      });

      await this.stopRepo.save(stopsToSave);
      savedManifest.stops = stopsToSave;
      savedManifests.push(savedManifest);

      // 5. Emit Socket Event to Driver and publish RabbitMQ
      if (savedManifest.driverId) {
        this.dispatchGateway.emitManifestOffered(savedManifest.driverId, savedManifest);
      }
      
      // Delay RMQ events until accepted? Actually we can publish manifest.offered to RMQ if needed.
      // For now, let's wait until accepted to publish driver.assigned.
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

    return [
      {
        orderId: uuidv4(),
        orderCode: 'ORD-DEMO-001',
        weightKg: 15.0,
        volumeCbm: 0.1,
        lengthCm: 30, widthCm: 30, heightCm: 30,
        pickup: { lat: 10.8225, lng: 106.6881, address: '12 Nguyen Van Bao, Go Vap' },
        delivery: { lat: 10.7769, lng: 106.6953, address: '135 Nam Ky Khoi Nghia, Q1' },
      },
      {
        orderId: uuidv4(),
        orderCode: 'ORD-DEMO-002',
        weightKg: 20.0,
        volumeCbm: 0.15,
        lengthCm: 40, widthCm: 30, heightCm: 30,
        pickup: { lat: 10.824, lng: 106.689, address: '18 Nguyen Van Bao, Go Vap' },
        delivery: { lat: 10.801, lng: 106.711, address: '45 D2, Binh Thanh' },
      },
    ];
  }

  /**
   * Fetch vehicles, apply Dual Capacity, 3D Bounding Box, and Distance Constraints
   */
  private async gatherAvailableVehicles(
    request: AutoDispatchPlanRequest,
    centerLng: number = 106.68,
    centerLat: number = 10.8,
    radius: number = 1000,
    blacklistedVehicleIds: string[] = []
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
          // Fetch real-time locations
          let locationMap = new Map();
          try {
            const locationUrl = process.env.LOCATION_SERVICE_URL || 'http://location-service:8085';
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
            this.logger.warn(`Could not fetch locations: ${locErr.message}`);
          }

          // Query IN_PROGRESS manifests from local DB
          const activeManifests = await this.manifestRepo.find({
            where: [
              { status: 'IN_PROGRESS' },
              { status: 'ASSIGNED' }
            ],
            relations: { stops: true }
          });
          
          const activeManifestMap = new Map<string, Manifest>();
          activeManifests.forEach(m => {
            if (m.driverId) activeManifestMap.set(m.driverId, m);
          });

          const mappedVehicles = list.map((v: any) => {
            const driverId = v.currentDriverId;
            if (!driverId || !locationMap.has(driverId) || blacklistedVehicleIds.includes(v.id)) return null;

            const realLoc = locationMap.get(driverId);
            const maxW = v.maxWeight || 500.0;
            const maxV = (v.boxLength && v.boxWidth && v.boxHeight) 
                ? (v.boxLength * v.boxWidth * v.boxHeight) 
                : 4.0;
                
            let currentWeightKg = 0;
            let currentVolumeCbm = 0;
            let pendingStops: ManifestStopInputDto[] = [];
            
            const manifest = activeManifestMap.get(driverId);
            if (manifest && manifest.stops) {
              const sortedStops = manifest.stops.sort((a, b) => a.sequenceOrder - b.sequenceOrder);
              
              let onTruckWeight = 0;
              let onTruckVolume = 0;
              
              sortedStops.forEach(stop => {
                if (stop.status === 'COMPLETED') {
                   if (stop.stopType === 'PICKUP') {
                     onTruckWeight += stop.weightKg;
                     onTruckVolume += stop.volumeCbm;
                   } else if (stop.stopType === 'DELIVERY') {
                     onTruckWeight -= stop.weightKg;
                     onTruckVolume -= stop.volumeCbm;
                   }
                } else if (stop.status === 'PENDING') {
                   pendingStops.push({
                     sequence: stop.sequenceOrder,
                     orderId: stop.orderId,
                     orderCode: stop.orderCode || '',
                     type: stop.stopType as 'PICKUP'|'DELIVERY',
                     address: stop.address || '',
                     lat: stop.lat || 0,
                     lng: stop.lng || 0,
                     weightKg: stop.weightKg,
                     volumeCbm: stop.volumeCbm
                   });
                }
              });
              currentWeightKg = onTruckWeight;
              currentVolumeCbm = onTruckVolume;
            }

            // ----------------------------------------------------
            // Step 1 & 2 Filtering: Capacity, Dimension, Distance
            // ----------------------------------------------------
            let canFitAnyOrder = false;
            for (const order of (request.orders || [])) {
              const availWeight = maxW - currentWeightKg;
              const availVol = maxV - currentVolumeCbm;
              
              const orderW = order.weightKg || 1;
              const orderV = order.volumeCbm || 0.05;
              
              // 1. Dual Capacity Filter
              if (availWeight >= orderW && availVol >= orderV) {
                
                // 2. 3D Bounding Box Check (L, W, H)
                const oL = order.lengthCm || 10;
                const oW = order.widthCm || 10;
                const oH = order.heightCm || 10;
                
                const bL = (v.boxLength || 2.0) * 100;
                const bW = (v.boxWidth || 1.5) * 100;
                const bH = (v.boxHeight || 1.5) * 100;
                
                const orderDims = [oL, oW, oH].sort((a,b) => b - a);
                const boxDims = [bL, bW, bH].sort((a,b) => b - a);
                
                if (orderDims[0] <= boxDims[0] && orderDims[1] <= boxDims[1] && orderDims[2] <= boxDims[2]) {
                   
                   // 3. Proximity Filter (En-route only)
                   if (pendingStops.length > 0) {
                     const pickupDist = this.haversineDistance(realLoc.latitude, realLoc.longitude, order.pickup.lat, order.pickup.lng);
                     if (pickupDist <= 5.0) { // Pickup <= 5km
                        let deliveryDistOk = false;
                        for (const ps of pendingStops) {
                          if (ps.type === 'DELIVERY') {
                            const dDist = this.haversineDistance(order.delivery.lat, order.delivery.lng, ps.lat, ps.lng);
                            if (dDist <= 5.0) { // Delivery <= 5km from a pending delivery
                               deliveryDistOk = true;
                               break;
                            }
                          }
                        }
                        if (deliveryDistOk) canFitAnyOrder = true;
                     }
                   } else {
                     canFitAnyOrder = true; // Empty vehicle, already filtered by radius initially
                   }
                }
              }
              if (canFitAnyOrder) break;
            }

            if (!canFitAnyOrder && (request.orders || []).length > 0) {
               return null; // Skip vehicle entirely
            }

            return {
              vehicleId: v.id,
              driverId: driverId,
              plateNumber: v.plateNumber || '51K-DEFAULT',
              maxWeightKg: maxW,
              maxVolumeCbm: maxV,
              boxLengthM: v.boxLength || 2.0,
              boxWidthM: v.boxWidth || 1.5,
              boxHeightM: v.boxHeight || 1.5,
              currentLocation: { lat: realLoc.latitude, lng: realLoc.longitude, address: 'Real-time Location' },
              currentWeightKg: currentWeightKg,
              currentVolumeCbm: currentVolumeCbm,
              pendingStops: pendingStops
            };
          }).filter((v: any) => v !== null);

          return mappedVehicles;
        }
      }
    } catch (e: any) {
      this.logger.warn(`Could not fetch live vehicles from ${this.fleetServiceUrl}: ${e.message}`);
    }

    return [];
  }

  /**
   * Call AI Routing Service VRP Endpoint (Timeout handles resilience)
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

  async acceptManifest(id: string) {
    const manifest = await this.manifestRepo.findOne({ where: { id }, relations: { stops: true } });
    if (!manifest) throw new Error('Manifest not found');
    if (manifest.status !== 'OFFERED') throw new Error('Manifest is not in OFFERED status');

    manifest.status = 'ASSIGNED';
    await this.manifestRepo.save(manifest);

    // Mock plan payload to pass to publishDispatchEvents
    const plan = {
      orderIds: manifest.stops.filter(s => s.stopType === 'PICKUP').map(s => s.orderId),
      stops: manifest.stops,
    };
    await this.publishDispatchEvents(manifest, plan);

    return manifest;
  }

  async rejectManifest(id: string) {
    const manifest = await this.manifestRepo.findOne({ where: { id }, relations: { stops: true } });
    if (!manifest) throw new Error('Manifest not found');
    if (manifest.status !== 'OFFERED') throw new Error('Manifest is not in OFFERED status');

    manifest.status = 'REJECTED';
    await this.manifestRepo.save(manifest);

    // Cancel all stops
    if (manifest.stops) {
      manifest.stops.forEach(s => s.status = 'CANCELED');
      await this.stopRepo.save(manifest.stops);
    }

    // Trigger Re-dispatch for the canceled orders, blacklisting this vehicle
    if (manifest.vehicleId) {
      const orderIds = manifest.stops.filter(s => s.stopType === 'PICKUP').map(s => s.orderId);
      const orders = await this.gatherCandidateOrders({ orders: [], zoneId: manifest.zoneId || 'HCM-ALL' });
      const targetOrders = orders.filter(o => orderIds.includes(o.orderId));
      
      this.logger.log(`Manifest ${id} rejected. Re-dispatching ${targetOrders.length} orders. Blacklisting vehicle ${manifest.vehicleId}`);
      
      // Fire and forget re-dispatch (in production, should be sent to a queue)
      this.planAutoDispatch({ orders: targetOrders, zoneId: manifest.zoneId || 'HCM-ALL' }, [manifest.vehicleId])
        .catch(err => this.logger.error(`Re-dispatch failed: ${err.message}`));
    }

    return manifest;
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

  async updateStopStatus(stopId: string, status: string, notes?: string): Promise<ManifestStop> {
    const stop = await this.stopRepo.findOne({ where: { id: stopId } });
    if (!stop) {
      throw new Error(`Stop with id ${stopId} not found`);
    }

    stop.status = status;
    await this.stopRepo.save(stop);

    // Also update the manifest status if all stops are completed
    const manifest = await this.manifestRepo.findOne({
      where: { id: stop.manifestId },
      relations: { stops: true },
    });

    if (manifest && manifest.stops) {
      const allDone = manifest.stops.every((s) => s.status === 'COMPLETED' || s.status === 'FAILED');
      if (allDone && manifest.status !== 'COMPLETED') {
        manifest.status = 'COMPLETED';
        await this.manifestRepo.save(manifest);

        // Publish manifest.completed event
        if (this.channel) {
          try {
            this.channel.publish(
              'vector.events',
              'manifest.completed',
              Buffer.from(JSON.stringify({ manifestId: manifest.id, vehicleId: manifest.vehicleId, driverId: manifest.driverId }))
            );
          } catch (e: any) {
            this.logger.error(`Failed to publish manifest.completed event: ${e.message}`);
          }
        }
      } else if (!allDone && manifest.status === 'ASSIGNED') {
        // If manifest was just ASSIGNED, update to IN_PROGRESS upon first stop activity
        manifest.status = 'IN_PROGRESS';
        await this.manifestRepo.save(manifest);
      }
    }

    // Publish task.status.changed event for order-service to update order status
    if (this.channel && manifest) {
      try {
        const taskEvent = {
          taskId: stop.id,
          orderId: stop.orderId,
          manifestId: manifest.id,
          driverId: manifest.driverId,
          taskType: stop.stopType, // "PICKUP" or "DELIVERY"
          previousStatus: "PENDING", // Simplification
          newStatus: status, // e.g. "COMPLETED", "IN_PROGRESS", "FAILED"
          timestamp: new Date().toISOString()
        };
        this.channel.publish(
          'vector.events',
          'task.status.changed',
          Buffer.from(JSON.stringify(taskEvent))
        );
        this.logger.log(`Published task.status.changed for order ${stop.orderId} (Status: ${status})`);
      } catch (e: any) {
        this.logger.error(`Failed to publish task.status.changed event: ${e.message}`);
      }
    }

    return stop;
  }
}
