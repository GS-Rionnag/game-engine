import { z } from "zod";

export const ProviderErrorKind = z.enum([
  "not-installed",
  "not-signed-in",
  "rate-limited",
  "bad-output",
  "exited",
  "cancelled",
  "timeout",
  /** Additive: the provider's API is overloaded (HTTP 529 / 5xx); the caller may back off and retry. */
  "overloaded",
]);
export type ProviderErrorKind = z.infer<typeof ProviderErrorKind>;

export const ProviderErrorShape = z.object({
  kind: ProviderErrorKind,
  message: z.string(),
  detail: z.string().optional(),
  resetsAt: z.number().optional(),
});
export type ProviderErrorShape = z.infer<typeof ProviderErrorShape>;
