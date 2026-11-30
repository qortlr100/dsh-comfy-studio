// A container health check: does dsh answer on this machine?
//
//   node scripts/health.ts [port]     exit 0 when dsh answers, 1 otherwise
//
// dsh listens on one address (see serve-host.ts), which this script does not know, so it asks
// every IPv4 address of the machine. Without a session dsh answers 401, and that is an answer:
// the check has no login and only asks whether the server is there.

import { networkInterfaces } from "node:os";

const port = Number(process.argv[2] ?? 3080);
const addresses = Object.values(networkInterfaces())
  .flatMap((list) => list ?? [])
  .filter((entry) => entry.family === "IPv4")
  .map((entry) => entry.address);

async function answers(address: string): Promise<void> {
  const response = await fetch(`http://${address}:${port}/`, {
    signal: AbortSignal.timeout(4000),
  });
  if (response.status >= 500) throw new Error(`status ${response.status}`);
}

try {
  await Promise.any(addresses.map(answers));
} catch {
  process.exitCode = 1;
}
