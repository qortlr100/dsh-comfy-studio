/**
 * The zod schemas of the stored records (`types.ts`) and of the route bodies. The dsh storage domain validates stored
 * records only when it opens, so the plugin parses every record with the same schema before it writes it.
 *
 * @module @cs/preset/schemas
 */
import { z } from "zod";
import {
  PRESET_KINDS,
  PRESET_ROLES,
  type Preset,
  type PresetCreateBody,
  type PresetProposal,
  type PresetUpdateBody,
  type PresetVersion,
} from "./types.ts";

const roles = z.array(z.enum(PRESET_ROLES));
const kinds = z.array(z.enum(PRESET_KINDS));
/** The tag lists a body gives: their values are checked by the store, which names the allowed ones. */
const given = z.array(z.string());

const edit = z.object({ old_text: z.string(), new_text: z.string() });

/** One stored preset. */
export const presetSchema: z.ZodType<Preset> = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  content: z.string(),
  enabled: z.boolean(),
  inline: z.boolean(),
  auto_improve: z.boolean(),
  families: z.array(z.string()).optional(),
  roles: roles.optional(),
  kinds: kinds.optional(),
  rev: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
  applied: z.array(z.string()).optional(),
});

/** One stored version. */
export const versionSchema: z.ZodType<PresetVersion> = z.object({
  preset: z.string(),
  seq: z.number().int().positive(),
  name: z.string(),
  content: z.string(),
  source: z.enum(["user", "agent", "auto", "restore"]),
  proposal: z.string().optional(),
  created_at: z.string(),
});

/** One stored proposal. */
export const proposalSchema: z.ZodType<PresetProposal> = z.object({
  id: z.string(),
  action: z.enum(["create", "update"]),
  preset: z.string().nullable(),
  preset_name: z.string(),
  session: z.string().nullable(),
  turn: z.string().nullable(),
  note: z.string(),
  edits: z.array(edit).optional(),
  content: z.string().optional(),
  name: z.string().optional(),
  description: z.string().optional(),
  inline: z.boolean().optional(),
  families: z.array(z.string()).optional(),
  roles: roles.optional(),
  kinds: kinds.optional(),
  base_rev: z.string().nullable(),
  status: z.enum(["pending", "accepted", "rejected", "failed", "auto"]),
  error: z.string().optional(),
  result_rev: z.string().optional(),
  created_preset: z.string().optional(),
  previous_version: z.number().int().positive().optional(),
  created_at: z.string(),
  decided_at: z.string().optional(),
  told: z.boolean(),
});

/** The body of `POST /api/cs/preset`. */
export const createBodySchema: z.ZodType<PresetCreateBody> = z.strictObject({
  name: z.string(),
  description: z.string().optional(),
  content: z.string(),
  enabled: z.boolean().optional(),
  inline: z.boolean().optional(),
  auto_improve: z.boolean().optional(),
  families: given.optional(),
  roles: given.optional(),
  kinds: given.optional(),
});

/** The body of `POST /api/cs/preset/update`. */
export const updateBodySchema: z.ZodType<PresetUpdateBody> = z.strictObject({
  id: z.string(),
  name: z.string().optional(),
  description: z.string().optional(),
  content: z.string().optional(),
  enabled: z.boolean().optional(),
  inline: z.boolean().optional(),
  auto_improve: z.boolean().optional(),
  families: given.optional(),
  roles: given.optional(),
  kinds: given.optional(),
});

/** The body of `POST /api/cs/preset/delete`. */
export const idBodySchema = z.strictObject({ id: z.string() });

/** The body of `POST /api/cs/preset/restore`. */
export const restoreBodySchema = z.strictObject({
  id: z.string(),
  seq: z.number().int().positive(),
});

/** The body of `POST /api/cs/preset/proposal/decide`. */
export const decideBodySchema = z.strictObject({
  id: z.string(),
  decision: z.enum(["accept", "reject"]),
});

/** The `status` query of `GET /api/cs/preset/proposals`. */
export const statusSchema = z.enum(["pending", "accepted", "rejected", "failed", "auto"]);
