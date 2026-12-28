import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { type SSEStreamingApi, streamSSE } from 'hono/streaming';
import { SESSION_COOKIE_NAME } from '../auth/cookies.js';
import { requireAuth } from '../auth/middleware.js';
import { getSession } from '../auth/service.js';
import { listSources } from '../sources/service.js';
import type { Database } from '@hooklens/db';
import type { ApiEnv, AppEnv } from '../env.js';
import type { RealtimeHub } from './service.js';

interface StreamRouteDeps {
  db: Database;
  env: ApiEnv;
  realtimeHub: RealtimeHub;
}

export function createStreamRoutes({ db, env, realtimeHub }: StreamRouteDeps) {
  const routes = new Hono<AppEnv>();

  routes.use('*', requireAuth(db));

  routes.get('', async (c) => {
    const sources = await listSources(db, c.var.session.user.id);
    const sourceIds = new Set(sources.map((source) => source.id));

    const sessionToken = getCookie(c, SESSION_COOKIE_NAME) ?? '';

    return streamSSE(c, async (stream: SSEStreamingApi) => {
      const unsubscribe = realtimeHub.subscribe(sourceIds, (message) => {
        void stream.writeSSE({
          event: message.type,
          data: JSON.stringify(message),
        });
      });

      try {
        stream.onAbort(unsubscribe);
        while (!stream.aborted) {
          // Not awaited: a client that stops reading would stall the session check below.
          void stream.write(': heartbeat\n\n');
          await stream.sleep(env.SSE_HEARTBEAT_MS);
          // requireAuth ran only at connect; stop after logout or session expiry.
          if ((await getSession(db, sessionToken)) === null) break;
        }
      } catch (error) {
        // Handled here: Hono would otherwise send the raw error message to the client.
        const reason = error instanceof Error ? error.message : 'unknown error';
        console.error(`[realtime] stream failed: ${reason}`);
      } finally {
        unsubscribe();
      }
    });
  });

  return routes;
}
