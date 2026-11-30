/**
 * The rules of a server's fields, as pure functions: a draft from the form becomes the fields the
 * registry stores and the secrets it writes, or a refusal (`invalid_request`) whose sentence names
 * the field and never repeats a secret.
 *
 * - Name: trimmed, 1..`SERVER_LIMITS.nameChars` characters, no control characters. Two names are
 *   the same when {@link nameKey} says so (case and compatibility forms aside).
 * - Address (`base_url`, and a volume's `endpoint`): `http:` or `https:`, no user name or password,
 *   no query, no fragment; stored as origin + path without the trailing slashes, the form every
 *   `@cs/comfy` client builds its request URLs from (they strip trailing slashes themselves).
 * - Volume: required for `runpod`, refused for every other kind.
 * - Secrets: only the slots of the kind (`KIND_SECRETS`); a string is trimmed and must be printable
 *   ASCII without spaces (it goes into an HTTP header), an empty one is refused (`null` removes);
 *   a Modal token must be `<token id>:<token secret>` and is stored in that form.
 *
 * The design is `docs/archive/PLAN_4-1.md`.
 *
 * @module @cs/comfy-servers/validate
 */
import { parseProxyToken } from "@cs/comfy/modal/client";
import { ServerError } from "./errors.ts";
import {
  KIND_SECRETS,
  SECRET_SLOTS,
  SERVER_LIMITS,
  type ComfyServerKind,
  type SecretSlot,
  type ServerDraft,
  type ServerId,
  type ServerVolume,
} from "./types.ts";

/** A draft that passed every field rule. Secrets of the kind only; absent ones are left out. */
export interface CleanDraft {
  name: string;
  kind: ComfyServerKind;
  base_url: string;
  volume?: ServerVolume;
  secrets: Partial<Record<SecretSlot, string | null>>;
}

/** A secret value fit for an HTTP header: printable ASCII, no space. */
const HEADER_VALUE = /^[\x21-\x7E]+$/;
/** A volume's region or bucket: printable ASCII, no space. */
const VOLUME_FIELD = /^[\x21-\x7E]+$/;
/** Control characters, which a name does not take. */
const CONTROL = /\p{Cc}/u;

/**
 * @param message - the sentence.
 * @returns the refusal.
 */
function invalid(message: string): ServerError {
  return new ServerError("invalid_request", message);
}

/**
 * @param name - a server name.
 * @returns what two names are compared by: without case, in compatibility form.
 */
export function nameKey(name: string): string {
  return name.normalize("NFKC").toLowerCase();
}

/**
 * @param raw - the name as sent.
 * @returns the name, trimmed. @throws ServerError `invalid_request`.
 */
export function cleanName(raw: string): string {
  const name = raw.trim();
  if (name === "") throw invalid("The server needs a name.");
  if (name.length > SERVER_LIMITS.nameChars)
    throw invalid(`A server name has at most ${SERVER_LIMITS.nameChars} characters.`);
  if (CONTROL.test(name)) throw invalid("A server name cannot hold control characters.");
  return name;
}

/**
 * @param raw - an address as sent.
 * @param field - the field, for the sentence (`base_url`, `volume.endpoint`).
 * @returns the address as origin + path without trailing slashes. @throws ServerError `invalid_request`.
 */
