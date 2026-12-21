import { z } from 'zod';

export const DELIVERY_QUEUE_NAME = 'deliveries';
export const DELIVERY_JOB_NAME = 'deliver';

export const deliveryJobDataSchema = z.object({
  deliveryId: z.uuid(),
});

export type DeliveryJobData = z.infer<typeof deliveryJobDataSchema>;
