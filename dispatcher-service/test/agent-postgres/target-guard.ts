import { z } from 'zod';
import {
  TargetCreationRecordSchema,
  TargetInspectionSchema,
  TargetRequestSchema,
  type TargetGuardCode,
  type TargetGuardResult,
} from './target-contracts';

const inputSchema = z.strictObject({
  creationRecord: TargetCreationRecordSchema,
  inspection: TargetInspectionSchema,
  request: TargetRequestSchema,
});
const rejected = (code: TargetGuardCode): TargetGuardResult =>
  Object.freeze({ status: 'REJECTED', code, connectionAuthorized: false });

/**
 * Pure consistency check. All inputs remain descriptions, even when matching.
 * Only a future private harness can establish provenance using real observations
 * and issue a capability after external ownership AND database probes pass.
 * Never return raw inputs, parser issues, exception messages, credentials or URLs.
 */
export function checkTargetConsistency(input: unknown): TargetGuardResult {
  try {
    const parsed = inputSchema.safeParse(input);
    if (!parsed.success) return rejected('INVALID_CONTRACT');
    const {
      creationRecord: expected,
      inspection: observed,
      request,
    } = parsed.data;
    if (
      observed.containerId !== expected.containerId ||
      observed.imageId !== expected.imageId
    )
      return rejected('CONTAINER_MISMATCH');
    if (
      observed.labels['vector.agent.session'] !== expected.sessionNonce ||
      observed.network.labels['vector.agent.session'] !==
        expected.sessionNonce ||
      observed.network.id !== expected.networkId ||
      observed.networkMode !== expected.networkId ||
      observed.network.attachedContainerIds[0] !== expected.containerId
    )
      return rejected('OWNERSHIP_MISMATCH');
    if (
      observed.database !== expected.database ||
      observed.user !== expected.user ||
      request.database !== expected.database ||
      request.user !== expected.user
    )
      return rejected('DATABASE_IDENTITY_MISMATCH');
    if (
      observed.portBindings[0].hostPort !== expected.port ||
      observed.portBindings[0].hostIp !== expected.host ||
      request.host !== expected.host ||
      request.port !== expected.port
    )
      return rejected('PORT_MAPPING_MISMATCH');
    const marker = observed.marker;
    if (
      marker.sessionNonce !== expected.sessionNonce ||
      marker.containerId !== expected.containerId ||
      marker.token !== expected.markerToken ||
      marker.database !== expected.database ||
      marker.user !== expected.user
    )
      return rejected('MARKER_MISMATCH');
    if (
      observed.environment.length !== expected.environment.length ||
      expected.environment.some(
        (entry) =>
          !observed.environment.some(
            (candidate) =>
              candidate.name === entry.name &&
              candidate.valueDigest === entry.valueDigest,
          ),
      )
    )
      return rejected('ENVIRONMENT_MISMATCH');
    return Object.freeze({
      status: 'CONSISTENT_NOT_VERIFIED',
      connectionAuthorized: false,
    });
  } catch {
    // Includes hostile getters/proxies. Do not pass exception objects to diagnostics.
    return rejected('INVALID_CONTRACT');
  }
}
