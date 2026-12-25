import { z } from 'zod';
import { httpUrlSchema } from './sources.js';

export const deliveryStatusSchema = z.enum([
  'pending',
  'delivering',
  'retrying',
  'delivered',
  'failed',
]);
export type DeliveryStatus = z.infer<typeof deliveryStatusSchema>;

export const eventIdSchema = z.uuid();

export const deliveryAttemptSchema = z.object({
  id: z.uuid(),
  attemptNumber: z.number().int().positive(),
  statusCode: z.number().int().nullable(),
  error: z.string().nullable(),
  durationMs: z.number().int().nonnegative().nullable(),
  responseSnippet: z.string().nullable(),
  requestedAt: z.iso.datetime(),
  completedAt: z.iso.datetime().nullable(),
});
export type DeliveryAttempt = z.infer<typeof deliveryAttemptSchema>;

export const deliveryDetailSchema = z.object({
  id: z.uuid(),
  status: deliveryStatusSchema,
  destinationUrl: httpUrlSchema,
  attemptCount: z.number().int().nonnegative(),
  maxAttempts: z.number().int().positive(),
  nextAttemptAt: z.iso.datetime().nullable(),
  lastError: z.string().nullable(),
  replayOfDeliveryId: z.uuid().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  attempts: z.array(deliveryAttemptSchema),
});
export type DeliveryDetail = z.infer<typeof deliveryDetailSchema>;

export const eventListItemSchema = z.object({
  id: eventIdSchema,
  sourceId: z.uuid(),
  sourceName: z.string(),
  eventType: z.string(),
  status: deliveryStatusSchema,
  receivedAt: z.iso.datetime(),
  sizeBytes: z.number().int().nonnegative(),
  attemptCount: z.number().int().nonnegative(),
  deliveryId: z.uuid(),
});
export type EventListItem = z.infer<typeof eventListItemSchema>;

export const eventDetailSchema = eventListItemSchema.extend({
  idempotencyKey: z.string().nullable(),
  headers: z.record(z.string(), z.string()),
  payload: z.unknown(),
  rawBody: z.string(),
  deliveries: z.array(deliveryDetailSchema),
});
export type EventDetail = z.infer<typeof eventDetailSchema>;

export const eventListQuerySchema = z.object({
  sourceId: z.uuid().optional(),
  status: deliveryStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  cursor: z
    .string()
    .min(1)
    .max(512)
    .regex(/^[A-Za-z0-9_-]+$/)
    .optional(),
});
export type EventListQuery = z.infer<typeof eventListQuerySchema>;

export const eventCursorSchema = z
  .object({
    receivedAt: z.iso.datetime(),
    id: z.uuid(),
  })
  .strict();
export type EventCursor = z.infer<typeof eventCursorSchema>;

export const eventListResponseSchema = z.object({
  events: z.array(eventListItemSchema),
  nextCursor: z.string().nullable(),
});
export type EventListResponse = z.infer<typeof eventListResponseSchema>;

export const eventDetailResponseSchema = z.object({ event: eventDetailSchema });
export type EventDetailResponse = z.infer<typeof eventDetailResponseSchema>;

export const replayResponseSchema = z.object({
  eventId: z.uuid(),
  deliveryId: z.uuid(),
});
export type ReplayResponse = z.infer<typeof replayResponseSchema>;

export const deliveryStatusCountsSchema = z.object({
  pending: z.number().int().nonnegative(),
  delivering: z.number().int().nonnegative(),
  retrying: z.number().int().nonnegative(),
  delivered: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
});
export type DeliveryStatusCounts = z.infer<typeof deliveryStatusCountsSchema>;

export const overviewSchema = z.object({
  totalEvents: z.number().int().nonnegative(),
  counts: deliveryStatusCountsSchema,
  recentEvents: z.array(eventListItemSchema),
});
export type Overview = z.infer<typeof overviewSchema>;
