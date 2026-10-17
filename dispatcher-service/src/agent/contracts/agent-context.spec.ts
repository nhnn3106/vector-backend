import {
  type AgentExecutionContext,
  AgentExecutionContextSchema,
  createAgentExecutionContext,
  authorizeToolCall,
  authorizeToolResult,
  authorizeRecommendation,
  assertExecutionAuthority,
} from './agent-context';

const uuid = '11111111-1111-4111-8111-111111111111';
const now = '2026-10-10T00:00:00.000Z';
const state = () => ({
  run: {
    schemaVersion: 1 as const,
    policyVersion: '1',
    runId: uuid,
    caseId: uuid,
    generation: 0,
    trigger: 'PROACTIVE' as const,
    status: 'RUNNING' as const,
    phase: 'VALIDATING' as const,
    outcome: 'NONE' as const,
    reasoningMode: 'DETERMINISTIC' as const,
    infrastructureAttempts: 1,
    modelHttpAttempts: 0,
    toolExecutions: 0,
    leaseVersion: '1',
    leaseOwner: uuid,
    leaseToken: '1',
    leaseExpiresAt: '2026-10-10T00:02:00.000Z',
    heartbeatAt: now,
    createdAt: now,
    executionStartedAt: now,
    runDeadlineAt: '2026-10-10T00:01:30.000Z',
    nextAttemptAt: null,
    finishedAt: null,
    errorCode: null,
  },
  references: {
    caseRef: 'case_one',
    orderRefs: ['order_one'],
    candidateRefs: ['candidate_one'],
    optionRefs: ['option_one', 'option_bad'],
    feasibleOptionRefs: ['option_one'],
    evidenceRefs: ['evidence_one'],
  },
});

describe('Trusted agent context and contextual authorization', () => {
  it('does not grant authority to structurally parsed, copied or serialized contexts', () => {
    const parsed = AgentExecutionContextSchema.parse(state());
    expect(() => assertExecutionAuthority(parsed, now)).toThrow(
      'UNTRUSTED_EXECUTION_CONTEXT',
    );
    const context = createAgentExecutionContext(state(), now);
    expect(() => assertExecutionAuthority({ ...context }, now)).toThrow(
      'UNTRUSTED_EXECUTION_CONTEXT',
    );
    expect(() =>
      assertExecutionAuthority(
        JSON.parse(JSON.stringify(context)) as AgentExecutionContext,
        now,
      ),
    ).toThrow('UNTRUSTED_EXECUTION_CONTEXT');
  });
  it('copies and freezes the server-issued references', () => {
    const input = state();
    const context = createAgentExecutionContext(input, now);
    input.references.orderRefs.push('order_other');
    expect(context.references.orderRefs).toEqual(['order_one']);
    expect(Object.isFrozen(context.run)).toBe(true);
    expect(Object.isFrozen(context.references.orderRefs)).toBe(true);
  });
  it('rejects unknown references and a valid alias from another case', () => {
    const context = createAgentExecutionContext(state(), now);
    expect(() =>
      authorizeToolCall(
        context,
        {
          toolName: 'get_redispatch_case',
          arguments: { caseRef: 'case_other' },
        },
        now,
      ),
    ).toThrow('CASE_SCOPE_MISMATCH');
    expect(() =>
      authorizeToolCall(
        context,
        {
          toolName: 'get_order_context',
          arguments: { caseRef: 'case_one', orderRefs: ['order_other'] },
        },
        now,
      ),
    ).toThrow('UNKNOWN_REFERENCE');
    expect(
      authorizeToolCall(
        context,
        {
          toolName: 'get_order_context',
          arguments: { caseRef: 'case_one', orderRefs: ['order_one'] },
        },
        now,
      ).toolName,
    ).toBe('get_order_context');
  });
  it('enforces lease and deadline with equality considered expired', () => {
    const context = createAgentExecutionContext(state(), now);
    expect(() =>
      assertExecutionAuthority(context, '2026-10-10T00:01:30.000Z'),
    ).toThrow('RUN_DEADLINE_EXCEEDED');
    const short = state();
    short.run.leaseExpiresAt = '2026-10-10T00:00:10.000Z';
    expect(() =>
      assertExecutionAuthority(
        createAgentExecutionContext(short, now),
        short.run.leaseExpiresAt,
      ),
    ).toThrow('LEASE_LOST');
    expect(() =>
      assertExecutionAuthority(context, '2026-10-09T23:59:59.000Z'),
    ).toThrow('INVALID_EXECUTION_CLOCK');
  });
  it('rejects unknown, infeasible and ungrounded recommendations', () => {
    const context = createAgentExecutionContext(state(), now);
    const output = {
      caseRef: 'case_one',
      evidenceRefs: ['evidence_one'],
      recommendedOptionRef: 'option_one',
      summary: 'Valid choice',
      claims: [{ text: 'Feasible', evidenceRefs: ['evidence_one'] }],
    };
    expect(
      authorizeRecommendation(context, output, now).recommendedOptionRef,
    ).toBe('option_one');
    expect(() =>
      authorizeRecommendation(
        context,
        { ...output, recommendedOptionRef: 'option_unknown' },
        now,
      ),
    ).toThrow('UNKNOWN_REFERENCE');
    expect(() =>
      authorizeRecommendation(
        context,
        { ...output, recommendedOptionRef: 'option_bad' },
        now,
      ),
    ).toThrow('OPTION_NOT_FEASIBLE');
    expect(() =>
      authorizeRecommendation(
        context,
        { ...output, evidenceRefs: ['evidence_unknown'] },
        now,
      ),
    ).toThrow();
    expect(
      authorizeRecommendation(
        context,
        { ...output, recommendedOptionRef: null },
        now,
      ).recommendedOptionRef,
    ).toBeNull();
  });
  it('does not permit OK to omit a requested order or mismatch the requested tool', () => {
    const context = createAgentExecutionContext(state(), now);
    const call = {
      toolName: 'get_order_context',
      arguments: { caseRef: 'case_one', orderRefs: ['order_one'] },
    };
    const result = {
      schemaVersion: 1,
      toolCallId: uuid,
      status: 'OK',
      evidenceRefs: [],
      data: {
        toolName: 'get_order_context',
        caseRef: 'case_one',
        orders: [],
        checks: [],
      },
    };
    expect(() => authorizeToolResult(context, call, result, now)).toThrow(
      'INCOMPLETE_TOOL_RESULT',
    );
    expect(() =>
      authorizeToolResult(
        context,
        { toolName: 'get_redispatch_case', arguments: { caseRef: 'case_one' } },
        result,
        now,
      ),
    ).toThrow('TOOL_RESULT_MISMATCH');
  });
});
