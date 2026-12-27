import { z } from 'zod';
import { deliveryStatusSchema } from './events.js';

export const REALTIME_CHANNEL = 'hooklens:realtime';

export const realtimeMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('event.created'),
    sourceId: z.uuid(),
    eventId: z.uuid(),
    deliveryId: z.uuid(),
    eventType: z.string(),
    status: z.literal('pending'),
    receivedAt: z.iso.datetime(),
    sizeBytes: z.number().int().nonnegative(),
  }),
  z.object({
    type: z.literal('delivery.updated'),
    sourceId: z.uuid(),
    eventId: z.uuid(),
    deliveryId: z.uuid(),
    status: deliveryStatusSchema,
    attemptCount: z.number().int().nonnegative(),
    nextAttemptAt: z.iso.datetime().nullable(),
    updatedAt: z.iso.datetime(),
  }),
]);

export type RealtimeMessage = z.infer<typeof realtimeMessageSchema>;
