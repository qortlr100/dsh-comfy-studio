import { describe, expect, it } from "vitest";
import type { FormState } from "./contract.ts";
import { runpodView, serverView } from "./fixtures.ts";
import {
  AUTO_FAMILY,
  addressProblem,
  buildDraft,
  changeKind,
  checkForm,
  defaultFolder,
  emptyForm,
  familyRows,
  filterFiles,
  formOf,
  hasProblems,
  rowSecrets,
  slotState,
} from "./model.ts";

function clearing(form: FormState): FormState {
  return { ...form, secrets: { ...form.secrets, key: { text: "", clear: true } } };
}

function typed(form: FormState, slot: keyof FormState["secrets"], text: string): FormState {
  return { ...form, secrets: { ...form.secrets, [slot]: { text, clear: false } } };
}

describe("buildDraft", () => {
  it("leaves a secret out when nothing is typed, so the stored one is kept", () => {
    const stored = serverView({ secrets: { key: true } });
    expect(buildDraft(formOf(stored), stored)).toEqual({
      name: "Desk GPU",
      kind: "local",
      base_url: "http://127.0.0.1:8188",
    });
  });

  it("sends a typed secret, trimmed, as the replacement", () => {
    const stored = serverView({ secrets: { key: true } });
    const draft = buildDraft(typed(formOf(stored), "key", "  cs-test-new  "), stored);
    expect(draft.secrets).toEqual({ key: "cs-test-new" });
  });

  it("sends null for the clear control of an optional stored key", () => {
    const stored = serverView({ secrets: { key: true } });
    const form = formOf(stored);
    const cleared = { ...form, secrets: { ...form.secrets, key: { text: "", clear: true } } };
    expect(buildDraft(cleared, stored).secrets).toEqual({ key: null });
  });

  it("does not send null when the stored key no longer carries over", () => {
    const stored = serverView({ secrets: { key: true } });
    const form = { ...formOf(stored), baseUrl: "http://localhost:8188" };
    const cleared = { ...form, secrets: { ...form.secrets, key: { text: "", clear: true } } };
    expect(buildDraft(cleared, stored).secrets).toBeUndefined();
  });

  it("never clears a required secret", () => {
    const stored = serverView({ kind: "cloud", secrets: { key: true } });
    const form = formOf(stored);
    const cleared = { ...form, secrets: { ...form.secrets, key: { text: "", clear: true } } };
    expect(buildDraft(cleared, stored).secrets).toBeUndefined();
  });

  it("sends the volume for runpod only", () => {
    const pod = runpodView();
    expect(buildDraft(formOf(pod), pod).volume).toEqual(pod.volume);
    const local = serverView();
    expect(buildDraft(formOf(local), local)).not.toHaveProperty("volume");
    // A kind change away from runpod drops the volume.
    expect(buildDraft(changeKind(formOf(pod), "cloud"), pod)).not.toHaveProperty("volume");
  });

  it("trims the name and the address", () => {
    const form = { ...emptyForm(), name: "  Spare ", baseUrl: " http://127.0.0.1:8188 " };
    expect(buildDraft(form, null)).toEqual({
      name: "Spare",
      kind: "local",
      base_url: "http://127.0.0.1:8188",
    });
  });

  it("drops what was typed for a secret when the kind changes", () => {
    const form = typed(emptyForm(), "key", "cs-test-a");
    expect(changeKind(form, "cloud").secrets.key.text).toBe("");
    expect(changeKind(form, "local")).toBe(form);
  });
});

