import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { verifyWebhookSignature } from '@hooklens/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const apiRoot = resolve(import.meta.dirname, '..');

const SECRET = 'dGVzdC1vbmx5LXNpZ25pbmctc2VjcmV0';

interface ReceivedRequest {
  method: string | undefined;
  path: string | undefined;
  headers: IncomingHttpHeaders;
  body: string;
}

let received: ReceivedRequest[];
let baseUrl: string;
let reply: { status: number; body: object; location?: string; hang?: boolean };

const server = createServer((request, response) => {
  const chunks: Buffer[] = [];
  request.on('data', (chunk: Buffer) => chunks.push(chunk));
  request.on('end', () => {
    received.push({
      method: request.method,
      path: request.url,
      headers: request.headers,
      body: Buffer.concat(chunks).toString('utf8'),
    });
    if (reply.hang === true) return;
    response.writeHead(reply.status, {
      'content-type': 'application/json',
      ...(reply.location === undefined ? {} : { location: reply.location }),
    });
    response.end(JSON.stringify(reply.body));
  });
});

// Spawned without the server's env on purpose: an external producer has none of it.
function runCli(args: string[]) {
  return execFileAsync(process.execPath, ['--import', 'tsx', 'scripts/cli.ts', ...args], {
    cwd: apiRoot,
    env: { PATH: process.env.PATH },
    timeout: 10_000,
  });
}

describe('webhook sender cli', () => {
  beforeEach(async () => {
    received = [];
    reply = { status: 202, body: { eventId: 'event-1', deliveryId: 'delivery-1' } };
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('stub server has no port');
    }
    baseUrl = `http://127.0.0.1:${String(address.port)}`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    server.close();
    await once(server, 'close');
  });

  it('posts the payload byte for byte with a signature the server accepts', async () => {
    // The odd spacing is deliberate: re-serialising the JSON would change the bytes.
    const data = '{ "amount": 100,  "currency": "EUR" }';

    await runCli([
      '--url',
      `${baseUrl}/ingest/test-token`,
      '--secret',
      SECRET,
      '--event',
      'payment.succeeded',
      '--data',
      data,
    ]);

    expect(received).toHaveLength(1);
    const [request] = received;
    expect(request?.method).toBe('POST');
    expect(request?.path).toBe('/ingest/test-token');
    expect(request?.body).toBe(data);
    expect(request?.headers['x-hooklens-event']).toBe('payment.succeeded');

    const signature = request?.headers['x-hooklens-signature'];
    const verification = verifyWebhookSignature({
      secret: SECRET,
      header: typeof signature === 'string' ? signature : '',
      rawBody: request?.body ?? '',
    });
    expect(verification.ok).toBe(true);
  });

  function send(extraArgs: string[] = []) {
    return runCli([
      '--url',
      `${baseUrl}/ingest/test-token`,
      '--secret',
      SECRET,
      '--event',
      'payment.succeeded',
      '--data',
      '{}',
      ...extraArgs,
    ]);
  }

  it('prints the status and response body when accepted', async () => {
    const { stdout } = await send();

    expect(stdout).toContain('202');
    expect(stdout).toContain('event-1');
    expect(stdout).toContain('delivery-1');
  });

  it('exits non-zero and reports the reason on stderr when rejected', async () => {
    reply = { status: 401, body: { error: { code: 'INVALID_SIGNATURE' } } };

    await expect(send()).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringMatching(/401[\s\S]*INVALID_SIGNATURE/) as string,
    });
  });

  it('exits 2 without sending anything when the data is not JSON', async () => {
    await expect(
      runCli(['--url', baseUrl, '--secret', SECRET, '--event', 'e', '--data', 'oops']),
    ).rejects.toMatchObject({
      code: 2,
      stderr: expect.stringContaining('must be valid JSON') as string,
    });
    expect(received).toHaveLength(0);
  });

  it('accepts falsy JSON such as 0', async () => {
    await runCli(['--url', baseUrl, '--secret', SECRET, '--event', 'e', '--data', '0']);

    expect(received[0]?.body).toBe('0');
  });

  it('reports an unreachable server without a stack trace', async () => {
    // Port 9 is on fetch's blocked list, so this fails without touching the network.
    await expect(
      runCli(['--url', 'http://127.0.0.1:9', '--secret', SECRET, '--event', 'e', '--data', '{}']),
    ).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringMatching(/^No response from server: fetch failed/) as string,
    });
  });

  function sentKey(): string {
    const key = received[0]?.headers['idempotency-key'];
    if (typeof key !== 'string' || key.length === 0) {
      throw new Error('no Idempotency-Key header was sent');
    }
    return key;
  }

  it('sends the idempotency key it was given', async () => {
    await send(['--idempotency-key', 'order-42']);

    expect(sentKey()).toBe('order-42');
  });

  it('generates a new key for each run without one, and prints it', async () => {
    const first = await send();
    const firstKey = sentKey();
    received = [];
    await send();

    expect(sentKey()).not.toBe(firstKey);
    expect(first.stdout).toContain(firstKey);
  });

  it('prints the generated key when the send fails, so it can be reused', async () => {
    reply = { status: 500, body: { error: { code: 'INTERNAL' } } };

    const failure = await send().then(
      () => {
        throw new Error('expected the CLI to fail');
      },
      (error: unknown) => error as { stderr: string },
    );

    expect(failure.stderr).toContain(sentKey());
  });

  it('never prints the signing secret', async () => {
    const { stdout, stderr } = await send();

    expect(stdout + stderr).not.toContain(SECRET);
  });

  it('prints the key when the server cannot be reached', async () => {
    await expect(
      send(['--url', 'http://127.0.0.1:9', '--idempotency-key', 'order-42']),
    ).rejects.toMatchObject({ stderr: expect.stringContaining('order-42') as string });
  });

  it('refuses a blank idempotency key instead of sending without protection', async () => {
    await expect(send(['--idempotency-key', ' '])).rejects.toMatchObject({ code: 2 });
    expect(received).toHaveLength(0);
  });

  it('treats a redirect as a failure and does not follow it', async () => {
    reply = { status: 302, body: {}, location: `${baseUrl}/login` };

    await expect(send()).rejects.toMatchObject({ code: 1 });
    expect(received).toHaveLength(1);
  });

  it('gives up on a server that never answers and prints the key', async () => {
    reply = { status: 202, body: {}, hang: true };

    await expect(send(['--idempotency-key', 'order-42'])).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringMatching(/timeout[\s\S]*order-42/) as string,
    });
  }, 15_000);

  // Built at runtime so the fake credentials are not a literal that secretlint flags.
  const urlWithCredentials = new URL('http://127.0.0.1:9/ingest/token');
  urlWithCredentials.username = 'user';
  urlWithCredentials.password = 'fake-password';

  it.each([
    ['a non-ASCII event', ['--event', 'payment→done']],
    ['a blank event', ['--event', ' ']],
    ['a URL with credentials', ['--url', urlWithCredentials.href]],
  ])('rejects %s as bad usage', async (_name, args) => {
    await expect(send(args)).rejects.toMatchObject({
      code: 2,
      stderr: expect.not.stringContaining('fake-password') as string,
    });
    expect(received).toHaveLength(0);
  });
});
