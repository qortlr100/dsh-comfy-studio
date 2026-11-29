import { expect, test } from "vitest";
import { clampNumber, decimalPlaces, parseNumber, stepNumber } from "./number-field.ts";

test("parseNumber reads finished numbers and refuses unfinished text", () => {
  expect(parseNumber("12")).toBe(12);
  expect(parseNumber(" -3.5 ")).toBe(-3.5);
  expect(parseNumber("+4")).toBe(4);
  expect(parseNumber(".5")).toBe(0.5);
  expect(parseNumber("1.")).toBe(1);
  expect(parseNumber("")).toBeNull();
  expect(parseNumber("   ")).toBeNull();
  expect(parseNumber("-")).toBeNull();
  expect(parseNumber(".")).toBeNull();
  expect(parseNumber("abc")).toBeNull();
  expect(parseNumber("1,5")).toBeNull();
  expect(parseNumber("1e5")).toBeNull();
});

test("decimalPlaces counts the digits after the point", () => {
  expect(decimalPlaces(1)).toBe(0);
  expect(decimalPlaces(0.25)).toBe(2);
  expect(decimalPlaces(0.1)).toBe(1);
  expect(decimalPlaces(1e-7)).toBe(7);
  expect(decimalPlaces(1e21)).toBe(0);
});

test("clampNumber holds a number to min, max and integer", () => {
  expect(clampNumber(5, { min: 1, max: 10 })).toBe(5);
  expect(clampNumber(-5, { min: 1, max: 10 })).toBe(1);
  expect(clampNumber(50, { min: 1, max: 10 })).toBe(10);
  expect(clampNumber(2.6, { integer: true })).toBe(3);
  expect(clampNumber(2.4, { integer: true })).toBe(2);
  // Rounding must not leave the range.
  expect(clampNumber(1.2, { integer: true, min: 1.5 })).toBe(2);
  expect(clampNumber(9.9, { integer: true, max: 9.5 })).toBe(9);
  expect(clampNumber(0.5)).toBe(0.5);
});

test("clampNumber removes float noise", () => {
  expect(clampNumber(0.1 + 0.2)).toBe(0.3);
  expect(clampNumber(0.1 + 0.2, { step: 0.1 })).toBe(0.3);
});

test("stepNumber steps without float drift", () => {
  expect(stepNumber(0.1, 1, { step: 0.1 })).toBe(0.2);
  expect(stepNumber(0.2, 1, { step: 0.1 })).toBe(0.3);
  expect(stepNumber(0.3, -1, { step: 0.1 })).toBe(0.2);
  expect(stepNumber(0.1 + 0.2, 1, { step: 0.1 })).toBe(0.4);
  expect(stepNumber(1.005, 1, { step: 0.01 })).toBe(1.015);
});

test("stepNumber defaults to a step of 1 and moves ten with big", () => {
  expect(stepNumber(5, 1)).toBe(6);
  expect(stepNumber(5, -1)).toBe(4);
  expect(stepNumber(5, 1, {}, true)).toBe(15);
  expect(stepNumber(5, -1, { step: 0.5 }, true)).toBe(0);
});

test("stepNumber stops at the limits and starts an empty field from 0", () => {
  expect(stepNumber(9, 1, { max: 10 }, true)).toBe(10);
  expect(stepNumber(2, -1, { min: 1 }, true)).toBe(1);
  expect(stepNumber(null, 1)).toBe(1);
  expect(stepNumber(null, -1)).toBe(-1);
  expect(stepNumber(null, 1, { min: 5 })).toBe(6);
});

test("stepNumber keeps a whole number whole when integer is set", () => {
  expect(stepNumber(1, 1, { integer: true, step: 0.5 })).toBe(2);
});
