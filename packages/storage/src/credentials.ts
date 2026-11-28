/**
 * The keys of the bucket, resolved at every request from the two credential references the settings name, the way
 * DSH's own plugins resolve a provider key: through DSH's credential service when it is mounted, else through the launch
 * environment (the process environment when the launcher gave none). The values are trimmed and checked and never
 * enter a message. Neither do the references: a key pasted into a reference setting would pass for a reference name,
 * so the messages name the setting (and the bundle's environment variable that sets it) instead.
 *
 * @module @cs/storage/credentials
 */
import { credentialRef, isCredentialRefName } from "@deepseek-ai/dsh-credentials";
import type { CredentialProvider } from "@deepseek-ai/dsh-credentials";
import { ACCESS_KEY_SETTING, S3Error, SECRET_KEY_SETTING, type S3Credentials } from "./s3.ts";
import type { S3Config } from "./types.ts";

/** Characters an HTTP header carries verbatim and S3 keys use: printable ASCII without the space. */
const LEGAL_KEY = /^[\x21-\x7E]+$/;

/** The part of DSH's credential service (`ctx.credentials`) that {@link resolveKeys} uses. */
export type KeyCredentials = Pick<CredentialProvider, "resolve">;

/**
 * The launch environment DSH resolves names against when it has no credential service: the shape of
 * `ctx.launchEnvironment` (`@deepseek-ai/dsh-launch-environment`), which this package does not depend on.
 */
export interface KeyEnvironment {
  get(name: string): { value: string } | undefined;
}

/** The process environment as a {@link KeyEnvironment}. */
const PROCESS_ENVIRONMENT: KeyEnvironment = {
  get(name) {
    const value = process.env[name];
    return value === undefined ? undefined : { value };
  },
};

/**
 * Resolve one reference.
 * @param credentials - DSH's credential service, or undefined when it is not mounted.
 * @param reference - the configured reference.
 * @param setting - the setting's name, for the messages.
 * @param environment - the launch environment; read only without the service.
 * @returns the value, trimmed.
 * @throws S3Error `credentials` when the reference is not a reference name or names nothing usable.
 */
async function resolveOne(
  credentials: KeyCredentials | undefined,
  reference: string,
  setting: "accessKeyEnv" | "secretKeyEnv",
  environment: KeyEnvironment | undefined,
): Promise<string> {
  // The reference itself is never repeated: a key pasted into the setting by mistake looks like a reference name (an
  // access key ID always does), so the messages name the setting and where keys are stored instead.
  const where = setting === "accessKeyEnv" ? ACCESS_KEY_SETTING : SECRET_KEY_SETTING;
  const what = setting === "accessKeyEnv" ? "access key ID" : "secret access key";
  if (!isCredentialRefName(reference)) {
    throw new S3Error(
      "credentials",
      `The value of ${where} is not a credential reference name. Give the name under which the ${what} is stored ` +
        "(letters, digits and _, not starting with a digit), never the key itself.",
    );
  }
  const ref = credentialRef(reference);
  const raw =
    credentials === undefined
      ? (environment ?? PROCESS_ENVIRONMENT).get(ref)?.value
      : (await credentials.resolve(ref))?.value;
  if (raw === undefined || raw.trim().length === 0) {
    throw new S3Error(
      "credentials",
      `No ${what} is stored under the name that ${where} gives. Store the key under that name in DSH's credential ` +
        "settings, or export a variable of that name in the environment DSH starts in.",
    );
  }
  const value = raw.trim();
  if (!LEGAL_KEY.test(value)) {
    throw new S3Error(
      "credentials",
      `The ${what} stored under the name that ${where} gives has characters an HTTP header cannot carry. Store the ` +
        "key alone.",
    );
  }
  return value;
}

/**
 * Resolve the bucket's keys for one request.
 * @param credentials - DSH's credential service (`ctx.get("credentials")`), or undefined when it is not mounted.
 * @param config - the bucket's settings, with the two references.
 * @param environment - DSH's launch environment; the process environment when undefined. Read only when
 *   `credentials` is undefined.
 * @returns the keys.
 * @throws S3Error `credentials` when a reference names no usable key.
 */
export async function resolveKeys(
  credentials: KeyCredentials | undefined,
  config: Pick<S3Config, "accessKeyEnv" | "secretKeyEnv">,
  environment?: KeyEnvironment,
): Promise<S3Credentials> {
  const accessKeyId = await resolveOne(
    credentials,
    config.accessKeyEnv,
    "accessKeyEnv",
    environment,
  );
  const secretAccessKey = await resolveOne(
    credentials,
    config.secretKeyEnv,
    "secretKeyEnv",
    environment,
  );
  return { accessKeyId, secretAccessKey };
}
