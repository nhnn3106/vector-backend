import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Manifest } from '../entities/manifest.entity';
import { ManifestStop } from '../entities/manifest-stop.entity';
import type {
  EtaRoutingProvider,
  EtaSource,
  ManifestEtaResponseDto,
  ManifestEtaViewer,
  ManifestStopEtaDto,
} from './dto/manifest-eta.dto';

type Coordinate = { lat: number; lng: number };

type DriverLocationSnapshot = Coordinate & {
  lastSeenAt: string;
  isStale: boolean;
};

type EtaOrigin = Coordinate & {
  source: EtaSource;
  stale: boolean;
  gpsLastSeenAt: string | null;
};

type CachedEta = {
  expiresAt: number;
  value: ManifestEtaResponseDto;
};

@Injectable()
export class ManifestEtaService {
  private readonly logger = new Logger(ManifestEtaService.name);
  private readonly cache = new Map<string, CachedEta>();
  private readonly calculationsInFlight = new Map<
    string,
    Promise<ManifestEtaResponseDto>
  >();

  private readonly locationServiceUrl =
    process.env.LOCATION_SERVICE_URL || 'http://localhost:8085';
  private readonly aiRoutingServiceUrl =
    process.env.AI_ROUTING_SERVICE_URL || 'http://localhost:8087';
  private readonly cacheTtlMs =
    this.readPositiveNumberEnv('ETA_CACHE_TTL_SECONDS', 30) * 1_000;
  private readonly locationTimeoutMs = this.readPositiveIntegerEnv(
    'ETA_LOCATION_TIMEOUT_MS',
    3_000,
  );
  private readonly routingTimeoutMs = this.readPositiveIntegerEnv(
    'ETA_ROUTING_TIMEOUT_MS',
    5_000,
  );
  private readonly fallbackSpeedKph = this.readPositiveNumberEnv(
    'ETA_FALLBACK_SPEED_KPH',
    30,
  );
  private readonly serviceDurationSeconds: Record<string, number> = {
    PICKUP: this.readNonNegativeIntegerEnv(
      'ETA_PICKUP_SERVICE_DURATION_SECONDS',
      600,
    ),
    DELIVERY: this.readNonNegativeIntegerEnv(
      'ETA_DELIVERY_SERVICE_DURATION_SECONDS',
      300,
    ),
    RETURN: this.readNonNegativeIntegerEnv(
      'ETA_RETURN_SERVICE_DURATION_SECONDS',
      300,
    ),
  };

  constructor(
    @InjectRepository(Manifest)
    private readonly manifestRepo: Repository<Manifest>,
  ) {}

  async getManifestEtas(
    manifestId: string,
    viewer: ManifestEtaViewer,
  ): Promise<ManifestEtaResponseDto> {
    if (!this.isUuid(manifestId)) {
      throw new BadRequestException('manifestId must be a valid UUID.');
    }

    const manifest = await this.manifestRepo.findOne({
      where: { id: manifestId },
      relations: { stops: true },
    });
    if (!manifest) {
      throw new NotFoundException('Manifest not found.');
    }

    const initialVisibleStopIds = this.resolveVisibleStopIds(manifest, viewer);
    const eta = await this.getOrCalculate(manifest, true);
    let visibleStopIds = initialVisibleStopIds;
    if (eta.routeVersion !== manifest.version) {
      const authorizationManifest = await this.manifestRepo.findOne({
        where: { id: manifest.id },
        relations: { stops: true },
      });
      if (!authorizationManifest) {
        throw new NotFoundException('Manifest not found.');
      }
      visibleStopIds = this.resolveVisibleStopIds(
        authorizationManifest,
        viewer,
      );
    }
    return {
      ...eta,
      stops: eta.stops.filter((stop) => visibleStopIds.has(stop.stopId)),
    };
  }

  private resolveVisibleStopIds(
    manifest: Manifest,
    viewer: ManifestEtaViewer,
  ): Set<string> {
    if (this.hasAnyRole(viewer.roles, ['DISPATCHER', 'SUPER_ADMIN'])) {
      return new Set(manifest.stops.map((stop) => stop.id));
    }

    const ownedStops = manifest.stops.filter(
      (stop) => stop.businessUserId === viewer.userId,
    );
    if (ownedStops.length === 0) {
      // Do not reveal whether a guessed manifest belongs to another business.
      throw new NotFoundException('Manifest not found.');
    }
    return new Set(ownedStops.map((stop) => stop.id));
  }

  private async getOrCalculate(
    manifest: Manifest,
    allowVersionRetry: boolean,
  ): Promise<ManifestEtaResponseDto> {
    const fingerprint = this.stopStateFingerprint(manifest.stops || []);
    this.pruneCache(manifest.id, manifest.version, fingerprint);
    const cacheKey = this.cacheKey(manifest.id, manifest.version, fingerprint);
    const cached = this.cache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }

