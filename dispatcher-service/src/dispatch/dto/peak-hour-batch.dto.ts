import { z } from 'zod';

export const TriggerBatchSchema = z.object({
  reason: z.string().trim().min(1).max(200),
  maxOrders: z.number().int().min(1).max(500).optional(),
});

export type TriggerBatchDto = z.infer<typeof TriggerBatchSchema>;

export type BatchStatus = 'IDLE' | 'ACCUMULATING' | 'DISPATCHING';

/** What opened the batch; only a TIME_WINDOW batch closes early when the window ends. */
export type BatchSource = 'TIME_WINDOW' | 'DEMAND_PRESSURE' | 'MANUAL';

export type BatchState = {
  batchId: string;
  status: Exclude<BatchStatus, 'IDLE'>;
  source: BatchSource;
  windowOpensAt: string;
  windowClosesAt: string;
  accumulatedOrders: number;
};

export type BatchStrategy = 'GLOBAL_VRP' | 'GREEDY_FALLBACK';

export type BatchResult = {
  batchId: string;
  ordersIncluded: number;
  vehiclesConsidered: number;
  manifestsCreated: number;
  unassignedOrderIds: string[];
  durationMs: number;
  strategy: BatchStrategy;
};

export type LastBatchSummary = {
  batchId: string;
  completedAt: string;
  ordersDispatched: number;
  manifestsCreated: number;
  unassignedCount: number;
  durationMs: number;
};

export type BatchStatusResponse = {
  mode: 'PEAK_BATCH' | 'GREEDY_SEQUENTIAL';
  isPeakHour: boolean;
  currentBatch: {
    batchId: string;
    status: BatchStatus;
    accumulatedOrders: number;
    windowOpensAt: string;
    windowClosesAt: string;
    nextDispatchAt: string;
  } | null;
  lastBatch: LastBatchSummary | null;
};