export function cleanAddress(raw: string, field: string): string {
  const text = raw.trim();
  if (text === "") throw invalid(`The ${field} is empty.`);
  if (text.length > SERVER_LIMITS.urlChars)
    throw invalid(`The ${field} has more than ${SERVER_LIMITS.urlChars} characters.`);
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw invalid(`The ${field} is not an address, such as http://127.0.0.1:8188.`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw invalid(`The ${field} must start with http:// or https://.`);
  if (url.username !== "" || url.password !== "")
    throw invalid(
      `The ${field} cannot hold a user name or password; put a key in the server's secret fields.`,
    );
  // A bare "?" or "#" leaves `search` and `hash` empty, so the text is checked too.
  if (url.search !== "" || url.hash !== "" || text.includes("?") || text.includes("#"))
    throw invalid(`The ${field} cannot have a query (?…) or a fragment (#…).`);
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/**
 * @param value - a volume's region or bucket as sent.
 * @param name - which, for the sentence.
 * @returns the value, trimmed. @throws ServerError `invalid_request`.
 */
function volumeField(value: string, name: string): string {
  const text = value.trim();
  if (text === "") throw invalid(`The volume ${name} is empty.`);
  if (text.length > SERVER_LIMITS.volumeFieldChars)
    throw invalid(`The volume ${name} has more than ${SERVER_LIMITS.volumeFieldChars} characters.`);
  if (!VOLUME_FIELD.test(text))
    throw invalid(`The volume ${name} takes letters, digits and punctuation, without spaces.`);
  return text;
}

/**
 * @param raw - the volume fields as sent.
 * @returns the fields, cleaned. @throws ServerError `invalid_request`.
 */
function cleanVolume(raw: ServerVolume): ServerVolume {
  return {
    endpoint: cleanAddress(raw.endpoint, "volume endpoint"),
    region: volumeField(raw.region, "region"),
    bucket: volumeField(raw.bucket, "bucket"),
  };
}

/**
 * @param kind - the server kind.
 * @param slot - a slot.
 * @returns the slot's entry in `KIND_SECRETS`, or undefined when the kind has no such slot.
 */
export function slotOf(
  kind: ComfyServerKind,
  slot: SecretSlot,
): { slot: SecretSlot; required: boolean } | undefined {
  return KIND_SECRETS[kind].find((entry) => entry.slot === slot);
}

/**
 * @param kind - the server kind.
 * @param slot - the slot.
 * @param raw - the value as sent.
 * @returns the value to store. @throws ServerError `invalid_request`; the sentence never holds the value.
 */
export function cleanSecret(kind: ComfyServerKind, slot: SecretSlot, raw: string): string {
  const value = raw.trim();
  if (value === "")
    throw invalid(`The ${slot} is empty; send null to remove the stored one, or leave it out.`);
  if (value.length > SERVER_LIMITS.secretChars)
    throw invalid(`The ${slot} has more than ${SERVER_LIMITS.secretChars} characters.`);
  if (kind === "modal" && slot === "key") {
    const token = parseProxyToken(value);
    const stored = token === null ? null : `${token.id}:${token.secret}`;
    if (stored === null || !HEADER_VALUE.test(stored))
      throw invalid("The Modal proxy token must be <token id>:<token secret>.");
    return stored;
  }
  if (!HEADER_VALUE.test(value))
    throw invalid(`The ${slot} takes printable ASCII characters only, without spaces.`);
  return value;
}

/**
 * Check a draft against every field rule.
 * @param draft - the draft as the form sent it (its shape already checked).
 * @returns the cleaned fields. @throws ServerError `invalid_request`.
 */
export function cleanDraft(draft: ServerDraft): CleanDraft {
  const name = cleanName(draft.name);
  const base_url = cleanAddress(draft.base_url, "base_url");
  if (draft.kind === "runpod" && draft.volume === undefined)
    throw invalid("A runpod server needs its network volume (endpoint, region, bucket).");
  if (draft.kind !== "runpod" && draft.volume !== undefined)
    throw invalid("Only a runpod server takes a volume.");
  const secrets: Partial<Record<SecretSlot, string | null>> = {};
  for (const slot of SECRET_SLOTS) {
    const given = draft.secrets?.[slot];
    if (given === undefined) continue;
    if (slotOf(draft.kind, slot) === undefined) {
      // Removing what the kind never has is a no-op; a value for it is a mistake.
      if (given === null) continue;
      throw invalid(`A ${draft.kind} server takes no ${slot}.`);
    }
    secrets[slot] = given === null ? null : cleanSecret(draft.kind, slot, given);
  }
  return {
    name,
    kind: draft.kind,
    base_url,
    ...(draft.volume === undefined ? {} : { volume: cleanVolume(draft.volume) }),
    secrets,
  };
}

/** The fields a stored secret is bound to. */
export interface BoundFields {
  kind: ComfyServerKind;
  base_url: string;
  volume?: ServerVolume;
}

/**
 * @param fields - a server's fields.
 * @param slot - a slot.
 * @returns the origin the slot's value is given for: `key` to the origin of `base_url`, the
 *   volume keys to the origin of `volume.endpoint`; null when there is no such address.
 */
export function boundOrigin(fields: BoundFields, slot: SecretSlot): string | null {
  const address = slot === "key" ? fields.base_url : fields.volume?.endpoint;
  if (address === undefined) return null;
  try {
    return new URL(address).origin;
  } catch {
    return null;
  }
}

/**
 * Whether a stored value of a slot may be used for changed fields: a secret is given for one kind
 * of server at one origin (scheme, host and port), and never follows the server to another. A
 * change of the path alone (another RunPod endpoint or Modal profile on the same host) keeps it.
 * @param stored - the fields the value was stored with.
 * @param next - the fields it would be used with.
 * @param slot - the slot.
 * @returns true when the kind and the slot's origin are the same.
 */
export function carriesOver(stored: BoundFields, next: BoundFields, slot: SecretSlot): boolean {
  if (stored.kind !== next.kind) return false;
  const before = boundOrigin(stored, slot);
  return before !== null && before === boundOrigin(next, slot);
}

/**
 * @param slot - a slot.
 * @returns the field whose origin the slot is bound to, for a sentence.
 */
export function boundField(slot: SecretSlot): string {
  return slot === "key" ? "base_url" : "volume endpoint";
}

/**
 * @param id - a server ID.
 * @param slot - a slot.
 * @returns the name of the credential reference that holds the secret: `CS_COMFY_<ID>_<SLOT>`.
 */
export function credentialName(id: ServerId, slot: SecretSlot): string {
  return `CS_COMFY_${id.toUpperCase()}_${slot.toUpperCase()}`;
}
