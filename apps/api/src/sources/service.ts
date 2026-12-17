import { sourcesTable, type Database, type Source } from '@hooklens/db';
import {
  type SourceSummary,
  type CreateSourceInput,
  type SourceDetail,
  encryptSecret,
  type UpdateSourceInput,
  decryptSecret,
} from '@hooklens/shared';
import { and, asc, eq } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';

type SourceSummaryDB = Omit<
  Source,
  'userId' | 'ingestToken' | 'signingSecret' | 'signingSecretCiphertext'
>;
type SourceDetailDB = Omit<Source, 'userId' | 'signingSecret' | 'signingSecretCiphertext'>;

function toSummary({
  id,
  name,
  destinationUrl,
  createdAt,
  updatedAt,
}: SourceSummaryDB): SourceSummary {
  return {
    id,
    name,
    destinationUrl,
    createdAt: createdAt.toISOString(),
    updatedAt: updatedAt.toISOString(),
  };
}

function toDetail(
  { id, name, destinationUrl, createdAt, updatedAt, ingestToken }: SourceDetailDB,
  signingSecret: string,
): SourceDetail {
  return {
    id,
    name,
    destinationUrl,
    ingestToken,
    signingSecret,
    createdAt: createdAt.toISOString(),
    updatedAt: updatedAt.toISOString(),
  };
}

export async function getSource(
  db: Database,
  userId: string,
  sourceId: string,
  encryptionKey: Uint8Array,
): Promise<SourceDetail | null> {
  const [rowWithCipher] = await db
    .select({
      id: sourcesTable.id,
      name: sourcesTable.name,
      destinationUrl: sourcesTable.destinationUrl,
      createdAt: sourcesTable.createdAt,
      updatedAt: sourcesTable.updatedAt,
      ingestToken: sourcesTable.ingestToken,
      signingSecretCiphertext: sourcesTable.signingSecretCiphertext,
    })
    .from(sourcesTable)
    .where(and(eq(sourcesTable.userId, userId), eq(sourcesTable.id, sourceId)))
    .limit(1);

  if (rowWithCipher === undefined) return null;

  const { signingSecretCiphertext, ...row } = rowWithCipher;

  const secret = decryptSecret(signingSecretCiphertext, encryptionKey);

  return toDetail(row, secret);
}

export async function listSources(db: Database, userId: string): Promise<SourceSummary[]> {
  const sources = await db
    .select({
      id: sourcesTable.id,
      name: sourcesTable.name,
      destinationUrl: sourcesTable.destinationUrl,
      createdAt: sourcesTable.createdAt,
      updatedAt: sourcesTable.updatedAt,
    })
    .from(sourcesTable)
    .where(eq(sourcesTable.userId, userId))
    .orderBy(asc(sourcesTable.createdAt), asc(sourcesTable.id));

  return sources.map(toSummary);
}

export async function createSource(
  db: Database,
  userId: string,
  input: CreateSourceInput,
  encryptionKey: Uint8Array,
  now = new Date(),
): Promise<SourceDetail> {
  const ingestToken = randomBytes(24).toString('base64url');
  const signingSecret = randomBytes(32).toString('base64url');
  const signingSecretCiphertext = encryptSecret(signingSecret, encryptionKey);
  const [sourceDetail] = await db
    .insert(sourcesTable)
    .values({
      userId,
      name: input.name,
      ingestToken,
      signingSecretCiphertext,
      destinationUrl: input.destinationUrl,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  if (!sourceDetail) throw new Error('failed to create the source');

  return toDetail(sourceDetail, signingSecret);
}

export async function updateSource(
  db: Database,
  userId: string,
  sourceId: string,
  input: UpdateSourceInput,
  encryptionKey: Uint8Array,
  now = new Date(),
): Promise<SourceDetail | null> {
  const changes: { name?: string; destinationUrl?: string; updatedAt: Date } = {
    updatedAt: now,
  };
  if (input.name !== undefined) changes.name = input.name;
  if (input.destinationUrl !== undefined) changes.destinationUrl = input.destinationUrl;

  const [row] = await db
    .update(sourcesTable)
    .set(changes)
    .where(and(eq(sourcesTable.userId, userId), eq(sourcesTable.id, sourceId)))
    .returning({
      id: sourcesTable.id,
      name: sourcesTable.name,
      destinationUrl: sourcesTable.destinationUrl,
      ingestToken: sourcesTable.ingestToken,
      signingSecretCiphertext: sourcesTable.signingSecretCiphertext,
      createdAt: sourcesTable.createdAt,
      updatedAt: sourcesTable.updatedAt,
    });

  if (row === undefined) return null;

  const { signingSecretCiphertext, ...detailRow } = row;

  return toDetail(detailRow, decryptSecret(signingSecretCiphertext, encryptionKey));
}
