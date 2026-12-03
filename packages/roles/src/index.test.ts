/**
 * The roles plugin registers its call guard with the project layer while it is up, and removes it when it goes down.
 */
import type { AgentCallGuard } from "@cs/project";
import { standIn } from "@cs/project/testing/support";
import { Context } from "@deepseek-ai/cordis";
import { afterEach, expect, it } from "vitest";
import * as roles from "./index.ts";

const contexts: Context[] = [];

afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose();
});

it("registers refuseCall with csProject for the plugin's lifetime", async () => {
  const context = new Context();
  contexts.push(context);
  const guards = new Set<AgentCallGuard>();
  context.provide(
    "csProject",
    standIn({
      registerCallGuard(guard: AgentCallGuard) {
        guards.add(guard);
        return () => {
          guards.delete(guard);
        };
      },
    }),
  );
  const fiber = context.plugin(roles);
  await fiber.await();
  expect([...guards]).toEqual([roles.refuseCall]);
  await fiber.dispose();
  expect(guards.size).toBe(0);
});
