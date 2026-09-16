export type EtaSource =
  | 'CURRENT_GPS'
  | 'ROUTE_PLAN'
  | 'FALLBACK'
  | 'UNAVAILABLE';

export type EtaRoutingProvider = 'OSRM' | 'HAVERSINE' | 'NONE';

export interface ManifestEtaViewer {
  userId: string;
  roles: string[];
}

export interface ManifestStopEtaDto {
  stopId: string;
  sequence: number;
  type: string;
  status: string;
  estimatedArrivalAt: string | null;
  estimatedDurationRemainingSeconds: number | null;
  actualArrivalAt: string | null;
}

export interface ManifestEtaResponseDto {
  manifestId: string;
  routeVersion: number;
  etaCalculatedAt: string;
  etaSource: EtaSource;
  etaStale: boolean;
  routingProvider: EtaRoutingProvider;
  gpsLastSeenAt: string | null;
  stops: ManifestStopEtaDto[];
}
