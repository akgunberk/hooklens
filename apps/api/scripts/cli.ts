import { signRawBodyHeader } from '@hooklens/shared';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { z } from 'zod';

const REQUEST_TIMEOUT_MS = 5000;

const EXIT_SEND_FAILED = 1;
const EXIT_BAD_USAGE = 2;

function isJson(value: string): boolean {
  try {
    JSON.parse(value);
    return true;
  } catch {
    return false;
  }
}

// Values that end up in HTTP headers: fail here, not inside fetch as a "network" error.
const headerValue = z
  .string()
  .trim()
  .nonempty('must not be blank')
  .regex(/^[\x20-\x7e]*$/, 'must be printable ASCII');

function hasNoCredentials(value: string): boolean {
  if (!URL.canParse(value)) return true; // reported by z.url()
  const { username, password } = new URL(value);
  return username === '' && password === '';
}

const ArgsSchema = z.object({
  url: z.url({ protocol: /^https?$/ }).refine(hasNoCredentials, 'must not contain credentials'),
  secret: z.string().nonempty(),
  event: headerValue,
  data: z.string().refine(isJson, 'must be valid JSON'),
  'idempotency-key': headerValue.optional(),
});

function readArgs() {
  const { values } = parseArgs({
    options: {
      url: { type: 'string' },
      secret: { type: 'string' },
      event: { type: 'string' },
      data: { type: 'string' },
      'idempotency-key': { type: 'string' },
    },
  });
  return ArgsSchema.parse(values);
}

function describeError(error: unknown): string {
  if (error instanceof z.ZodError) return z.prettifyError(error);
  if (!(error instanceof Error)) return 'unknown error';
  // fetch reports "fetch failed" and keeps the real reason in `cause`.
  return error.cause instanceof Error ? `${error.message}: ${error.cause.message}` : error.message;
}

async function main(): Promise<number> {
  let args: z.infer<typeof ArgsSchema>;
  try {
    args = readArgs();
  } catch (error) {
    console.error(`Invalid arguments\n${describeError(error)}`);
    return EXIT_BAD_USAGE;
  }

  const { url, secret, event, data: rawBody } = args;
  // One key per logical event: reusing it on a rerun stops the server storing it twice.
  const idempotencyKey = args['idempotency-key'] ?? randomUUID();
  const keyNote = `(idempotency key: ${idempotencyKey})`;

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Hooklens-Event': event,
        'X-Hooklens-Signature': signRawBodyHeader({ secret, rawBody }),
        'Idempotency-Key': idempotencyKey,
      },
      body: rawBody,
      // A followed redirect can turn the POST into a GET whose 200 looks like success.
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    // text(), not json(): an error page from a proxy may not be JSON.
    const body = await response.text();

    if (!response.ok) {
      console.error(`Rejected: ${String(response.status)} ${body} ${keyNote}`);
      return EXIT_SEND_FAILED;
    }

    console.log(`${String(response.status)} ${body} ${keyNote}`);
    return 0;
  } catch (error) {
    // The URL holds the ingest token, so it is left out of the message.
    console.error(`No response from server: ${describeError(error)} ${keyNote}`);
    return EXIT_SEND_FAILED;
  }
}

process.exitCode = await main();
