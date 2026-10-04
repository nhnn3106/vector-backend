import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { ManifestStop } from '../entities/manifest-stop.entity';

type DriverLocationSnapshot = {
  driverId: string;
  latitude: unknown;
  longitude: unknown;
  lastSeenAt: unknown;
  isStale?: unknown;
  accuracy?: unknown;
};

type ArrivalFailureDetails = Record<string, number | string>;

export class ArrivalGeofenceException extends ConflictException {
  constructor(
    code:
      | 'OUTSIDE_ARRIVAL_GEOFENCE'
      | 'DRIVER_LOCATION_UNAVAILABLE'
      | 'DRIVER_LOCATION_STALE'
      | 'ARRIVAL_STOP_LOCATION_UNAVAILABLE',
    message: string,
    details?: ArrivalFailureDetails,
  ) {
    super({ statusCode: 409, code, message, ...(details ? { details } : {}) });
  }
}

export function calculateHaversineDistanceMeters(
  firstLatitude: number,
  firstLongitude: number,
  secondLatitude: number,
  secondLongitude: number,
): number {
  const toRadians = (degrees: number) => (degrees * Math.PI) / 180;
  const earthRadiusMeters = 6_371_000;
  const deltaLatitude = toRadians(secondLatitude - firstLatitude);
  const deltaLongitude = toRadians(secondLongitude - firstLongitude);
  const a =
    Math.sin(deltaLatitude / 2) ** 2 +
    Math.cos(toRadians(firstLatitude)) *
      Math.cos(toRadians(secondLatitude)) *
      Math.sin(deltaLongitude / 2) ** 2;
  return earthRadiusMeters * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

@Injectable()
export class ArrivalGeofenceService {
  private readonly logger = new Logger(ArrivalGeofenceService.name);
  private readonly locationServiceUrl =
    process.env.LOCATION_SERVICE_URL || 'http://localhost:8085';
  private readonly locationTimeoutMs = this.readPositiveIntegerEnv(
    'ARRIVAL_LOCATION_TIMEOUT_MS',
    3_000,
  );
  private readonly maxGpsAgeSeconds = this.readPositiveIntegerEnv(
    'ARRIVAL_GPS_MAX_AGE_SECONDS',
    60,
  );
  private readonly radiiByStopType: Record<string, number> = {
    PICKUP: this.readPositiveNumberEnv('ARRIVAL_GEOFENCE_PICKUP_METERS', 150),
    DELIVERY: this.readPositiveNumberEnv(
      'ARRIVAL_GEOFENCE_DELIVERY_METERS',
      100,
    ),
    RETURN: this.readPositiveNumberEnv('ARRIVAL_GEOFENCE_RETURN_METERS', 100),
  };
  private readonly exceptionMaxDistanceMeters = this.readPositiveNumberEnv(
    'ARRIVAL_EXCEPTION_MAX_DISTANCE_METERS',
    300,
  );

  async verifyArrival(
    stop: ManifestStop,
    driverId: string,
    useExceptionMaxDistance = false,
  ): Promise<void> {
    const stopLatitude = this.toCoordinate(stop.lat);
    const stopLongitude = this.toCoordinate(stop.lng);
    const stopType = stop.stopType.toUpperCase();
    let allowedRadiusMeters = this.radiiByStopType[stopType];

    if (useExceptionMaxDistance && allowedRadiusMeters !== undefined) {
      allowedRadiusMeters = Math.max(
        allowedRadiusMeters,
        this.exceptionMaxDistanceMeters,
      );
    }

    if (
      stopLatitude === null ||
      stopLongitude === null ||
      !this.hasValidCoordinatePair(stopLatitude, stopLongitude) ||
      !allowedRadiusMeters
    ) {
      this.logDecision(
        stop,
        driverId,
        stopType,
        null,
        allowedRadiusMeters,
        null,
        false,
      );
      throw new ArrivalGeofenceException(
        'ARRIVAL_STOP_LOCATION_UNAVAILABLE',
        'Không xác định được tọa độ điểm dừng để xác nhận đã đến.',
      );
    }

    const location = await this.fetchDriverLocation(driverId);
    if (!location || location.driverId !== driverId) {
      this.logDecision(
        stop,
        driverId,
        stopType,
        null,
        allowedRadiusMeters,
        null,
        false,
      );
      throw new ArrivalGeofenceException(
        'DRIVER_LOCATION_UNAVAILABLE',
        'Không tìm thấy vị trí hiện tại của tài xế.',
      );
    }

    const latitude = this.toCoordinate(location.latitude);
    const longitude = this.toCoordinate(location.longitude);
    const lastSeenAt = this.parseLastSeenAt(location.lastSeenAt);
    if (
      latitude === null ||
      longitude === null ||
      !this.hasValidCoordinatePair(latitude, longitude) ||
      lastSeenAt === null
    ) {
      this.logDecision(
        stop,
        driverId,
        stopType,
        null,
        allowedRadiusMeters,
        null,
        false,
      );
      throw new ArrivalGeofenceException(
        'DRIVER_LOCATION_UNAVAILABLE',
        'Không tìm thấy vị trí hiện tại của tài xế.',
      );
    }

    const ageMilliseconds = Date.now() - lastSeenAt.getTime();
    if (
      ageMilliseconds < 0 ||
      ageMilliseconds > this.maxGpsAgeSeconds * 1_000
    ) {
      this.logDecision(
        stop,
        driverId,
        stopType,
        null,
        allowedRadiusMeters,
        lastSeenAt,
        false,
      );
      throw new ArrivalGeofenceException(
        'DRIVER_LOCATION_STALE',
        'Vị trí đã cũ, vui lòng bật định vị và thử lại.',
        {
          lastSeenAt: lastSeenAt.toISOString(),
          maxAgeSeconds: this.maxGpsAgeSeconds,
        },
      );
    }

    const distanceMeters = calculateHaversineDistanceMeters(
      latitude,
      longitude,
      stopLatitude,
      stopLongitude,
    );
    if (!Number.isFinite(distanceMeters)) {
      this.logDecision(
        stop,
        driverId,
        stopType,
        null,
        allowedRadiusMeters,
        lastSeenAt,
        false,
      );
      throw new ArrivalGeofenceException(
        'DRIVER_LOCATION_UNAVAILABLE',
        'Không tìm thấy vị trí hiện tại của tài xế.',
      );
    }

    const passed = distanceMeters <= allowedRadiusMeters;
    this.logDecision(
      stop,
      driverId,
      stopType,
      distanceMeters,
      allowedRadiusMeters,
      lastSeenAt,
      passed,
    );
    if (!passed) {
      throw new ArrivalGeofenceException(
        'OUTSIDE_ARRIVAL_GEOFENCE',
        'Bạn chưa ở đủ gần điểm dừng.',
        {
          distanceMeters: Math.round(distanceMeters),
          allowedRadiusMeters,
        },
      );
    }
  }

  async getCurrentDistanceInfo(
    stop: ManifestStop,
    driverId: string,
  ): Promise<{
    latitude: number;
    longitude: number;
    distanceMeters: number;
    lastSeenAt: Date;
    allowedRadiusMeters: number;
  }> {
    const stopLatitude = this.toCoordinate(stop.lat);
    const stopLongitude = this.toCoordinate(stop.lng);
    const stopType = stop.stopType.toUpperCase();
    const allowedRadiusMeters = this.radiiByStopType[stopType];

    if (
      stopLatitude === null ||
      stopLongitude === null ||
      !this.hasValidCoordinatePair(stopLatitude, stopLongitude) ||
      !allowedRadiusMeters
    ) {
      throw new ArrivalGeofenceException(
        'ARRIVAL_STOP_LOCATION_UNAVAILABLE',
        'Không xác định được tọa độ điểm dừng.',
      );
    }

    const location = await this.fetchDriverLocation(driverId);
    if (!location || location.driverId !== driverId) {
      throw new ArrivalGeofenceException(
        'DRIVER_LOCATION_UNAVAILABLE',
        'Không tìm thấy vị trí hiện tại của tài xế.',
      );
    }

    const latitude = this.toCoordinate(location.latitude);
    const longitude = this.toCoordinate(location.longitude);
    const lastSeenAt = this.parseLastSeenAt(location.lastSeenAt);
    if (
      latitude === null ||
      longitude === null ||
      !this.hasValidCoordinatePair(latitude, longitude) ||
      lastSeenAt === null
    ) {
      throw new ArrivalGeofenceException(
        'DRIVER_LOCATION_UNAVAILABLE',
        'Không tìm thấy vị trí hiện tại của tài xế.',
      );
    }

    const ageMilliseconds = Date.now() - lastSeenAt.getTime();
    if (
      ageMilliseconds < 0 ||
      ageMilliseconds > this.maxGpsAgeSeconds * 1_000
    ) {
      throw new ArrivalGeofenceException(
        'DRIVER_LOCATION_STALE',
        'Vị trí đã cũ, vui lòng bật định vị và thử lại.',
      );
    }

    const distanceMeters = calculateHaversineDistanceMeters(
      latitude,
      longitude,
      stopLatitude,
      stopLongitude,
    );
    if (!Number.isFinite(distanceMeters)) {
      throw new ArrivalGeofenceException(
        'DRIVER_LOCATION_UNAVAILABLE',
        'Không tính được khoảng cách.',
      );
    }

    return {
      latitude,
      longitude,
      distanceMeters,
      lastSeenAt,
      allowedRadiusMeters,
    };
  }

  get exceptionMaxDistance(): number {
    return this.exceptionMaxDistanceMeters;
  }

  private async fetchDriverLocation(
    driverId: string,
  ): Promise<DriverLocationSnapshot | null> {
    const internalApiKey = process.env.INTERNAL_API_KEY;
    if (!internalApiKey) {
      return null;
    }

    try {
      const response = await fetch(
        `${this.locationServiceUrl}/api/v1/locations/internal/drivers/${encodeURIComponent(driverId)}`,
        {
          headers: { 'X-Internal-Api-Key': internalApiKey },
          signal: AbortSignal.timeout(this.locationTimeoutMs),
        },
      );
      if (!response.ok) {
        return null;
      }
      const payload = (await response.json()) as {
        data?: DriverLocationSnapshot | null;
      };
      return payload.data ?? null;
    } catch {
      return null;
    }
  }

  private logDecision(
    stop: ManifestStop,
    driverId: string,
    stopType: string,
    distanceMeters: number | null,
    allowedRadiusMeters: number | undefined,
    lastSeenAt: Date | null,
    passed: boolean,
  ): void {
    this.logger.log(
      JSON.stringify({
        event: 'arrival_geofence_decision',
        source: 'server-side',
        taskId: stop.id,
        manifestId: stop.manifestId,
        driverId,
        stopType,
        distanceMeters,
        allowedRadiusMeters: allowedRadiusMeters ?? null,
        gpsLastSeenAt: lastSeenAt?.toISOString() ?? null,
        passed,
      }),
    );
  }

  private hasValidCoordinatePair(latitude: number, longitude: number): boolean {
    return (
      Number.isFinite(latitude) &&
      Number.isFinite(longitude) &&
      latitude >= -90 &&
      latitude <= 90 &&
      longitude >= -180 &&
      longitude <= 180
    );
  }

  private toCoordinate(value: unknown): number | null {
    if (
      (typeof value !== 'number' && typeof value !== 'string') ||
      (typeof value === 'string' && value.trim() === '')
    ) {
      return null;
    }
    const coordinate = Number(value);
    return Number.isFinite(coordinate) ? coordinate : null;
  }

  private parseLastSeenAt(value: unknown): Date | null {
    if (typeof value !== 'string') {
      return null;
    }
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  private readPositiveIntegerEnv(name: string, fallback: number): number {
    const value = Number.parseInt(process.env[name] || '', 10);
    return Number.isInteger(value) && value > 0 ? value : fallback;
  }

  private readPositiveNumberEnv(name: string, fallback: number): number {
    const value = Number.parseFloat(process.env[name] || '');
    return Number.isFinite(value) && value > 0 ? value : fallback;
  }
}
