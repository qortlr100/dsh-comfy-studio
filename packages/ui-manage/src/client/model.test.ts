import type { OperationInfo } from "@cs/ui-shell/service";
import { describe, expect, it } from "vitest";
import { job, projectId, stateWith } from "./fixtures.ts";
import {
  agentRunOf,
  backupUrl,
  exportUrl,
  isMirroring,
  isStorageCheck,
  isStorageStatus,
  jobOf,
  jobProgress,
  targetText,
} from "./model.ts";

describe("download URLs", () => {
  it("encode the project id", () => {
    expect(exportUrl("a b/c")).toBe("/api/cs/export?project=a%20b%2Fc");
    expect(backupUrl("p1")).toBe("/api/cs/backup?project=p1");
  });
});

const GEN_ONLY: readonly OperationInfo[] = [{ name: "gen.settings", label: null, agent: "none" }];
const WITH_BLENDER: readonly OperationInfo[] = [
  ...GEN_ONLY,
  { name: "blender.settings", label: null, agent: "none" },
];

describe("agentRunOf", () => {
  it("reads null before the state lands", () => {
    expect(agentRunOf(null, "gen", GEN_ONLY)).toBeNull();
    expect(agentRunOf(null, "blender", WITH_BLENDER)).toBeNull();
  });

  it("reads an absent generation slice as off and an absent Blender slice as not there", () => {
    const state = stateWith();
    expect(agentRunOf(state, "gen", GEN_ONLY)).toBe(false);
    expect(agentRunOf(state, "blender", WITH_BLENDER)).toBeNull();
  });

  it("reads the settings of the slices", () => {
    const state = stateWith({ gen: true, blender: false });
    expect(agentRunOf(state, "gen", WITH_BLENDER)).toBe(true);
    expect(agentRunOf(state, "blender", WITH_BLENDER)).toBe(false);
    // A slice without the operation behind it (no worker configured) is not offered.
    expect(agentRunOf(state, "blender", GEN_ONLY)).toBeNull();
  });
});

describe("agentRunOf: speech and image", () => {
  const WITH_BOTH: readonly OperationInfo[] = [
    ...GEN_ONLY,
    { name: "speech.settings", label: null, agent: "none" },
    { name: "speech.synthesize", label: null, agent: "by_state" },
    { name: "image.settings", label: null, agent: "none" },
    { name: "image.generate", label: null, agent: "by_state" },
  ];

  it("reads the switch when the slice and the run operation are both there", () => {
    const state = stateWith({ speech: true, image: false });
    expect(agentRunOf(state, "speech", WITH_BOTH)).toBe(true);
    expect(agentRunOf(state, "image", WITH_BOTH)).toBe(false);
  });

  it("offers no switch without the slice or without the run operation", () => {
    expect(agentRunOf(stateWith(), "speech", WITH_BOTH)).toBeNull();
    expect(agentRunOf(stateWith(), "image", WITH_BOTH)).toBeNull();
    // The settings operation alone is not enough: no provider serves the primitive.
    const settingsOnly: readonly OperationInfo[] = [
      ...GEN_ONLY,
      { name: "speech.settings", label: null, agent: "none" },
      { name: "image.settings", label: null, agent: "none" },
    ];
    const state = stateWith({ speech: true, image: true });
    expect(agentRunOf(state, "speech", settingsOnly)).toBeNull();
    expect(agentRunOf(state, "image", settingsOnly)).toBeNull();
    expect(agentRunOf(null, "speech", WITH_BOTH)).toBeNull();
  });
});

describe("storage answers", () => {
  it("accepts the shapes the routes answer and refuses others", () => {
    expect(isStorageStatus({ configured: false, target: null, jobs: [] })).toBe(true);
    expect(isStorageStatus({ configured: true, target: null, jobs: [job()] })).toBe(true);
    expect(isStorageStatus({ configured: true, jobs: [{ project: "p" }] })).toBe(false);
    expect(isStorageStatus(null)).toBe(false);
    expect(isStorageCheck({ ok: false, failed: "put", message: "no" })).toBe(true);
    expect(isStorageCheck({ ok: "yes" })).toBe(false);
  });

  it("finds the open project's job", () => {
    const status = {
      configured: true,
      target: null,
      jobs: [job({ project: projectId("q") }), job({ status: "running" })],
    };
    expect(jobOf(status, "p")?.status).toBe("running");
    expect(isMirroring(status, "p")).toBe(true);
    expect(isMirroring(status, "q")).toBe(false);
    expect(jobOf(status, null)).toBeNull();
    expect(jobOf(null, "p")).toBeNull();
  });

  it("shows the host, bucket and prefix of the target", () => {
    expect(targetText({ endpoint: "https://s3.example.com:9000/x", bucket: "b", prefix: "" })).toBe(
      "s3.example.com:9000 / b",
    );
    expect(targetText({ endpoint: "not a url", bucket: "b", prefix: "pre" })).toBe(
      "not a url / b / pre",
    );
  });

  it("measures a job's progress", () => {
    expect(jobProgress(job({ total: 10, uploaded: 3, skipped: 2, failed: 1 }))).toBe(0.6);
    expect(jobProgress(job({ total: 0 }))).toBeNull();
    expect(jobProgress(job({ total: 2, uploaded: 5 }))).toBe(1);
  });
});
