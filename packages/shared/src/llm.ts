import * as z from 'zod';

export const ProviderKind = z.enum([
  'anthropic',
  'openai',
  'google',
  'openrouter',
  'ollama',
  'openai_compatible',
]);
export type ProviderKind = z.infer<typeof ProviderKind>;

export const Locality = z.enum(['local', 'external']);
export type Locality = z.infer<typeof Locality>;

export const StructuredOutputMode = z.enum(['native_schema', 'tool_call', 'prompted']);
export type StructuredOutputMode = z.infer<typeof StructuredOutputMode>;

export const GenerationSettings = z.object({
  temperature: z.number().min(0).max(2).optional(),
  topP: z.number().min(0).max(1).optional(),
  seed: z.number().int().optional(),
});
export type GenerationSettings = z.infer<typeof GenerationSettings>;

export const PreviewMessages = z.object({
  system: z.string().optional(),
  prompt: z.string(),
});
export type PreviewMessages = z.infer<typeof PreviewMessages>;

export const AwaitingUserReason = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('budget_exceeded'),
    modelConfigId: z.string(),
    estimateMicros: z.number(),
    remainingMicros: z.number(),
  }),
  // a priced model has no monthly budget set, so its spending can't be limited
  z.object({ kind: z.literal('budget_missing'), modelConfigId: z.string() }),
  z.object({
    kind: z.literal('call_cost_limit'),
    modelConfigId: z.string(),
    estimateMicros: z.number(),
    limitMicros: z.number(),
  }),
  z.object({
    kind: z.literal('context_too_large'),
    modelConfigId: z.string(),
    estimatedTokens: z.number(),
    availableTokens: z.number(),
  }),
  z.object({
    kind: z.literal('external_fallback_approval'),
    fromModelConfigId: z.string(),
    toModelConfigId: z.string(),
    // what an approval covers. Missing on a run that was parked before approvals named a revision.
    toModelConfigRevisionId: z.string().optional(),
    preview: PreviewMessages,
  }),
  z.object({ kind: z.literal('permanent_error'), message: z.string() }),
]);
export type AwaitingUserReason = z.infer<typeof AwaitingUserReason>;

export const StepError = z.object({
  message: z.string(),
  kind: z.enum(['transient', 'malformed', 'permanent']),
});
export type StepError = z.infer<typeof StepError>;

export const AiCallError = z.object({
  message: z.string(),
  statusCode: z.number().optional(),
});
export type AiCallError = z.infer<typeof AiCallError>;

// The applicant's contact details, known before the first AI call. Everything here is swapped for a
// placeholder in the text sent to an external model.
export const ContactInfo = z.object({
  name: z.string().optional(),
  emails: z.array(z.string()).optional(),
  phones: z.array(z.string()).optional(),
  addressLines: z.array(z.string()).optional(),
  urls: z.array(z.string()).optional(),
});
export type ContactInfo = z.infer<typeof ContactInfo>;
