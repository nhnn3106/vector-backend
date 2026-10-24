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
import { MultiVehicleSplitProposalSchema } from '../agent/contracts/vrp-proposal.schemas';
import { Manifest } from '../entities/manifest.entity';
import { DispatchService } from './dispatch.service';
import {
  AgentMultiVehicleApprovalIdentitySchema,
  AgentMultiVehicleApprovalRequestSchema,
} from './dto/agent-multi-vehicle-proposal-approval.schemas';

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
    const context = await this.context(request.decisionId);
    if (!context)
      throw new NotFoundException({
        code: 'MULTI_VEHICLE_APPROVAL_REFERENCE_NOT_FOUND',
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
    if (!proposal)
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

    if (request.action === 'REJECT') {
      return {
        action: 'REJECT' as const,
        status: 'REJECTED' as const,
        proposalId: identity.proposalId,
        manifestIds: null,
      };
    }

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
        code: 'MULTI_VEHICLE_APPROVAL_PREFLIGHT_NOT_CONFIGURED',
      });

    const preparations: Array<{
      part: typeof proposal.splitParts[number];
      prepared: Awaited<ReturnType<DispatchService['prepareManualAssignment']>>;
    }> = [];
    for (const part of proposal.splitParts) {
      live();
      preparations.push({
        part,
        prepared: await this.dispatch.prepareManualAssignment(
          proposal.parentOrderId,
          part.vehicleId,
          part.driverId,
          part.shipmentUnitIds,
          true,
        ),
      });
    }

    const manifests: Manifest[] = [];
    await this.manifests.manager.transaction(async (manager) => {
      for (const { prepared } of preparations) {
        live();
        const manifest = await prepared.persist(manager, undefined, async () => {
          live();
        });
        manifests.push(manifest);
      }
    });

    for (const [i, { prepared }] of preparations.entries()) {
      try {
        prepared.notify(manifests[i]);
      } catch {
        this.logger.warn(
          `MULTI_VEHICLE_APPROVAL_NOTIFICATION_FAILED: manifest ${manifests[i].id}`,
        );
      }
    }

    return {
      action: 'APPROVE' as const,
      status: 'OFFERED' as const,
      proposalId: identity.proposalId,
      manifestIds: manifests.map((m) => m.id),
    };
  }
}
