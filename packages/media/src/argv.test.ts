import { describe, expect, it } from "vitest";
import { num } from "./argv.ts";

describe("num", () => {
  it("prints ordinary numbers as String does", () => {
    expect(num(0)).toBe("0");
    expect(num(2)).toBe("2");
    expect(num(0.667)).toBe("0.667");
    expect(num(900)).toBe("900");
    expect(num(-1.5)).toBe("-1.5");
  });

  it("never uses exponent notation, for a tiny or a huge value", () => {
    expect(String(1e-7)).toBe("1e-7");
    expect(num(1e-7)).toBe("0");
    expect(num(0.000_001)).toBe("0.000001");
    expect(num(2.5e-6)).toBe("0.000003");
    expect(num(-1e-9)).toBe("0");
    expect(String(1e21)).toBe("1e+21");
    expect(num(1e21)).toBe("1000000000000000000000");
    expect(num(1.5e22)).toBe("15000000000000000000000");
    expect(num(123_456_789.123_456_7)).toBe("123456789.123457");
  });

  it("refuses what is not a finite number", () => {
    expect(() => num(Number.NaN)).toThrow(RangeError);
    expect(() => num(Infinity)).toThrow(RangeError);
  });
});