describe("slotState (the origin rule)", () => {
  const stored = serverView({ secrets: { key: true } });

  it("carries a stored key while the kind and the origin stay", () => {
    expect(slotState(stored, formOf(stored), "key")).toMatchObject({
      stored: true,
      carries: true,
      dropped: false,
      needsNew: false,
    });
  });

  it("does not carry it to another host of the same machine", () => {
    const form = { ...formOf(stored), baseUrl: "http://localhost:8188" };
    expect(slotState(stored, form, "key")).toMatchObject({ carries: false, dropped: true });
  });

  it("does not carry it to another port or scheme", () => {
    expect(
      slotState(stored, { ...formOf(stored), baseUrl: "http://127.0.0.1:9000" }, "key").carries,
    ).toBe(false);
    expect(
      slotState(stored, { ...formOf(stored), baseUrl: "https://127.0.0.1:8188" }, "key").carries,
    ).toBe(false);
  });

  it("carries it across a change of the path alone", () => {
    const form = { ...formOf(stored), baseUrl: "http://127.0.0.1:8188/profile/a/" };
    expect(slotState(stored, form, "key").carries).toBe(true);
  });

  it("does not carry it to another kind, and a required slot then needs a new value", () => {
    const form = changeKind(formOf(stored), "cloud");
    expect(slotState(stored, form, "key")).toMatchObject({
      carries: false,
      dropped: true,
      required: true,
      needsNew: true,
    });
    expect(slotState(stored, typed(form, "key", "cs-test-x"), "key").needsNew).toBe(false);
  });

  it("does not hold the notice back for an address that does not parse yet", () => {
    const form = { ...formOf(stored), baseUrl: "http://" };
    expect(slotState(stored, form, "key")).toMatchObject({ carries: true, dropped: false });
  });

  it("binds the volume keys to the origin of the volume endpoint", () => {
    const pod = runpodView();
    const moved = { ...formOf(pod), endpoint: "https://s3api-us-ks-2.runpod.io" };
    expect(slotState(pod, moved, "volume_access_key").carries).toBe(false);
    expect(slotState(pod, moved, "key").carries).toBe(true);
    const path = { ...formOf(pod), baseUrl: "https://api.runpod.ai/v2/ep2" };
    expect(slotState(pod, path, "key").carries).toBe(true);
  });

  it("has nothing to carry for a new server or an unset slot", () => {
    expect(slotState(null, emptyForm(), "key")).toMatchObject({ stored: false, carries: false });
    const none = serverView({ secrets: { key: false } });
    expect(slotState(none, formOf(none), "key")).toMatchObject({ stored: false, dropped: false });
  });
});

describe("the clear control", () => {
  const stored = serverView({ secrets: { key: true } });

  it("counts only while the stored key carries over", () => {
    expect(slotState(stored, clearing(formOf(stored)), "key").clearing).toBe(true);
    const moved = clearing({ ...formOf(stored), baseUrl: "http://localhost:8188" });
    expect(slotState(stored, moved, "key")).toMatchObject({ clearing: false, dropped: true });
    expect(buildDraft(moved, stored).secrets).toBeUndefined();
    // A key typed for the new origin is sent whatever the flag says.
    const typedMoved = {
      ...moved,
      secrets: { ...moved.secrets, key: { text: "cs-test-n", clear: true } },
    };
    expect(buildDraft(typedMoved, stored).secrets).toEqual({ key: "cs-test-n" });
    // Back at the first origin the flag counts again.
    expect(slotState(stored, clearing(formOf(stored)), "key").clearing).toBe(true);
  });

  it("is never on for a required slot", () => {
    const cloud = serverView({ kind: "cloud", secrets: { key: true } });
    expect(slotState(cloud, clearing(formOf(cloud)), "key").clearing).toBe(false);
  });
});

describe("checkForm", () => {
  const valid = { ...emptyForm(), name: "Spare", baseUrl: "http://127.0.0.1:8188" };

  it("passes a valid local form without a key", () => {
    expect(hasProblems(checkForm(valid, null, []))).toBe(false);
  });

  it("checks the name: empty, too long, control characters", () => {
    expect(checkForm({ ...valid, name: "  " }, null, []).name).toBe("required");
    expect(checkForm({ ...valid, name: "x".repeat(81) }, null, []).name).toBe("tooLong");
    expect(checkForm({ ...valid, name: "a\u0007b" }, null, []).name).toBe("control");
  });

  it("finds a name clash without case, but not with the server being edited", () => {
    const other = serverView({ id: "other00001", name: "Spare" });
    expect(checkForm({ ...valid, name: " spare " }, null, [other]).name).toBe("taken");
    expect(checkForm({ ...valid, name: "SPARE" }, other, [other]).name).toBeUndefined();
  });

  it("checks the address the way the registry does", () => {
    expect(addressProblem("")).toBe("required");
    expect(addressProblem("not a url")).toBe("notUrl");
    expect(addressProblem("ftp://host")).toBe("scheme");
    expect(addressProblem("http://user:pw@host")).toBe("userinfo");
    expect(addressProblem("http://host/?a=1")).toBe("queryFragment");
    expect(addressProblem("http://host/#x")).toBe("queryFragment");
    expect(addressProblem("http://host?")).toBe("queryFragment");
    expect(addressProblem(`http://host/${"a".repeat(2000)}`)).toBe("tooLong");
    expect(addressProblem(" https://host:8188/path/ ")).toBeNull();
  });

  it("requires the volume fields for runpod only", () => {
    const pod = changeKind(valid, "runpod");
    const problems = checkForm(pod, null, []);
    expect(problems).toMatchObject({
      endpoint: "required",
      region: "required",
      bucket: "required",
    });
    expect(Object.keys(problems.secrets).toSorted()).toEqual([
      "key",
      "volume_access_key",
      "volume_secret_key",
    ]);
    expect(checkForm(valid, null, [])).not.toHaveProperty("endpoint");
    expect(checkForm({ ...pod, region: "EU RO" }, null, []).region).toBe("spaces");
  });

  it("requires a typed value for a required secret that does not carry over", () => {
    const cloud = changeKind(valid, "cloud");
    expect(checkForm(cloud, null, []).secrets).toEqual({ key: "required" });
    expect(checkForm(typed(cloud, "key", "cs-test-k"), null, [])).toEqual({ secrets: {} });
    // A stored one that carries over is enough.
    const stored = serverView({ kind: "cloud", secrets: { key: true } });
    expect(checkForm(formOf(stored), stored, [stored]).secrets).toEqual({});
  });

  it("checks what was typed for a secret", () => {
    expect(checkForm(typed(valid, "key", "has space"), null, []).secrets.key).toBe("chars");
    expect(checkForm(typed(valid, "key", "x".repeat(4001)), null, []).secrets.key).toBe("tooLong");
    const modal = changeKind(valid, "modal");
    expect(checkForm(typed(modal, "key", "no-colon"), null, []).secrets.key).toBe("modalFormat");
    expect(checkForm(typed(modal, "key", "ak-id:as-secret"), null, []).secrets).toEqual({});
    // The registry also reads the two parts split by spaces, with spaces around a colon.
    expect(checkForm(typed(modal, "key", "wk-x ws-y"), null, []).secrets).toEqual({});
    expect(checkForm(typed(modal, "key", "wk-x : ws-y"), null, []).secrets).toEqual({});
    expect(checkForm(typed(modal, "key", "wk-x ws-y z"), null, []).secrets.key).toBe("modalFormat");
    expect(checkForm(typed(modal, "key", "wk-x ws-ü"), null, []).secrets.key).toBe("chars");
  });
});

