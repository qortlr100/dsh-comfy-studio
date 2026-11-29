import { expect, test } from "vitest";
import { cx } from "./cx.ts";

test("cx joins the names that are set", () => {
  expect(cx("a", false, null, undefined, "", "b")).toBe("a b");
  expect(cx()).toBe("");
});
