export type StopServiceKind = 'PICKUP' | 'DELIVERY' | 'RETURN';

const readNonNegativeIntegerEnv = (name: string, fallback: number): number => {
  const value = Number.parseInt(process.env[name] || '', 10);
  return Number.isInteger(value) && value >= 0 ? value : fallback;
};

/**
 * Time the driver spends at a stop. Shared by the ETA calculation and the
 * add-on insertion router so both agree on when each stop is reached.
 */
export function readServiceDurationSeconds(): Record<StopServiceKind, number> {
  return {
    PICKUP: readNonNegativeIntegerEnv(
      'ETA_PICKUP_SERVICE_DURATION_SECONDS',
      600,
    ),
    DELIVERY: readNonNegativeIntegerEnv(
      'ETA_DELIVERY_SERVICE_DURATION_SECONDS',
      300,
    ),
    RETURN: readNonNegativeIntegerEnv(
      'ETA_RETURN_SERVICE_DURATION_SECONDS',
      300,
    ),
  };
}
