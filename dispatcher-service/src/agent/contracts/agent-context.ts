import { z } from 'zod';
import {
  AgentRecommendationSchema,
  AgentRunSnapshotSchema,
  type AgentRunSnapshot,
  CaseReferenceSchema,
  OrderReferenceSchema,
  CandidateReferenceSchema,
  OptionReferenceSchema,
  EvidenceReferenceSchema,
  ToolCallSchema,
  ToolResultSchema,
  UtcTimestampSchema,
  uniqueArray,
} from './agent.schemas';

const ReferencesSchema = z
  .strictObject({
    caseRef: CaseReferenceSchema,
    orderRefs: uniqueArray(OrderReferenceSchema, 100),
    candidateRefs: uniqueArray(CandidateReferenceSchema, 100),
    optionRefs: uniqueArray(OptionReferenceSchema, 3),
    feasibleOptionRefs: uniqueArray(OptionReferenceSchema, 3),
    evidenceRefs: uniqueArray(EvidenceReferenceSchema, 100),
  })
  .refine(
    (refs) =>
      refs.feasibleOptionRefs.every((ref) => refs.optionRefs.includes(ref)),
    'Feasible references must be issued options',
  );

/** Structural parsing never grants authority; only the server factory mints live contexts. */
export const AgentExecutionContextSchema = z.strictObject({
  run: AgentRunSnapshotSchema,
  references: ReferencesSchema,
});
const contexts = new WeakSet<object>();
export interface AgentExecutionContext {
  readonly run: Readonly<AgentRunSnapshot>;
  readonly references: {
    readonly caseRef: string;
    readonly orderRefs: readonly string[];
    readonly candidateRefs: readonly string[];
    readonly optionRefs: readonly string[];
    readonly feasibleOptionRefs: readonly string[];
    readonly evidenceRefs: readonly string[];
  };
}

/**
 * Call only with authenticated repository state and server-issued aliases, never request/model data.
 * This factory validates a snapshot, not current PostgreSQL ownership. Persistence must fence every write.
 */
export function createAgentExecutionContext(
  trustedState: z.input<typeof AgentExecutionContextSchema>,
  now: string,
): AgentExecutionContext {
  const parsed = AgentExecutionContextSchema.parse(trustedState);
  const references = Object.freeze({
    ...parsed.references,
    orderRefs: Object.freeze([...parsed.references.orderRefs]),
    candidateRefs: Object.freeze([...parsed.references.candidateRefs]),
    optionRefs: Object.freeze([...parsed.references.optionRefs]),
    feasibleOptionRefs: Object.freeze([
      ...parsed.references.feasibleOptionRefs,
    ]),
    evidenceRefs: Object.freeze([...parsed.references.evidenceRefs]),
  });
  const context = Object.freeze({
    run: Object.freeze({ ...parsed.run }),
    references,
  });
  contexts.add(context);
  assertExecutionAuthority(context, now);
  return context;
}

export function assertExecutionAuthority(
  context: AgentExecutionContext,
  nowInput: string,
): void {
  if (!contexts.has(context)) throw new Error('UNTRUSTED_EXECUTION_CONTEXT');
  const now = Date.parse(UtcTimestampSchema.parse(nowInput));
  if (
    context.run.status !== 'RUNNING' ||
    !context.run.leaseToken ||
    !context.run.leaseOwner
  )
    throw new Error('RUN_NOT_ACTIVE');
  if (now < Date.parse(context.run.executionStartedAt!))
    throw new Error('INVALID_EXECUTION_CLOCK');
  if (now >= Date.parse(context.run.runDeadlineAt!))
    throw new Error('RUN_DEADLINE_EXCEEDED');
  if (now >= Date.parse(context.run.leaseExpiresAt!))
    throw new Error('LEASE_LOST');
}

function authorizeReferences(
  context: AgentExecutionContext,
  value: unknown,
): void {
  if (Array.isArray(value)) {
    value.forEach((item) => authorizeReferences(context, item));
  } else if (value !== null && typeof value === 'object') {
    for (const [key, data] of Object.entries(value)) {
      const allowlists: Record<string, readonly string[]> = {
        orderRef: context.references.orderRefs,
        orderRefs: context.references.orderRefs,
        candidateRef: context.references.candidateRefs,
        candidateRefs: context.references.candidateRefs,
        optionRef: context.references.optionRefs,
        recommendedOptionRef: context.references.optionRefs,
        evidenceRefs: context.references.evidenceRefs,
      };
      if (key === 'caseRef' && data !== context.references.caseRef)
        throw new Error('CASE_SCOPE_MISMATCH');
      const allowed = allowlists[key];
      if (
        allowed &&
        data !== null &&
        (Array.isArray(data) ? data : [data]).some(
          (ref) => typeof ref !== 'string' || !allowed.includes(ref),
        )
      )
        throw new Error('UNKNOWN_REFERENCE');
      authorizeReferences(context, data);
    }
  }
}

export function authorizeToolCall(
  context: AgentExecutionContext,
  input: unknown,
  now: string,
) {
  assertExecutionAuthority(context, now);
  const call = ToolCallSchema.parse(input);
  authorizeReferences(context, call);
  return call;
}

export function authorizeToolResult(
  context: AgentExecutionContext,
  callInput: unknown,
  input: unknown,
  now: string,
) {
  const call = authorizeToolCall(context, callInput, now);
  const result = ToolResultSchema.parse(input);
  const toolName =
    result.status === 'ERROR' ? result.toolName : result.data.toolName;
  if (toolName !== call.toolName) throw new Error('TOOL_RESULT_MISMATCH');
  authorizeReferences(context, result);
  if (
    result.status === 'OK' &&
    call.toolName === 'get_order_context' &&
    result.data.toolName === 'get_order_context'
  ) {
    const returned = result.data.orders.map((order) => order.orderRef);
    if (
      new Set(returned).size !== returned.length ||
      returned.length !== call.arguments.orderRefs.length ||
      returned.some((ref) => !call.arguments.orderRefs.includes(ref))
    )
      throw new Error('INCOMPLETE_TOOL_RESULT');
  }
  return result;
}

export function authorizeRecommendation(
  context: AgentExecutionContext,
  input: unknown,
  now: string,
) {
  assertExecutionAuthority(context, now);
  const output = AgentRecommendationSchema.parse(input);
  authorizeReferences(context, output);
  if (
    output.recommendedOptionRef !== null &&
    !context.references.feasibleOptionRefs.includes(output.recommendedOptionRef)
  )
    throw new Error('OPTION_NOT_FEASIBLE');
  return output;
}
