import { REALTIME_CHANNEL, realtimeMessageSchema, type RealtimeMessage } from '@hooklens/shared';
import type { Redis } from 'ioredis';

type RealtimeListener = (message: RealtimeMessage) => void;

interface Subscription {
  sourceIds: ReadonlySet<string>;
  listener: RealtimeListener;
}

export interface RealtimeHub {
  subscribe(sourceIds: ReadonlySet<string>, listener: RealtimeListener): () => void;
  publish(message: RealtimeMessage): void;
}

export function createRealTimeHub(): RealtimeHub {
  const subscriptions = new Set<Subscription>();

  return {
    subscribe(sourceIds, listener) {
      const allowed = new Set(sourceIds);
      const subscription = { sourceIds: allowed, listener };

      subscriptions.add(subscription);
      return () => {
        subscriptions.delete(subscription);
      };
    },
    publish(message) {
      for (const subscription of [...subscriptions]) {
        if (!subscription.sourceIds.has(message.sourceId)) continue;

        // One broken listener must not stop delivery to the others.
        try {
          subscription.listener(message);
        } catch (error) {
          const reason = error instanceof Error ? error.message : 'unknown error';
          console.error(`[realtime] listener failed for ${message.type}: ${reason}`);
        }
      }
    },
  };
}

export function parseRealtimeMessage(raw: string): RealtimeMessage | null {
  try {
    const value: unknown = JSON.parse(raw);
    const parsed = realtimeMessageSchema.safeParse(value);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function startRealtimeSubscriber(subscriber: Redis, hub: RealtimeHub): Promise<void> {
  subscriber.on('message', (channel, raw) => {
    if (channel !== REALTIME_CHANNEL) return;

    const message = parseRealtimeMessage(raw);
    if (message === null) return;

    hub.publish(message);
  });

  await subscriber.subscribe(REALTIME_CHANNEL);
}
