import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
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

  @Cron('0 */5 * * * *')
  async recoverUnassignedOrders() {
    this.logger.log('Running periodic recovery of unassigned orders...');
    try {
      const orders = await this.gatherCandidateOrders({ orders: [] });
      if (orders && orders.length > 0) {
        this.logger.log(`Found ${orders.length} unassigned CREATED orders. Triggering auto-dispatch.`);
        await this.planAutoDispatch({ orders });
      } else {
        this.logger.log('No unassigned orders found for recovery.');
      }
    } catch (err: any) {
      this.logger.error(`Periodic recovery failed: ${err.message}`);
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
    request = request || ({} as any);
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
          // Preprocess and automatically split oversized orders if needed
          const effectiveOrders = this.preprocessOrdersForSplitting(orders, vehicles);
          vrpResult = await this.callAiRoutingVrp(effectiveOrders, vehicles);
          if (vrpResult && vrpResult.manifests && vrpResult.manifests.length > 0) {
            this.logger.log(`AI Routing successfully assigned orders within ${currentRadius}km (Orders evaluated: ${effectiveOrders.length}).`);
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
      const pendingOrderIds = orders.map(o => o.orderId);
      this.dispatchGateway.broadcastManualInterventionRequired({
        orderIds: pendingOrderIds,
        reason: `Không tìm thấy xe khả dụng sau khi mở rộng bán kính quét đến ${maxRadius}km (Đã loại trừ các xe từ chối: ${blacklistedVehicleIds.length} xe).`,
        zoneId: request.zoneId || 'HCM-ALL',
      });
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
        
        // Find dimensions from split orders or regular orders or vehicle's pending stops
        const effectiveOrders = this.preprocessOrdersForSplitting(orders, vehicles);
        const mOrder = effectiveOrders.find(o => o.orderId === s.orderId) || orders.find(o => o.orderId === s.orderId);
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
          orderCode: mOrder?.orderCode || s.orderCode,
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
        
        // Timeout mechanism: if driver doesn't accept in 60s, mark as REJECTED
        setTimeout(async () => {
          try {
            const m = await this.manifestRepo.findOne({ where: { id: savedManifest.id } });
            if (m && m.status === 'OFFERED') {
              m.status = 'REJECTED';
              await this.manifestRepo.save(m);
              this.logger.log(`Manifest ${m.manifestCode} expired after 60s. Marked as REJECTED.`);
              this.dispatchGateway.emitManifestRejected(m.driverId, m);
            }
          } catch (err) {
            this.logger.error(`Error in manifest timeout: ${err}`);
          }
        }, 60000);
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
    if (request && request.orders && request.orders.length > 0) {
      return request.orders;
    }

    try {
      const res = await fetch(`${this.orderServiceUrl}/api/v1/orders?status=CREATED`);
      if (res.ok) {
        const data = await res.json();
        let rawOrders = [];
        if (Array.isArray(data)) {
          rawOrders = data;
        } else if (data.data && Array.isArray(data.data.content)) {
          rawOrders = data.data.content;
        } else if (data.data && Array.isArray(data.data)) {
          rawOrders = data.data;
        } else if (Array.isArray(data.content)) {
          rawOrders = data.content;
        } else if (Array.isArray(data.value)) {
          rawOrders = data.value;
        }

        const mappedOrders = rawOrders.map((o: any) => ({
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

        // Filter out orders that are already active in dispatcher
        const activeManifests = await this.manifestRepo.find({
          where: [
            { status: 'OFFERED' },
            { status: 'ASSIGNED' },
            { status: 'IN_PROGRESS' },
            { status: 'COMPLETED' }
          ],
          relations: { stops: true }
        });

        const activeOrderIds = new Set<string>();
        for (const m of activeManifests) {
          for (const stop of m.stops || []) {
            if (stop.status !== 'FAILED') {
              activeOrderIds.add(stop.orderId);
            }
          }
        }

        return mappedOrders.filter((o: any) => !activeOrderIds.has(o.orderId));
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
            const locationUrl = process.env.LOCATION_SERVICE_URL || 'http://localhost:8085';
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
            const driverId = v.currentDriverId || v.id || 'drv-default';
            if (blacklistedVehicleIds.includes(v.id)) return null;

            const realLoc = locationMap.get(driverId) || {
              latitude: v.currentLocation?.lat || centerLat,
              longitude: v.currentLocation?.lng || centerLng,
            };
            const maxW = v.maxWeight || 1500.0;
            const maxV = (v.boxLength && v.boxWidth && v.boxHeight) 
                ? (v.boxLength * v.boxWidth * v.boxHeight) 
                : 6.0;
                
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

          if (mappedVehicles.length > 0) {
            return mappedVehicles;
          }
        }
      }
    } catch (e: any) {
      this.logger.warn(`Could not fetch live vehicles from ${this.fleetServiceUrl}: ${e.message}`);
    }

    // Default fallback vehicles for resilient demo & testing
    return [
      {
        vehicleId: 'veh-001',
        driverId: 'drv-001',
        plateNumber: '51K-888.88 (Xe Tải 1.5 Tấn)',
        maxWeightKg: 1500.0,
        maxVolumeCbm: 6.0,
        boxLengthM: 3.2,
        boxWidthM: 1.7,
        boxHeightM: 1.8,
        currentLocation: { lat: centerLat, lng: centerLng, address: 'Bãi Xe Trung Tâm TP.HCM' },
        currentWeightKg: 0,
        currentVolumeCbm: 0,
        pendingStops: [],
      },
      {
        vehicleId: 'veh-002',
        driverId: 'drv-002',
        plateNumber: '51D-999.99 (Xe Tải 2.5 Tấn)',
        maxWeightKg: 2500.0,
        maxVolumeCbm: 10.0,
        boxLengthM: 4.3,
        boxWidthM: 1.9,
        boxHeightM: 2.0,
        currentLocation: { lat: centerLat + 0.01, lng: centerLng + 0.01, address: 'Bãi Xe Phía Bắc TP.HCM' },
        currentWeightKg: 0,
        currentVolumeCbm: 0,
        pendingStops: [],
      },
    ].filter((v: any) => !blacklistedVehicleIds.includes(v.vehicleId));
  }

  /**
   * Call AI Routing Service VRP Endpoint with fallback to internal heuristic solver
   */
  private async callAiRoutingVrp(orders: OrderInputDto[], vehicles: VehicleInputDto[]): Promise<any> {
    const payload = { orders, vehicles };
    this.logger.log(`Calling AI Routing VRP at ${this.aiRoutingUrl}/api/v1/routing/optimize-vrp`);

    try {
      const res = await fetch(`${this.aiRoutingUrl}/api/v1/routing/optimize-vrp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (res.ok) {
        return await res.json();
      }
      this.logger.warn(`AI Routing Service returned HTTP ${res.status}. Falling back to internal heuristic solver.`);
    } catch (err: any) {
      this.logger.warn(`Could not connect to AI Routing Service (${err.message}). Using internal heuristic solver.`);
    }

    return this.solveLocalVrpFallback(orders, vehicles);
  }

  /**
   * Local Nearest-Neighbor PDP Heuristic Fallback
   */
  private solveLocalVrpFallback(orders: OrderInputDto[], vehicles: VehicleInputDto[]): any {
    this.logger.log('[DispatchService] Running internal Nearest-Neighbor VRP-PDP solver.');
    const manifests: any[] = [];
    const availableVehicles = [...vehicles];
    const pendingOrders = [...orders];

    for (const v of availableVehicles) {
      if (pendingOrders.length === 0) break;
      const assignedForVehicle: OrderInputDto[] = [];
      let totalW = 0;
      let totalV = 0;

      const remainingOrders: OrderInputDto[] = [];
      for (const ord of pendingOrders) {
        const w = ord.weightKg || 1;
        const vol = ord.volumeCbm || 0.05;
        const maxW = v.maxWeightKg || 1500;
        const maxV = v.maxVolumeCbm || 6;

        if (totalW + w <= maxW && totalV + vol <= maxV) {
          assignedForVehicle.push(ord);
          totalW += w;
          totalV += vol;
        } else {
          remainingOrders.push(ord);
        }
      }

      pendingOrders.length = 0;
      pendingOrders.push(...remainingOrders);

      if (assignedForVehicle.length > 0) {
        const stops: any[] = [];
        let seq = 1;
        let totalDist = 0;
        let prevLat = v.currentLocation?.lat || 10.8225;
        let prevLng = v.currentLocation?.lng || 106.6881;

        // 1. Add pickups
        for (const ord of assignedForVehicle) {
          stops.push({
            sequence: seq++,
            orderId: ord.orderId,
            orderCode: ord.orderCode || 'ORD',
            type: 'PICKUP',
            address: ord.pickup.address || 'Điểm lấy hàng',
            lat: ord.pickup.lat,
            lng: ord.pickup.lng,
          });
          totalDist += this.haversineDistance(prevLat, prevLng, ord.pickup.lat, ord.pickup.lng);
          prevLat = ord.pickup.lat;
          prevLng = ord.pickup.lng;
        }

        // 2. Add deliveries
        for (const ord of assignedForVehicle) {
          stops.push({
            sequence: seq++,
            orderId: ord.orderId,
            orderCode: ord.orderCode || 'ORD',
            type: 'DELIVERY',
            address: ord.delivery.address || 'Điểm giao hàng',
            lat: ord.delivery.lat,
            lng: ord.delivery.lng,
          });
          totalDist += this.haversineDistance(prevLat, prevLng, ord.delivery.lat, ord.delivery.lng);
          prevLat = ord.delivery.lat;
          prevLng = ord.delivery.lng;
        }

        const maxW = v.maxWeightKg || 1500;
        const maxV = v.maxVolumeCbm || 6;

        manifests.push({
          vehicleId: v.vehicleId,
          driverId: v.driverId,
          plateNumber: v.plateNumber || '51K-DEFAULT',
          totalWeightKg: Math.round(totalW * 100) / 100,
          totalVolumeCbm: Math.round(totalV * 1000) / 1000,
          weightUtilizationPercent: Math.min(100, Math.round((totalW / maxW) * 100)),
          volumeUtilizationPercent: Math.min(100, Math.round((totalV / maxV) * 100)),
          totalDistanceKm: Math.round(totalDist * 10) / 10,
          estimatedMinutes: Math.round((totalDist / 30) * 60 + stops.length * 5),
          orderIds: assignedForVehicle.map(o => o.orderId),
          stops,
        });
      }
    }

    return {
      success: true,
      totalManifests: manifests.length,
      unassignedOrders: pendingOrders.map(o => o.orderId),
      manifests,
    };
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

    // 1. Emit socket notification to driver and admin
    if (manifest.driverId) {
      this.dispatchGateway.emitManifestAccepted(manifest.driverId, manifest);
    }

    // 2. Publish RMQ events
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

    // 1. Cancel all stops
    if (manifest.stops) {
      manifest.stops.forEach(s => s.status = 'CANCELED');
      await this.stopRepo.save(manifest.stops);
    }

    // 2. Emit socket notification to driver and admin
    if (manifest.driverId) {
      this.dispatchGateway.emitManifestRejected(manifest.driverId, manifest);
    }

    // 3. Publish RMQ event for rejection
    if (this.channel) {
      try {
        const rejectEvent = {
          manifestId: manifest.id,
          manifestCode: manifest.manifestCode,
          driverId: manifest.driverId,
          vehicleId: manifest.vehicleId,
          orderIds: manifest.stops ? manifest.stops.filter(s => s.stopType === 'PICKUP').map(s => s.orderId) : [],
          rejectedAt: new Date().toISOString(),
        };

        this.channel.publish(
          'vector.events',
          'manifest.rejected',
          Buffer.from(JSON.stringify(rejectEvent)),
        );
        this.logger.log(`[DispatchService] Published manifest.rejected RMQ event for ${manifest.manifestCode}`);
      } catch (e: any) {
        this.logger.warn(`Failed to publish manifest.rejected RMQ event: ${e.message}`);
      }
    }

    // 4. Trigger Re-dispatch for the canceled orders, blacklisting this vehicle
    if (manifest.vehicleId) {
      const orderIds = manifest.stops.filter(s => s.stopType === 'PICKUP').map(s => s.orderId);
      const orders = await this.gatherCandidateOrders({ orders: [], zoneId: manifest.zoneId || 'HCM-ALL' });
      const targetOrders = orders.filter(o => orderIds.includes(o.orderId));
      
      this.logger.log(`Manifest ${id} rejected. Re-dispatching ${targetOrders.length} orders. Blacklisting vehicle ${manifest.vehicleId}`);
      
      // Fire and forget re-dispatch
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


  /**
   * Order Splitting Logic (Multi-Vehicle Knapsack Splitting)
   * Splits a large order that exceeds available truck capacities into sub-orders.
   */
  private splitLargeOrder(order: OrderInputDto, maxCapWeight: number, maxCapVolume: number): OrderInputDto[] {
    if (order.allowSplit === false) {
      return [order];
    }

    const targetMaxWeight = Math.max(10, maxCapWeight * 0.9); // 90% threshold for safety margin
    const targetMaxVolume = Math.max(0.1, maxCapVolume * 0.9);

    // Case 1: Order has detailed sub-items
    if (order.items && order.items.length > 0) {
      const parts: any[][] = [[]];
      let currentPartWeight = 0;
      let currentPartVolume = 0;

      // Sort items descending by weight
      const sortedItems = [...order.items].sort((a, b) => b.weightKg - a.weightKg);

      for (const item of sortedItems) {
        const itemW = item.weightKg || 1;
        const itemV = item.volumeCbm || 0.01;

        if ((currentPartWeight + itemW > targetMaxWeight || currentPartVolume + itemV > targetMaxVolume) && parts[parts.length - 1].length > 0) {
          parts.push([]);
          currentPartWeight = 0;
          currentPartVolume = 0;
        }

        parts[parts.length - 1].push(item);
        currentPartWeight += itemW;
        currentPartVolume += itemV;
      }

      const totalParts = parts.length;
      return parts.map((partItems, idx) => {
        const partNum = idx + 1;
        const partWeight = partItems.reduce((s, i) => s + (i.weightKg || 0), 0);
        const partVolume = partItems.reduce((s, i) => s + (i.volumeCbm || 0), 0);

        return {
          ...order,
          orderId: `${order.orderId}_PART_${partNum}`,
          orderCode: `${order.orderCode || order.orderId} [Phần ${partNum}/${totalParts}]`,
          parentOrderId: order.orderId,
          partNumber: partNum,
          totalParts: totalParts,
          weightKg: Math.round(partWeight * 100) / 100,
          volumeCbm: Math.round(partVolume * 1000) / 1000,
          items: partItems,
        };
      });
    }

    // Case 2: Order does not have individual items list, only aggregate weight/volume
    const orderWeight = order.weightKg || 1;
    const orderVolume = order.volumeCbm || 0.05;

    const numPartsWeight = Math.ceil(orderWeight / targetMaxWeight);
    const numPartsVolume = Math.ceil(orderVolume / targetMaxVolume);
    const totalParts = Math.max(2, Math.max(numPartsWeight, numPartsVolume));

    const subOrders: OrderInputDto[] = [];
    const splitWeight = Math.round((orderWeight / totalParts) * 100) / 100;
    const splitVolume = Math.round((orderVolume / totalParts) * 1000) / 1000;

    for (let partNum = 1; partNum <= totalParts; partNum++) {
      subOrders.push({
        ...order,
        orderId: `${order.orderId}_PART_${partNum}`,
        orderCode: `${order.orderCode || order.orderId} [Phần ${partNum}/${totalParts}]`,
        parentOrderId: order.orderId,
        partNumber: partNum,
        totalParts: totalParts,
        weightKg: splitWeight,
        volumeCbm: splitVolume,
      });
    }

    return subOrders;
  }

  /**
   * Preprocess candidate orders: automatically splits oversized orders across available trucks
   */
  private preprocessOrdersForSplitting(orders: OrderInputDto[], vehicles: VehicleInputDto[]): OrderInputDto[] {
    if (!vehicles || vehicles.length === 0 || !orders || orders.length === 0) {
      return orders;
    }

    const maxTruckWeight = Math.max(...vehicles.map(v => v.maxWeightKg || 500));
    const maxTruckVolume = Math.max(...vehicles.map(v => v.maxVolumeCbm || 4));

    const processedOrders: OrderInputDto[] = [];

    for (const order of orders) {
      const orderW = order.weightKg || 1;
      const orderV = order.volumeCbm || 0.05;

      if (orderW > maxTruckWeight || orderV > maxTruckVolume) {
        this.logger.log(`[Order Splitting] Order ${order.orderCode || order.orderId} exceeds maximum truck capacity (${orderW}kg/${orderV}m³ > max truck ${maxTruckWeight}kg/${maxTruckVolume}m³). Splitting order into sub-orders...`);
        const subOrders = this.splitLargeOrder(order, maxTruckWeight, maxTruckVolume);
        this.logger.log(`[Order Splitting] Order ${order.orderCode || order.orderId} split into ${subOrders.length} parts.`);
        processedOrders.push(...subOrders);
      } else {
        processedOrders.push(order);
      }
    }

    return processedOrders;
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