describe("rows and the model view", () => {
  it("lists the secrets of the kind and flags a missing required one", () => {
    expect(rowSecrets(serverView())).toEqual({
      secrets: [{ slot: "key", stored: false, required: false }],
      missing: false,
    });
    expect(rowSecrets(serverView({ kind: "cloud", secrets: { key: false } })).missing).toBe(true);
    const pod = runpodView({
      secrets: { key: true, volume_access_key: true, volume_secret_key: false },
    });
    expect(rowSecrets(pod).missing).toBe(true);
    expect(rowSecrets(pod).secrets).toHaveLength(3);
  });

  it("filters file names by every word, without case", () => {
    const files = ["style/Cs-A.safetensors", "b.safetensors", "style/c.ckpt"];
    expect(filterFiles(files, "")).toEqual(files);
    expect(filterFiles(files, "STYLE safe")).toEqual(["style/Cs-A.safetensors"]);
    expect(filterFiles(files, "zzz")).toEqual([]);
  });

  it("opens checkpoints first when the server has them", () => {
    expect(defaultFolder(["loras", "checkpoints"])).toBe("checkpoints");
    expect(defaultFolder(["loras", "vae"])).toBe("loras");
    expect(defaultFolder([])).toBeNull();
  });
});

describe("familyRows", () => {
  const choices = [
    { id: "flux1", name: "FLUX.1" },
    { id: "sdxl", name: "SDXL" },
  ];

  it("is empty without family entries (a folder without families, an older host)", () => {
    expect(familyRows(undefined, undefined).size).toBe(0);
    expect(familyRows(undefined, choices).size).toBe(0);
  });

  it("names the family in force and selects only a declared one", () => {
    const rows = familyRows(
      [
        { file: "a", family: "flux1", evidence: "declared", detected: null },
        { file: "b", family: "sdxl", evidence: "filename", detected: "sdxl" },
        { file: "c", family: null, evidence: "unknown", detected: null },
        { file: "d", family: "flux1", evidence: "declared", detected: "sdxl" },
        { file: "e", family: "zzz", evidence: "declared", detected: null },
      ],
      choices,
    );
    expect(rows.get("a")).toEqual({
      name: "FLUX.1",
      evidence: "declared",
      selected: "flux1",
      detectedName: null,
    });
    expect(rows.get("b")).toMatchObject({ name: "SDXL", selected: AUTO_FAMILY });
    expect(rows.get("c")).toEqual({
      name: null,
      evidence: "unknown",
      selected: AUTO_FAMILY,
      detectedName: null,
    });
    expect(rows.get("d")).toMatchObject({ selected: "flux1", detectedName: "SDXL" });
    // A family the choices no longer list shows its ID rather than nothing.
    expect(rows.get("e")?.name).toBe("zzz");
  });
});
