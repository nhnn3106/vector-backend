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
import { AgentVrpSimulation } from '../agent/runtime/agent-vrp.simulation';
import { createAgentSimulationHttp } from '../agent/runtime/agent-simulation.http';
import { VrpProposalSchema } from '../agent/contracts/vrp-proposal.schemas';
import { Manifest } from '../entities/manifest.entity';
import { DispatchService } from './dispatch.service';
import { AgentApprovalReceiptRepository } from './agent-approval-receipt.repository';
import {
  AgentProposalApprovalIdentitySchema,
  AgentProposalApprovalRequestSchema,
} from './dto/agent-proposal-approval.schemas';

@Injectable()
export class AgentApprovalService {
  private readonly logger = new Logger(AgentApprovalService.name);
  constructor(
    @InjectRepository(Manifest)
    private readonly manifests: Repository<Manifest>,
    private readonly dispatch: DispatchService,
    private readonly agent: AgentHostService,
  ) {}

  async read(proposalId: string, decisionId: unknown, actorId: string) {
    const identity =
      AgentProposalApprovalIdentitySchema.shape.proposalId.safeParse(
        proposalId,
      );
    const decision =
      AgentProposalApprovalRequestSchema.shape.decisionId.safeParse(decisionId);
    if (!identity.success || !decision.success)
      throw new BadRequestException('INVALID_APPROVAL_REFERENCE');
    try {
      return await new AgentApprovalReceiptRepository(
        this.manifests.manager,
      ).read(identity.data, decision.data, actorId);
    } catch {
      throw new ServiceUnavailableException({
        code: 'APPROVAL_READBACK_UNAVAILABLE',
      });
    }
  }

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
      // Another identical request may commit while this request is doing HTTP
      // preflight. Recover that durable result instead of returning a stale error.
      if (
        AgentProposalApprovalIdentitySchema.safeParse({
          proposalId,
          idempotencyKey: key,
        }).success &&
        AgentProposalApprovalRequestSchema.safeParse(body).success
      ) {
        try {
          const replay = await new AgentApprovalReceiptRepository(
            this.manifests.manager,
          ).replay({ proposalId, idempotencyKey: key }, body, actorId);
          if (replay) return replay;
        } catch {
          /* Preserve the original sanitized domain/dependency error. */
        }
      }
      if (error instanceof HttpException) throw error;
      this.logger.warn('APPROVAL_DEPENDENCY_OR_STORAGE_UNAVAILABLE');
      throw new ServiceUnavailableException({
        code: 'APPROVAL_DEPENDENCY_OR_STORAGE_UNAVAILABLE',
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
    const identityResult = AgentProposalApprovalIdentitySchema.safeParse({
      proposalId,
      idempotencyKey: key,
    });
    const requestResult = AgentProposalApprovalRequestSchema.safeParse(body);
    if (!identityResult.success || !requestResult.success)
      throw new BadRequestException({ code: 'APPROVAL_REQUEST_INVALID' });
    const identity = identityResult.data,
      request = requestResult.data;
    const receipts = new AgentApprovalReceiptRepository(this.manifests.manager);
    const replay = await receipts.replay(identity, request, actorId);
    if (replay) return replay;
    const context = await this.context(request.decisionId);
    if (!context)
      throw new NotFoundException({ code: 'APPROVAL_REFERENCE_NOT_FOUND' });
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
    const sourceManifestId = context.sourceManifestId;
    if (context.caseKind !== 'REDISPATCH_EXHAUSTED' || !sourceManifestId)
      throw new NotFoundException({ code: 'APPROVAL_REFERENCE_NOT_FOUND' });
    if (
      !context.current ||
      context.decision.decisionId !== request.decisionId ||
      snapshot.kind !== 'ADVISORY'
    )
      throw new ConflictException({ code: 'APPROVAL_DECISION_STALE' });
    const proposal = snapshot.vrpSimulation?.proposals.find(
      (p) => p.proposalId === identity.proposalId,
    );
    if (!proposal)
      throw new NotFoundException({ code: 'APPROVAL_PROPOSAL_NOT_FOUND' });
    VrpProposalSchema.parse(proposal);
    const live = () => {
      if (
        Date.parse(proposal.snapshotAt) > Date.now() ||
        Date.parse(proposal.expiresAt) <= Date.now()
      )
        throw new ConflictException({ code: 'APPROVAL_PROPOSAL_EXPIRED' });
    };
    live();
    let prepared:
      | Awaited<ReturnType<DispatchService['prepareManualAssignment']>>
      | undefined;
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
      prepared = await this.dispatch.prepareManualAssignment(
        proposal.parentOrderId,
        proposal.vehicleId,
        proposal.driverId,
        proposal.shipmentUnitIds,
        true,
      );
      const simulation = new AgentVrpSimulation(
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
        sourceManifestId,
        proposal.parentOrderId,
        proposal.evidenceRefs[0],
      );
      if (fresh.status === 'UNAVAILABLE')
        throw new ServiceUnavailableException({
          code: 'APPROVAL_ROUTING_UNAVAILABLE',
        });
      const match = fresh.proposals.find(
        (p) => p.proposalId === proposal.proposalId,
      );
      // The hash binds source, normalized live VRP request and the full native plan.
      if (
        !match ||
        JSON.stringify(match.stops) !== JSON.stringify(proposal.stops) ||
        match.driverId !== proposal.driverId ||
        match.vehicleId !== proposal.vehicleId ||
        match.distanceKm !== proposal.distanceKm ||
        match.estimatedMinutes !== proposal.estimatedMinutes ||
        JSON.stringify(match.shipmentUnitIds) !==
          JSON.stringify(proposal.shipmentUnitIds)
      )
        throw new ConflictException({ code: 'APPROVAL_ROUTE_MISMATCH' });
      live();
      const checked = await this.dispatch.prepareManualAssignment(
        proposal.parentOrderId,
        proposal.vehicleId,
        proposal.driverId,
        proposal.shipmentUnitIds,
        true,
      );
      if (checked.businessFingerprint !== prepared.businessFingerprint)
        throw new ConflictException({
          code: 'APPROVAL_BUSINESS_STATE_CHANGED',
        });
      prepared = checked;
    }
    const preflightCompletedAt = Date.now();
    let created: Manifest | undefined;
    const receipt = await receipts.decide(
      {
        identity,
        request,
        actorId,
        caseId: context.decision.caseId,
        decisionFingerprint: context.decisionFingerprint,
      },
      async (manager) => {
        created = await prepared!.persist(manager, proposal, async () => {
          live();
          const current = await this.context(request.decisionId);
          if (
            !current?.current ||
            current.decisionFingerprint !== context.decisionFingerprint ||
            current.decision.caseId !== context.decision.caseId ||
            current.decision.runId !== context.decision.runId
          )
            throw new ConflictException({ code: 'APPROVAL_DECISION_STALE' });
          if (Date.now() - preflightCompletedAt > 5000)
            throw new ConflictException({ code: 'APPROVAL_PREFLIGHT_STALE' });
          const [source] = await manager.query(
            'SELECT status,offer_resolution,driver_id,vehicle_id,excluded_driver_ids,excluded_vehicle_ids FROM public.manifests WHERE id=$1',
            [context.sourceManifestId],
          );
          if (
            source?.status !== 'REJECTED' ||
            source.offer_resolution !== 'RETRY_EXHAUSTED' ||
            source.driver_id === proposal.driverId ||
            source.vehicle_id === proposal.vehicleId ||
            source.excluded_driver_ids?.includes(proposal.driverId) ||
            source.excluded_vehicle_ids?.includes(proposal.vehicleId)
          )
            throw new ConflictException({ code: 'APPROVAL_SOURCE_STALE' });
          const stops = await manager.query(
            "SELECT order_id,shipment_unit_ids FROM public.manifest_stops WHERE manifest_id=$1 AND stop_type='PICKUP'",
            [sourceManifestId],
          );
          const units = [
            ...new Set(
              stops
                .filter((s: any) => s.order_id === proposal.parentOrderId)
                .flatMap((s: any) => s.shipment_unit_ids || []),
            ),
          ].sort();
          if (
            JSON.stringify(units) !==
            JSON.stringify([...proposal.shipmentUnitIds].sort())
          )
            throw new ConflictException({ code: 'APPROVAL_SOURCE_STALE' });
        });
        return created.id;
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
    if (created) {
      try {
        prepared!.notify(created);
      } catch {
        this.logger.warn('APPROVAL_COMMITTED_NOTIFICATION_FAILED');
      }
    }
    return receipt;
  }
}
