/**
 * The zod schemas of the stored server record and of the route bodies. The dsh storage domain
 * validates stored records only when it opens, so the registry parses a record with the same
 * schema before it writes it and again when it reads it. The route bodies are strict: an unknown
 * key is refused.
 *
 * Only the shapes live here; the rules (lengths, addresses, kinds, secrets) are `validate.ts`.
 *
 * @module @cs/comfy-servers/schemas
 */
import { z } from "zod";
import {
  COMFY_SERVER_KINDS,
  SERVER_ID_PATTERN,
  type ServerDraft,
  type ServerRecord,
  type ServerVolume,
} from "./types.ts";

/** The network volume fields of a `runpod` server. */
export const volumeSchema: z.ZodType<ServerVolume> = z.strictObject({
  endpoint: z.string(),
  region: z.string(),
  bucket: z.string(),
});

/**
 * The storage table's own schema: any value. The registry parses each record with
 * {@link recordSchema} when it reads it, so a record that fails stays in the table (and can be
 * deleted with its secrets) instead of being moved aside by dsh when the domain opens.
 */
export const storedValueSchema: z.ZodType = z.unknown();

/** One stored server. A `runpod` record has a volume and no other kind has one. */
export const recordSchema: z.ZodType<ServerRecord> = z
  .object({
    id: z.string().regex(SERVER_ID_PATTERN),
    name: z.string().min(1),
    kind: z.enum(COMFY_SERVER_KINDS),
    base_url: z.string().min(1),
    volume: volumeSchema.optional(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .refine((record) => (record.kind === "runpod") === (record.volume !== undefined), {
    message: "A runpod server has a volume and no other kind has one.",
  });

/** A secret as the form sends it: a value to store, or null to remove the stored one. */
const secretValue = z.union([z.string(), z.null()]);

/** The fields of a server as the form sends them. */
export const draftSchema: z.ZodType<ServerDraft> = z.strictObject({
  name: z.string(),
  kind: z.enum(COMFY_SERVER_KINDS),
  base_url: z.string(),
  volume: volumeSchema.optional(),
  secrets: z
    .strictObject({
      key: secretValue.optional(),
      volume_access_key: secretValue.optional(),
      volume_secret_key: secretValue.optional(),
    })
    .optional(),
});

const idSchema = z.string().regex(SERVER_ID_PATTERN, "Not a server ID.");

/** `POST save`. */
export const saveBodySchema = z.strictObject({ id: idSchema.optional(), draft: draftSchema });

/** `POST delete`. */
export const deleteBodySchema = z.strictObject({ id: idSchema });

/** `POST test`: at least one of the two (checked by the route). */
export const testBodySchema = z.strictObject({
  id: idSchema.optional(),
  draft: draftSchema.optional(),
});

/** The `id` query of `GET models`. */
export const idQuerySchema = idSchema;

/** `POST family`. The rules (folder, family, file name) are `families.ts`. */
export const familyBodySchema = z.strictObject({
  id: idSchema,
  folder: z.string(),
  file: z.string(),
  family: z.union([z.string(), z.null()]),
});

/** One declaration as it is stored. */
export interface StoredDeclaration {
  folder: string;
  file: string;
  family: string;
}

/** The record of one server's declared families. */
export interface FamiliesRecord {
  declared: StoredDeclaration[];
}

/**
 * The stored record of one server's declared families. Only the shape is checked: a declaration
 * whose folder or family is no longer known is skipped when read (`families.ts`).
 */
export const familiesRecordSchema: z.ZodType<FamiliesRecord> = z.object({
  declared: z.array(z.object({ folder: z.string(), file: z.string(), family: z.string() })),
});
