/**
 * dsh's own authorization service on a Cordis context, with a memory credential store, for the
 * tests: a test registers flows it scripts (notify, prompt, commit, fail) and runs attempts
 * through the real `begin()`, so the manager is held to dsh's semantics (withdrawal, declines,
 * the commit check) rather than to a copy of them.
 *
 * @module @cs/sign-in/testing/flows
 */
import { Context } from "@deepseek-ai/cordis";
import { AuthorizationService } from "@deepseek-ai/dsh-authorization";
import type { AuthorizationFlow, AuthorizationSession } from "@deepseek-ai/dsh-authorization";
import { parseCredentialKey, type CredentialRecord } from "@deepseek-ai/dsh-credentials";
import type { AuthorizationFace } from "../attempts.ts";
import type { CredentialsFace } from "../routes.ts";
import { standIn } from "./support.ts";

/** A memory credential store with the record half dsh's authorization uses. */
export interface MemoryRecords extends CredentialsFace {
  /** The stored records by key. */
  readonly records: Map<string, CredentialRecord>;
  /** Make the next `count` reads (`describeRecord`) reject. */
  failReads(count: number): void;
  /** Make the next `count` deletes reject. */
  failDeletes(count: number): void;
}

/** The context, dsh's service on it, and the faces the manager and routes take. */
export interface FlowRig {
  context: Context;
  service: AuthorizationService;
  credentials: MemoryRecords;
  /** The manager's face of the real service. */
  face: AuthorizationFace;
  /**
   * Register a flow.
   * @param key - its key, `<scope>/<id>`.
   * @param run - what it does in an attempt.
   * @param options - its label and methods; one method `main` by default.
   * @returns a function that withdraws it.
   */
  register(
    key: string,
    run: (session: AuthorizationSession) => Promise<void>,
    options?: { label?: string; methods?: AuthorizationFlow["methods"] },
  ): () => void;
  /** Stop the context. */
  stop(): Promise<void>;
}

/** A record a flow commits. */
export const GRANT: CredentialRecord = { kind: "grant", payload: { granted: true } };

/** @returns a context with dsh's authorization service and a memory credential store. */
export async function flowRig(): Promise<FlowRig> {
  const context = new Context();
  const records = new Map<string, CredentialRecord>();
  let reads = 0;
  let deletes = 0;
  const credentials: MemoryRecords = {
    records,
    failReads(count) {
      reads = count;
    },
    failDeletes(count) {
      deletes = count;
    },
    describeRecord(key) {
      if (reads > 0) {
        reads -= 1;
        return Promise.reject(new Error("memory credentials: read failed"));
      }
      const record = records.get(key);
      return Promise.resolve({
        configured: record !== undefined,
        ...(record === undefined ? {} : { kind: record.kind }),
        writable: true,
      });
    },
    deleteRecord(key) {
      if (deletes > 0) {
        deletes -= 1;
        return Promise.reject(new Error("memory credentials: delete failed"));
      }
      records.delete(key);
      context.emit("credentials/record-updated", parseCredentialKey(key));
      return Promise.resolve();
    },
  };
  const provider = {
    ...credentials,
    async modifyRecord(
      key: string,
      mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>,
    ) {
      const next = await mutate(records.get(key));
      if (next === undefined) records.delete(key);
      else records.set(key, next);
      context.emit("credentials/record-updated", parseCredentialKey(key));
      return next;
    },
  };
  context.provide("credentials", standIn(provider));
  await context.plugin(AuthorizationService).await();
  const service = context.authorization;
  return {
    context,
    service,
    credentials,
    face: {
      describe: (key) => service.describe(parseCredentialKey(key)),
      begin: (request) => service.begin({ ...request, key: parseCredentialKey(request.key) }),
    },
    register(key, run, options = {}) {
      return service.registerFlow({
        key: parseCredentialKey(key),
        label: options.label ?? `Flow ${key}`,
        methods: options.methods ?? [{ id: "main", label: "Main way" }],
        run,
      });
    },
    stop: () => context.fiber.dispose(),
  };
}
