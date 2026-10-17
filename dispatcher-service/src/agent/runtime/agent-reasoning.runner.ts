import { createHash } from 'node:crypto';
import {
  DispatchReasoningInputSchema,
  type DispatchReasoningInput,
  type DispatchReasoningResult,
  validateReasoningRecommendation,
} from '../contracts/dispatch-reasoning.schemas';
import type { AgentExecutionContext } from '../contracts/agent-context';
import type { AgentModelId } from '../entities/agent-budget.entity';
import type { AgentRunRepository } from '../persistence/agent-run.repository';
import {
  ReasoningProviderError,
  providerForModel,
  type ReasoningProvider,
} from './agent-reasoning.provider';

export class AgentReasoningRunner {
  constructor(
    private readonly runs: Pick<
      AgentRunRepository,
      'admitModelAttempt' | 'finishModelAttempt'
    >,
    private readonly provider: ReasoningProvider,
    private readonly model: AgentModelId,
    private readonly timeoutMs: number,
    private readonly clock: () => string = () => new Date().toISOString(),
    private readonly wait: (ms: number) => Promise<void> = (ms) =>
      new Promise((resolve) => setTimeout(resolve, ms)),
  ) {}
  async rank(
    context: AgentExecutionContext,
    rawInput: DispatchReasoningInput,
  ): Promise<DispatchReasoningResult> {
    const unavailable = (code: string): DispatchReasoningResult => ({
      status: 'UNAVAILABLE',
      mode: 'LLM',
      completedAt: this.clock(),
      code,
    });
    let input: DispatchReasoningInput;
    try {
      input = DispatchReasoningInputSchema.parse(rawInput);
    } catch {
      return unavailable('REASONING_INPUT_INVALID');
    }
    const fingerprint = createHash('sha256')
      .update(JSON.stringify(input))
      .digest('hex');
    for (let call = 0; call < 2; call++) {
      const remaining =
        Math.min(
          Date.parse(input.expiresAt),
          Date.parse(context.run.runDeadlineAt!),
        ) -
        Date.parse(this.clock()) -
        5000;
      if (
        remaining <= 0 ||
        Date.parse(this.clock()) < Date.parse(input.snapshotAt)
      )
        return unavailable('REASONING_PROPOSAL_EXPIRED');
      let admission: Awaited<
        ReturnType<AgentRunRepository['admitModelAttempt']>
      >;
      try {
        admission = await this.runs.admitModelAttempt(
          context,
          this.model,
          providerForModel(this.model),
          fingerprint,
          {
            schemaVersion: 1,
            caseRef: input.caseRef,
            projections: [],
            options: input.options,
          },
        );
      } catch (error) {
        return unavailable(
          error instanceof Error && /^[A-Z][A-Z_]{0,79}$/.test(error.message)
            ? error.message
            : 'MODEL_ADMISSION_UNAVAILABLE',
        );
      }
      let failure: ReasoningProviderError;
      try {
        const reply = await this.provider.complete(
          input,
          Math.min(this.timeoutMs, remaining),
        );
        let recommendation;
        try {
          recommendation = validateReasoningRecommendation(
            reply.content,
            input,
            this.clock(),
          );
        } catch {
          throw new ReasoningProviderError(
            'REASONING_RESPONSE_INVALID',
            false,
            reply.httpStatus,
          );
        }
        await this.runs.finishModelAttempt(admission.attemptId, {
          status: 'COMPLETED',
          code: null,
          httpStatus: reply.httpStatus,
          latencyMs: reply.latencyMs,
        });
        return {
          status: 'SUCCEEDED',
          mode: 'LLM',
          completedAt: this.clock(),
          recommendation,
        };
      } catch (error) {
        failure =
          error instanceof ReasoningProviderError
            ? error
            : new ReasoningProviderError('MODEL_ACCOUNTING_UNAVAILABLE', false);
        try {
          await this.runs.finishModelAttempt(admission.attemptId, {
            status:
              failure.code === 'MODEL_TIMEOUT' ? 'TIMED_OUT' : 'PROVIDER_ERROR',
            code: failure.code,
            httpStatus: failure.httpStatus,
            latencyMs: null,
          });
        } catch {
          return unavailable('MODEL_ACCOUNTING_UNAVAILABLE');
        }
      }
      if (!failure.retryable || call === 1) return unavailable(failure.code);
      // Respect the existing singleton admission pace; stop rather than outlive TTL/lease.
      if (
        admission.retryAfterMs + 5000 >=
        Math.min(
          Date.parse(input.expiresAt),
          Date.parse(context.run.runDeadlineAt!),
        ) -
          Date.parse(this.clock())
      )
        return unavailable(failure.code);
      await this.wait(admission.retryAfterMs);
    }
    return unavailable('REASONING_UNAVAILABLE');
  }
}
