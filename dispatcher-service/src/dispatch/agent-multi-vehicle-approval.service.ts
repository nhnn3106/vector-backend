import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  HttpException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AgentHostService } from '../agent/host/agent-host.service';
import { AgentMultiVehicleVrpSimulation } from '../agent/runtime/agent-multi-vehicle-vrp.simulation';
import { createAgentSimulationHttp } from '../agent/runtime/agent-simulation.http';
import {
  MultiVehicleSplitProposalSchema,
  type MultiVehicleSplitProposal,
} from '../agent/contracts/vrp-proposal.schemas';
import { Manifest } from '../entities/manifest.entity';
import { DispatchService, type ApprovedRoute } from './dispatch.service';
import { AgentApprovalReceiptRepository } from './agent-approval-receipt.repository';
import {
  AgentMultiVehicleApprovalIdentitySchema,
  AgentMultiVehicleApprovalRequestSchema,
} from './dto/agent-multi-vehicle-proposal-approval.schemas';

type Prepared = Awaited<ReturnType<DispatchService['prepareManualAssignment']>>;
type Part = MultiVehicleSplitProposal['splitParts'][number];

const unitsOf = (proposal: MultiVehicleSplitProposal) =>
  [...new Set(proposal.splitParts.flatMap((p) => p.shipmentUnitIds))].sort();

// Distance/ETA include the live driver->pickup leg, so a fresh solve is
// compared on assignment and stop order, not on metrics.
const sameAssignment = (
  a: MultiVehicleSplitProposal,
  b: MultiVehicleSplitProposal,
) => {
  const shape = (p: MultiVehicleSplitProposal) =>
    JSON.stringify(
      [...p.splitParts]
        .sort((x, y) => x.vehicleId.localeCompare(y.vehicleId))
        .map((part) => ({
          vehicleId: part.vehicleId,
          driverId: part.driverId,
          units: [...part.shipmentUnitIds].sort(),
          stops: part.stops.map((s) => [s.sequence, s.shipmentUnitId, s.type]),
        })),
    );
  return shape(a) === shape(b);
};

const routeOf = (
  proposal: MultiVehicleSplitProposal,
  part: Part,
): ApprovedRoute => ({
  driverId: part.driverId,
  vehicleId: part.vehicleId,
  parentOrderId: proposal.parentOrderId,
  shipmentUnitIds: part.shipmentUnitIds,
  expiresAt: proposal.expiresAt,
  distanceKm: part.distanceKm,
  estimatedMinutes: part.estimatedMinutes,
  stops: part.stops,
});

@Injectable()
export class AgentMultiVehicleApprovalService {
  private readonly logger = new Logger(AgentMultiVehicleApprovalService.name);
  constructor(
    @InjectRepository(Manifest)
    private readonly manifests: Repository<Manifest>,
    private readonly dispatch: DispatchService,
    private readonly agent: AgentHostService,
  ) {}

