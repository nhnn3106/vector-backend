import { z } from 'zod';

export const GEMINI_SMOKE_ENDPOINT =
  'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions' as const;
export const GEMINI_SMOKE_MODEL = 'gemini-3.5-flash-lite' as const;

/** Configuration only: synthetic provenance must be enforced at the HTTP boundary.
 * This contract grants neither production admission nor a ZDR guarantee.
 * Credentials are deliberately excluded from configuration and diagnostics.
 */
export const GeminiSmokeConfigurationSchema = z.strictObject({
  provider: z.literal('gemini'),
  endpoint: z.literal(GEMINI_SMOKE_ENDPOINT),
  model: z.literal(GEMINI_SMOKE_MODEL),
  dataPolicy: z.literal('SYNTHETIC_ONLY'),
  executionScope: z.literal('PROVIDER_ONLY_SMOKE'),
  maxCompletionTokens: z.number().int().min(128).max(2048),
  timeoutMs: z.number().int().min(1).max(20000),
});

export type GeminiSmokeConfiguration = Readonly<
  z.infer<typeof GeminiSmokeConfigurationSchema>
>;
