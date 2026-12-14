import { z } from 'zod';

/**
 * Shared API contract for the health endpoint.
 * The API produces this shape and any client (web, tests, scripts) can validate it.
 */
export const healthResponseSchema = z.object({
  status: z.literal('ok'),
  service: z.literal('api'),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;