  private async context(decisionId: string) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.agent.approval(decisionId),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('AGENT_READ_TIMEOUT')),
            2000,
          );
        }),
      ]);
    } catch {
      throw new ServiceUnavailableException({
        code: 'AGENT_APPROVAL_DEPENDENCY_UNAVAILABLE',
      });
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async prepareAll(proposal: MultiVehicleSplitProposal) {
    const prepared: Prepared[] = [];
    for (const part of proposal.splitParts)
      prepared.push(
        await this.dispatch.prepareManualAssignment(
          proposal.parentOrderId,
          part.vehicleId,
          part.driverId,
          part.shipmentUnitIds,
          true,
        ),
      );
    return prepared;
  }

  async decide(
    proposalId: string,
    key: unknown,
    body: unknown,
    actorId: string,
    authorization: string,
  ) {
    try {
      return await this.execute(proposalId, key, body, actorId, authorization);
    } catch (error) {
      // An identical request may have committed during this request's preflight.
      if (
        AgentMultiVehicleApprovalIdentitySchema.safeParse({
          proposalId,
          idempotencyKey: key,
        }).success &&
        AgentMultiVehicleApprovalRequestSchema.safeParse(body).success
      ) {
        try {
          const replay = await new AgentApprovalReceiptRepository(
            this.manifests.manager,
          ).replayMultiVehicle(
            { proposalId, idempotencyKey: key },
            body,
            actorId,
          );
          if (replay) return replay;
        } catch {
          /* Preserve the original sanitized domain/dependency error. */
        }
      }
      if (error instanceof HttpException) throw error;
      this.logger.warn('MULTI_VEHICLE_APPROVAL_DEPENDENCY_UNAVAILABLE');
      throw new ServiceUnavailableException({
        code: 'MULTI_VEHICLE_APPROVAL_DEPENDENCY_UNAVAILABLE',
      });
    }
  }

  private async execute(
    proposalId: string,
    key: unknown,
    body: unknown,
    actorId: string,
    authorization: string,
  ) {
    const identityResult = AgentMultiVehicleApprovalIdentitySchema.safeParse({
      proposalId,
      idempotencyKey: key,
    });
    const requestResult =
      AgentMultiVehicleApprovalRequestSchema.safeParse(body);
    if (!identityResult.success || !requestResult.success)
      throw new BadRequestException({
        code: 'MULTI_VEHICLE_APPROVAL_REQUEST_INVALID',
      });
    const identity = identityResult.data,
      request = requestResult.data;
    const receipts = new AgentApprovalReceiptRepository(this.manifests.manager);
    const replay = await receipts.replayMultiVehicle(
      identity,
      request,
      actorId,
    );
    if (replay) return replay;

    const context = await this.context(request.decisionId);
    if (!context || context.caseKind !== 'MULTI_VEHICLE_SPLIT')
      throw new NotFoundException({
        code: 'MULTI_VEHICLE_APPROVAL_REFERENCE_NOT_FOUND',
      });
    const target = this.agent.approvalTarget();
    const connection = this.manifests.manager.connection.options;
    if (
      connection.type !== 'postgres' ||
      connection.host !== target.host ||
      (connection.port ?? 5432) !== target.port ||
      connection.database !== target.database
    )
      throw new ServiceUnavailableException({
        code: 'APPROVAL_PRODUCER_BINDING_MISMATCH',
      });
    const snapshot = context.decision.snapshot;
    if (
      !context.current ||
      context.decision.decisionId !== request.decisionId ||
      snapshot.kind !== 'ADVISORY'
    )
      throw new ConflictException({
        code: 'MULTI_VEHICLE_APPROVAL_DECISION_STALE',
      });
    const proposal = snapshot.multiVehicleSplitSimulation?.proposals.find(
      (p) => p.proposalId === identity.proposalId,
    );
    if (!proposal || proposal.parentOrderId !== context.sourceOrderId)
      throw new NotFoundException({
        code: 'MULTI_VEHICLE_APPROVAL_PROPOSAL_NOT_FOUND',
      });
    MultiVehicleSplitProposalSchema.parse(proposal);
    const live = () => {
      if (
        Date.parse(proposal.snapshotAt) > Date.now() ||
        Date.parse(proposal.expiresAt) <= Date.now()
      )
        throw new ConflictException({
          code: 'MULTI_VEHICLE_APPROVAL_PROPOSAL_EXPIRED',
        });
    };
    live();

    let prepared: Prepared[] = [];
    if (request.action === 'APPROVE') {
      const origins = {
        order: process.env.ORDER_SERVICE_URL!,
        fleet: process.env.FLEET_SERVICE_URL!,
        location: process.env.LOCATION_SERVICE_URL!,
        routing: process.env.AI_ROUTING_SERVICE_URL!,
      };
      if (
        Object.values(origins).some((v) => !v) ||
        !process.env.INTERNAL_API_KEY
      )
        throw new ServiceUnavailableException({
          code: 'APPROVAL_PREFLIGHT_NOT_CONFIGURED',
        });
      if (
        Object.entries(origins).some(
          ([service, origin]) =>
            target.origins[service as keyof typeof origins] !== origin,
        )
      )
        throw new ServiceUnavailableException({
          code: 'APPROVAL_ORIGIN_BINDING_MISMATCH',
        });
      prepared = await this.prepareAll(proposal);
      const simulation = new AgentMultiVehicleVrpSimulation(
        (sql, parameters) => this.manifests.manager.query(sql, parameters),
        createAgentSimulationHttp({
          origins,
          accessToken: authorization.slice(7),
          internalApiKey: process.env.INTERNAL_API_KEY,
          readTimeoutMs: 3000,
          simulationTimeoutMs: 10000,
        }),
      );
      const fresh = await simulation.simulate(
        proposal.parentOrderId,
        unitsOf(proposal),
        proposal.evidenceRefs[0],
      );
      if (fresh.status === 'UNAVAILABLE')
        throw new ServiceUnavailableException({
          code: 'APPROVAL_ROUTING_UNAVAILABLE',
        });
      if (!fresh.proposals.some((p) => sameAssignment(p, proposal)))
        throw new ConflictException({ code: 'APPROVAL_ROUTE_MISMATCH' });
      live();
      const checked = await this.prepareAll(proposal);
      if (
        checked.some(
          (c, i) => c.businessFingerprint !== prepared[i].businessFingerprint,
        )
      )
        throw new ConflictException({
          code: 'APPROVAL_BUSINESS_STATE_CHANGED',
        });
      prepared = checked;
    }

    const preflightCompletedAt = Date.now();
    const created: Manifest[] = [];
    const receipt = await receipts.decideMultiVehicle(
      {
        identity,
        request,
        actorId,
        caseId: context.decision.caseId,
        decisionFingerprint: context.decisionFingerprint,
      },
      async (manager) => {
        for (const [index, part] of proposal.splitParts.entries()) {
          const manifest = await prepared[index].persist(
            manager,
            routeOf(proposal, part),
            async () => {
              live();
              if (index > 0) return;
              const current = await this.context(request.decisionId);
              if (
                !current?.current ||
                current.decisionFingerprint !== context.decisionFingerprint ||
                current.decision.caseId !== context.decision.caseId ||
                current.decision.runId !== context.decision.runId
              )
                throw new ConflictException({
                  code: 'APPROVAL_DECISION_STALE',
                });
              if (Date.now() - preflightCompletedAt > 5000)
                throw new ConflictException({
                  code: 'APPROVAL_PREFLIGHT_STALE',
                });
            },
          );
          created.push(manifest);
        }
        return created.map((m) => m.id);
      },
      async () => {
        live();
        const latest = await this.context(request.decisionId);
        live();
        if (
          !latest?.current ||
          latest.decisionFingerprint !== context.decisionFingerprint
        )
          throw new ConflictException({ code: 'APPROVAL_DECISION_STALE' });
      },
    );
    for (const [index, manifest] of created.entries()) {
      try {
        prepared[index].notify(manifest);
      } catch {
        this.logger.warn(
          'MULTI_VEHICLE_APPROVAL_COMMITTED_NOTIFICATION_FAILED',
        );
      }
    }
    return receipt;
  }
}
