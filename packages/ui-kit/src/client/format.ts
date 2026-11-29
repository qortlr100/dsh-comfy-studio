// Pure formatting of sizes, durations and times for display. No DOM, no locale data: the output
// is fixed so a test reads the same on every machine. The Korean words are in `strings.ts`.
// Spec: docs/DESIGN.md "순수 함수".

import { strings } from "./strings.ts";

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function parseDate(iso: string | null | undefined): Date | null {
  if (iso == null) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

function datePart(date: Date): string {
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Format a byte count with a 1024 base: `512 B`, `1.5 KB`, `2.0 MB`.
 * @param bytes - the count.
 * @returns the text, or `""` for a missing, NaN or negative value.
 */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${String(Math.floor(bytes))} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1)} ${units[unit] ?? "TB"}`;
}

/**
 * Format seconds as `m:ss`, or `h:mm:ss` from an hour up.
 * @param seconds - the length; fractions are dropped.
 * @returns the text, or `""` for a missing, NaN or negative value.
 */
export function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return "";
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  return hours > 0
    ? `${String(hours)}:${pad(minutes)}:${pad(rest)}`
    : `${String(minutes)}:${pad(rest)}`;
}

/**
 * Format an instant as `2026-11-29 14:05` in the local time zone.
 * @param iso - an ISO 8601 text.
 * @returns the text, or `""` when it cannot be read.
 */
export function formatDateTime(iso: string | null | undefined): string {
  const date = parseDate(iso);
  if (date == null) return "";
  return `${datePart(date)} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * Format an instant relative to now: just now, minutes, hours, yesterday, days, then the date.
 * @param iso - an ISO 8601 text.
 * @param now - the reference instant. Default the current time.
 * @returns the text, or `""` when it cannot be read. A future time gives the date and time.
 */
export function formatRelativeTime(iso: string | null | undefined, now: Date = new Date()): string {
  const date = parseDate(iso);
  if (date == null) return "";
  const diff = now.getTime() - date.getTime();
  if (diff < 0) return formatDateTime(iso);
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return strings.format.justNow;
  if (minutes < 60) return strings.format.minutesAgo(minutes);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return strings.format.hoursAgo(hours);
  const days = Math.floor(hours / 24);
  if (days === 1) return strings.format.yesterday;
  if (days < 7) return strings.format.daysAgo(days);
  return datePart(date);
}

/**
 * Format pixel dimensions as `1024 × 768`.
 * @param width - the width.
 * @param height - the height.
 * @returns the text, or `""` when either is missing.
 */
export function formatDimensions(
  width: number | null | undefined,
  height: number | null | undefined,
): string {
  if (width == null || height == null) return "";
  return `${String(width)} × ${String(height)}`;
}
