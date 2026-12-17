import { z } from 'zod';

export const sourceIdSchema = z.uuid();
export const httpUrlSchema = z
  .url()
  .max(2048)
  .refine(
    (val) => {
      try {
        const protocol = new URL(val).protocol;
        return protocol === 'http:' || protocol === 'https:';
      } catch {
        return false;
      }
    },
    { error: 'URL must use http:// or https://' },
  );

export const sourceSummarySchema = z.object({
  id: sourceIdSchema,
  name: z.string(),
  destinationUrl: httpUrlSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type SourceSummary = z.infer<typeof sourceSummarySchema>;

export const sourceDetailSchema = sourceSummarySchema.extend({
  ingestToken: z.string().regex(/^[A-Za-z0-9_-]{32}$/),
  signingSecret: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});
export type SourceDetail = z.infer<typeof sourceDetailSchema>;

export const createSourceInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  destinationUrl: httpUrlSchema,
});
export type CreateSourceInput = z.infer<typeof createSourceInputSchema>;

export const updateSourceInputSchema = createSourceInputSchema
  .partial()
  .refine((value) => value.name !== undefined || value.destinationUrl !== undefined, {
    error: 'At least one of name or destinationUrl is required',
  });
export type UpdateSourceInput = z.infer<typeof updateSourceInputSchema>;