    const inFlight = this.calculationsInFlight.get(cacheKey);
    if (inFlight) {
      return inFlight;
    }

    const calculation = this.calculateAndValidateVersion(
      manifest,
      allowVersionRetry,
    ).finally(() => this.calculationsInFlight.delete(cacheKey));
    this.calculationsInFlight.set(cacheKey, calculation);
    return calculation;
  }

  private async calculateAndValidateVersion(
    manifest: Manifest,
    allowVersionRetry: boolean,
  ): Promise<ManifestEtaResponseDto> {
    const result = await this.calculate(manifest);
    const current = await this.manifestRepo.findOne({
      where: { id: manifest.id },
      select: { id: true, version: true },
    });
    if (!current) {
      throw new NotFoundException('Manifest not found.');
    }

    if (current.version !== manifest.version) {
      if (!allowVersionRetry) {
        throw new ConflictException(
          'Manifest route changed while ETA was being calculated. Please retry.',
        );
      }
      const refreshed = await this.manifestRepo.findOne({
        where: { id: manifest.id },
        relations: { stops: true },
      });
      if (!refreshed) {
        throw new NotFoundException('Manifest not found.');
      }
      return this.getOrCalculate(refreshed, false);
    }

    const fingerprint = this.stopStateFingerprint(manifest.stops || []);
    this.cache.set(this.cacheKey(manifest.id, manifest.version, fingerprint), {
      expiresAt: Date.now() + this.cacheTtlMs,
      value: result,
    });
    return result;
  }

  private async calculate(manifest: Manifest): Promise<ManifestEtaResponseDto> {
    const calculatedAt = new Date();
    const sortedStops = this.validateAndSortStops(manifest.stops || []);
    const visibleStops = sortedStops.filter(
      (stop) => stop.status.toUpperCase() !== 'CANCELED',
    );
    const stopEtas = visibleStops.map((stop) =>
      this.toEmptyStopEta(stop),
    );
    const responseBase = {
      manifestId: manifest.id,
      routeVersion: manifest.version,
      etaCalculatedAt: calculatedAt.toISOString(),
      gpsLastSeenAt: null,
      stops: stopEtas,
    };

    if (this.isTerminalManifest(manifest.status)) {
      return {
        ...responseBase,
        etaSource: 'UNAVAILABLE',
        etaStale: false,
        routingProvider: 'NONE',
      };
    }

    const targets = visibleStops.filter((stop) =>
      ['PENDING', 'IN_PROGRESS'].includes(stop.status.toUpperCase()),
    );
    if (targets.length === 0) {
      return {
        ...responseBase,
        etaSource: 'UNAVAILABLE',
        etaStale: false,
        routingProvider: 'NONE',
      };
    }

    if (!targets.every((stop) => this.hasValidCoordinates(stop))) {
      return {
        ...responseBase,
        etaSource: 'UNAVAILABLE',
        etaStale: true,
        routingProvider: 'NONE',
      };
    }

    const origin = await this.resolveOrigin(manifest, visibleStops, targets[0]);
    if (!origin) {
      return {
        ...responseBase,
        etaSource: 'UNAVAILABLE',
        etaStale: true,
        routingProvider: 'NONE',
      };
    }

    const coordinates: Coordinate[] = [
      { lat: origin.lat, lng: origin.lng },
      ...targets.map((stop) => ({ lat: stop.lat!, lng: stop.lng! })),
    ];
    let durationsSeconds: number[];
    let etaSource = origin.source;
    let etaStale = origin.stale;
    let routingProvider: EtaRoutingProvider = 'OSRM';

    try {
      durationsSeconds = await this.fetchOsrmLegDurations(coordinates);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `OSRM ETA route failed for manifest ${manifest.id}: ${message}. Using configured-speed Haversine fallback.`,
      );
      durationsSeconds = this.calculateHaversineLegDurations(coordinates);
      etaSource = 'FALLBACK';
      etaStale = true;
      routingProvider = 'HAVERSINE';
    }

    let elapsedSeconds = this.getArrivedServiceDelaySeconds(
      visibleStops,
      targets[0].sequenceOrder,
    );
    const etaByStopId = new Map<string, ManifestStopEtaDto>();
    targets.forEach((stop, index) => {
      elapsedSeconds += Math.max(0, Math.round(durationsSeconds[index]));
      etaByStopId.set(stop.id, {
        ...this.toEmptyStopEta(stop),
        estimatedArrivalAt: new Date(
          calculatedAt.getTime() + elapsedSeconds * 1_000,
        ).toISOString(),
        estimatedDurationRemainingSeconds: elapsedSeconds,
      });
      elapsedSeconds += this.getServiceDurationSeconds(stop.stopType);
    });

    return {
      ...responseBase,
      etaSource,
      etaStale,
      routingProvider,
      gpsLastSeenAt: origin.gpsLastSeenAt,
      stops: stopEtas.map((stop) => etaByStopId.get(stop.stopId) || stop),
    };
  }

  private validateAndSortStops(stops: ManifestStop[]): ManifestStop[] {
    const sequences = new Set<number>();
    for (const stop of stops) {
      if (!Number.isInteger(stop.sequenceOrder) || stop.sequenceOrder <= 0) {
        throw new ConflictException(
          `Manifest stop ${stop.id} has an invalid sequence.`,
        );
      }
      if (sequences.has(stop.sequenceOrder)) {
        throw new ConflictException(
          `Manifest has duplicate stop sequence ${stop.sequenceOrder}.`,
        );
      }
      sequences.add(stop.sequenceOrder);
    }
    return [...stops].sort(
      (left, right) => left.sequenceOrder - right.sequenceOrder,
    );
  }

  private async resolveOrigin(
    manifest: Manifest,
    stops: ManifestStop[],
    firstTarget: ManifestStop,
  ): Promise<EtaOrigin | null> {
    if (manifest.driverId) {
      const location = await this.fetchDriverLocation(manifest.driverId);
      if (location) {
        return {
          lat: location.lat,
          lng: location.lng,
          source: location.isStale ? 'FALLBACK' : 'CURRENT_GPS',
          stale: location.isStale,
          gpsLastSeenAt: location.lastSeenAt,
        };
      }
    }

    const routePlanFallback = [...stops]
      .reverse()
      .find(
        (stop) =>
          stop.sequenceOrder < firstTarget.sequenceOrder &&
          ['ARRIVED', 'SUCCESS', 'COMPLETED'].includes(
            stop.status.toUpperCase(),
          ) &&
          this.hasValidCoordinates(stop),
      );
    if (!routePlanFallback) {
      return null;
    }

    return {
      lat: routePlanFallback.lat!,
      lng: routePlanFallback.lng!,
      source: 'ROUTE_PLAN',
      stale: true,
      gpsLastSeenAt: null,
    };
  }

  private async fetchDriverLocation(
    driverId: string,
  ): Promise<DriverLocationSnapshot | null> {
    try {
      const response = await fetch(
        `${this.locationServiceUrl}/api/v1/locations/drivers/${encodeURIComponent(driverId)}`,
        {
          headers: this.internalHeaders(),
          signal: AbortSignal.timeout(this.locationTimeoutMs),
        },
      );
      if (!response.ok) {
        return null;
      }
      const payload = (await response.json()) as {
        data?: Record<string, unknown> | null;
      };
      const location = payload?.data;
      if (!location) {
        return null;
      }

      const lat = Number(location.latitude);
      const lng = Number(location.longitude);
      const lastSeenAt = String(location.lastSeenAt || '');
      if (
        !this.hasValidCoordinatePair(lat, lng) ||
        Number.isNaN(Date.parse(lastSeenAt))
      ) {
        return null;
      }
      return {
        lat,
        lng,
        lastSeenAt: new Date(lastSeenAt).toISOString(),
        isStale: location.isStale === true,
      };
    } catch {
      return null;
    }
  }

  private async fetchOsrmLegDurations(
    coordinates: Coordinate[],
  ): Promise<number[]> {
    const response = await fetch(
      `${this.aiRoutingServiceUrl}/api/v1/routing/route-durations`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...this.internalHeaders(),
        },
        body: JSON.stringify({
          locations: coordinates.map(({ lat, lng }) => ({
            latitude: lat,
            longitude: lng,
          })),
        }),
        signal: AbortSignal.timeout(this.routingTimeoutMs),
      },
    );
    if (!response.ok) {
      throw new Error(`AI Routing returned HTTP ${response.status}`);
    }

    const payload = (await response.json()) as {
      data?: { durationsSeconds?: unknown[] };
    };
    const durations = payload.data?.durationsSeconds?.map(Number) || [];
    if (
      durations.length !== coordinates.length - 1 ||
      durations.some((duration) => !Number.isFinite(duration) || duration < 0)
    ) {
      throw new Error('AI Routing returned an invalid leg-duration response.');
    }
    return durations;
  }

  private calculateHaversineLegDurations(
    coordinates: Coordinate[],
  ): number[] {
    const durations: number[] = [];
    for (let index = 1; index < coordinates.length; index += 1) {
      const distanceKm = this.haversineKm(
        coordinates[index - 1],
        coordinates[index],
      );
      durations.push((distanceKm / this.fallbackSpeedKph) * 3_600);
    }
    return durations;
  }

  private haversineKm(from: Coordinate, to: Coordinate): number {
    const earthRadiusKm = 6_371;
    const toRadians = (degrees: number) => (degrees * Math.PI) / 180;
    const latitudeDelta = toRadians(to.lat - from.lat);
    const longitudeDelta = toRadians(to.lng - from.lng);
    const fromLatitude = toRadians(from.lat);
    const toLatitude = toRadians(to.lat);
    const a =
      Math.sin(latitudeDelta / 2) ** 2 +
      Math.cos(fromLatitude) *
        Math.cos(toLatitude) *
        Math.sin(longitudeDelta / 2) ** 2;
    return earthRadiusKm * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  private getArrivedServiceDelaySeconds(
    stops: ManifestStop[],
    firstTargetSequence: number,
  ): number {
    return stops
      .filter(
        (stop) =>
          stop.sequenceOrder < firstTargetSequence &&
          stop.status.toUpperCase() === 'ARRIVED',
      )
      .reduce(
        (total, stop) =>
          total + this.getServiceDurationSeconds(stop.stopType),
        0,
      );
  }

  private getServiceDurationSeconds(stopType: string): number {
    return this.serviceDurationSeconds[stopType.toUpperCase()] ?? 0;
  }

  private toEmptyStopEta(stop: ManifestStop): ManifestStopEtaDto {
    return {
      stopId: stop.id,
      sequence: stop.sequenceOrder,
      type: stop.stopType,
      status: stop.status,
      estimatedArrivalAt: null,
      estimatedDurationRemainingSeconds: null,
      actualArrivalAt: stop.actualArrivalAt
        ? new Date(stop.actualArrivalAt).toISOString()
        : null,
    };
  }

  private hasValidCoordinates(stop: ManifestStop): boolean {
    return this.hasValidCoordinatePair(stop.lat, stop.lng);
  }

  private hasValidCoordinatePair(
    lat: number | null,
    lng: number | null,
  ): boolean {
    return (
      typeof lat === 'number' &&
      Number.isFinite(lat) &&
      lat >= -90 &&
      lat <= 90 &&
      typeof lng === 'number' &&
      Number.isFinite(lng) &&
      lng >= -180 &&
      lng <= 180
    );
  }

  private isTerminalManifest(status: string): boolean {
    return [
      'COMPLETED',
      'CANCELED',
      'REJECTED',
      'ABORTED_INCIDENT',
    ].includes(status.toUpperCase());
  }

  private hasAnyRole(roles: string[], allowed: string[]): boolean {
    const normalized = new Set(
      roles.map((role) => role.replace(/^ROLE_/, '').toUpperCase()),
    );
    return allowed.some((role) => normalized.has(role));
  }

  private internalHeaders(): Record<string, string> {
    const key = process.env.INTERNAL_API_KEY;
    return key ? { 'X-Internal-Api-Key': key } : {};
  }

  private pruneCache(manifestId: string, routeVersion: number, fingerprint: string): void {
    const now = Date.now();
    const currentKey = this.cacheKey(manifestId, routeVersion, fingerprint);
    for (const [key, cached] of this.cache) {
      if (cached.expiresAt <= now || (key.startsWith(`${manifestId}:`) && key !== currentKey)) {
        this.cache.delete(key);
      }
    }
  }

  private cacheKey(manifestId: string, routeVersion: number, fingerprint: string): string {
    return `${manifestId}:${routeVersion}:${fingerprint}`;
  }

  private stopStateFingerprint(stops: ManifestStop[]): string {
    const parts = [...(stops || [])]
      .sort((a, b) => a.sequenceOrder - b.sequenceOrder)
      .map((stop) => {
        const status = stop.status.toUpperCase();
        const updatedAt = stop.updatedAt instanceof Date ? stop.updatedAt.toISOString() : String(stop.updatedAt);
        return `${stop.id}:${status}:${updatedAt}`;
      });
    return parts.join('|');
  }

  private isUuid(value: string): boolean {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    );
  }

  private readPositiveIntegerEnv(name: string, fallback: number): number {
    const value = Number.parseInt(process.env[name] || '', 10);
    return Number.isInteger(value) && value > 0 ? value : fallback;
  }

  private readNonNegativeIntegerEnv(name: string, fallback: number): number {
    const value = Number.parseInt(process.env[name] || '', 10);
    return Number.isInteger(value) && value >= 0 ? value : fallback;
  }

  private readPositiveNumberEnv(name: string, fallback: number): number {
    const value = Number(process.env[name]);
    return Number.isFinite(value) && value > 0 ? value : fallback;
  }
}
