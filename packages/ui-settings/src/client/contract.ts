// Types only: what the settings section's modules share. The model (model.ts) turns the form
// into drafts and checks it, the actions (actions.ts) are the narrow face of the shell's view API,
// the store (store.ts) keeps what the routes answered, and the components draw the three.
// Spec: docs/archive/PLAN_3-5.md "화면".

import type {
  ComfyServerKind,
  ModelsResult,
  SecretSlot,
  ServerDraft,
  ServerView,
  TestResult,
} from "@cs/comfy-servers/types";
import type { Observable } from "@cs/ui-shell/service";

/** A refused or failed request, in words for the user. */
export interface Failure {
  /** The route's code (`name_taken`, ...), or `network` and `malformed` for what is not a refusal. */
  readonly code: string;
  /** The Korean sentence for the code. */
  readonly message: string;
  /** The server's own sentence (English), only for `invalid_request`; secondary text. */
  readonly detail: string | null;
}

/** What an action answers: the value, a failure, or "not sent, another call of the kind is out". */
export type Outcome<T> =
  | { readonly status: "ok"; readonly value: T }
  | { readonly status: "failed"; readonly failure: Failure }
  | { readonly status: "busy" };

/** Which write is under way: a save or a delete. At most one. */
export type FormOp = "save" | "delete";

export interface ActionBusy {
  readonly op: FormOp | null;
  /** A draft test is out. It blocks another draft test only. */
  readonly draftTest: boolean;
}

/** The registry's routes, one call each. Nothing here rejects. */
export interface ServerActions {
  list(this: void): Promise<Outcome<ServerView[]>>;
  /** Save a draft; without `id` a server is made. Shares the form lock with `remove` and `testDraft`. */
  save(this: void, id: string | null, draft: ServerDraft): Promise<Outcome<ServerView>>;
  remove(this: void, id: string): Promise<Outcome<true>>;
  /** Test a draft without storing it; `id` names the stored server whose keys it may use. */
  testDraft(this: void, id: string | null, draft: ServerDraft): Promise<Outcome<TestResult>>;
  /** Test a stored server. The store keeps one test per server at a time. */
  testStored(this: void, id: string): Promise<Outcome<TestResult>>;
  folders(this: void): Promise<Outcome<string[]>>;
  models(this: void, id: string, folder: string): Promise<Outcome<ModelsResult>>;
  /** Declare the family of one model file (`null` removes the declaration). */
  declareFamily(
    this: void,
    id: string,
    folder: string,
    file: string,
    family: string | null,
  ): Promise<Outcome<true>>;
  readonly busy: Observable<ActionBusy>;
}

/** The last connection test of one stored server, made in this session. */
export type TestEntry =
  | { readonly phase: "running" }
  | { readonly phase: "done"; readonly result: TestResult }
  | { readonly phase: "failed"; readonly failure: Failure };

/** The list screen's state. One object per change. */
export interface ServersState {
  /** `loading`: the first read is under way. `failed`: it failed and nothing was read yet. */
  readonly phase: "loading" | "ready" | "failed";
  readonly servers: readonly ServerView[];
  /** Why the last read failed, in a sentence; null otherwise. */
  readonly error: string | null;
  /** By server id. Dropped when that server is saved or deleted. */
  readonly tests: Readonly<Record<string, TestEntry>>;
}

/** The model view's state. One object per change. */
export interface ModelsState {
  /** The server whose models are open; null when the view is closed. */
  readonly id: string | null;
  readonly folders: readonly string[] | null;
  readonly folder: string | null;
  readonly phase: "idle" | "loading" | "ready" | "failed";
  readonly result: ModelsResult | null;
  readonly error: string | null;
  /** The file whose family request is out; its row is locked. Null when none. */
  readonly declaring: string | null;
  /** The sentence of the last refused declaration; cleared by the next one or by a new listing. */
  readonly declareError: string | null;
}

/** What the components may do to the store. */
export interface ServersControl {
  /** Read the list now (when the section mounts, and for the retry button). */
  load(this: void): void;
  testStored(this: void, id: string): Promise<void>;
  save(this: void, id: string | null, draft: ServerDraft): Promise<Outcome<ServerView>>;
  remove(this: void, id: string): Promise<Outcome<true>>;
  /** Test a draft without storing it (the form's test button). */
  testDraft(this: void, id: string | null, draft: ServerDraft): Promise<Outcome<TestResult>>;
  openModels(this: void, id: string): void;
  pickFolder(this: void, folder: string): void;
  /** Declare (or, with `null`, clear) the family of a file of the open listing, then read the listing again. */
  declareFamily(this: void, file: string, family: string | null): Promise<void>;
  closeModels(this: void): void;
}

/** What the registration hands the React components. Built once in `apply`. */
export interface SettingsInjected {
  control: ServersControl;
  /** Reach a component as `useServers`, `useModels` and `useBusy`, each taking a selector. */
  hooks: {
    servers: Observable<ServersState>;
    models: Observable<ModelsState>;
    busy: Observable<ActionBusy>;
  };
}

/** What dsh's settings screen hands the body of a section. */
export interface SettingsOwner {
  /** Close dsh's settings panel. */
  close: () => void;
}

// The settings package is not a dependency of ours, so its slot is declared here: the shape is
// the one in its `contract/slots.ts` (dsh 0.2.2-rc.5), as the parts showcase declares it.
declare module "@deepseek-ai/dsh-client-ui-slots" {
  interface SlotMap {
    "settings.section": { kind: "list"; scope: "root"; owner: SettingsOwner };
  }
}

/** One secret input of the form. The text is what the user typed; it lives in the form only. */
export interface SecretInput {
  text: string;
  /** Remove the stored value (a slot the kind does not require). */
  clear: boolean;
}

/** The form's fields, all as typed. */
export interface FormState {
  name: string;
  kind: ComfyServerKind;
  baseUrl: string;
  endpoint: string;
  region: string;
  bucket: string;
  secrets: Record<SecretSlot, SecretInput>;
}
