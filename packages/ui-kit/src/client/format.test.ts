import { describe, expect, test } from "vitest";
import {
  formatBytes,
  formatDateTime,
  formatDimensions,
  formatDuration,
  formatRelativeTime,
} from "./format.ts";

describe("formatBytes", () => {
  test("scales by 1024", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(2 * 1024 * 1024)).toBe("2.0 MB");
    expect(formatBytes(3.2 * 1024 ** 3)).toBe("3.2 GB");
  });
  test("is empty for unusable values", () => {
    expect(formatBytes(null)).toBe("");
    expect(formatBytes(undefined)).toBe("");
    expect(formatBytes(Number.NaN)).toBe("");
    expect(formatBytes(-1)).toBe("");
  });
});

describe("formatDuration", () => {
  test("writes m:ss and h:mm:ss", () => {
    expect(formatDuration(7)).toBe("0:07");
    expect(formatDuration(7.9)).toBe("0:07");
    expect(formatDuration(65)).toBe("1:05");
    expect(formatDuration(3723)).toBe("1:02:03");
  });
  test("is empty for unusable values", () => {
    expect(formatDuration(null)).toBe("");
    expect(formatDuration(Number.NaN)).toBe("");
    expect(formatDuration(-3)).toBe("");
  });
});

describe("formatDateTime", () => {
  test("uses the local zone with zero padding", () => {
    const date = new Date(2026, 10, 9, 4, 5);
    expect(formatDateTime(date.toISOString())).toBe("2026-11-09 04:05");
  });
  test("is empty when unparsable", () => {
    expect(formatDateTime("nope")).toBe("");
    expect(formatDateTime(null)).toBe("");
  });
});

describe("formatRelativeTime", () => {
  const now = new Date(2026, 10, 29, 12, 0, 0);
  const ago = (ms: number): string => new Date(now.getTime() - ms).toISOString();
  const minute = 60_000;
  test("steps through the units", () => {
    expect(formatRelativeTime(ago(30_000), now)).toBe("방금");
    expect(formatRelativeTime(ago(5 * minute), now)).toBe("5분 전");
    expect(formatRelativeTime(ago(3 * 60 * minute), now)).toBe("3시간 전");
    expect(formatRelativeTime(ago(30 * 60 * minute), now)).toBe("어제");
    expect(formatRelativeTime(ago(4 * 24 * 60 * minute), now)).toBe("4일 전");
  });
  test("falls back to the date after a week", () => {
    const old = new Date(2026, 10, 1, 9, 30);
    expect(formatRelativeTime(old.toISOString(), now)).toBe("2026-11-01");
  });
  test("gives the date and time for the future and nothing for garbage", () => {
    const future = new Date(2026, 10, 30, 8, 0);
    expect(formatRelativeTime(future.toISOString(), now)).toBe("2026-11-30 08:00");
    expect(formatRelativeTime("nope", now)).toBe("");
  });
});

describe("formatDimensions", () => {
  test("joins width and height", () => {
    expect(formatDimensions(1024, 768)).toBe("1024 × 768");
    expect(formatDimensions(null, 768)).toBe("");
    expect(formatDimensions(1024, undefined)).toBe("");
  });
});
