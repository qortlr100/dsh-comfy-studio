// A container health check: does dsh answer on this machine?
//
//   node scripts/health.ts [port]     exit 0 when dsh answers, 1 otherwise
//
// dsh listens on one address (see serve-host.ts), which this script does not know, so it asks
// every address of the machine, IPv4 and IPv6. Without a session dsh answers 401, and that is an
// answer: the check has no login and only asks whether the server is there.

import { localAddresses, probeUrls } from "./serve-host.ts";

const port = Number(process.argv[2] ?? 3080);

async function answers(url: string): Promise<void> {
  const response = await fetch(url, { signal: AbortSignal.timeout(4000) });
  if (response.status >= 500) throw new Error(`status ${response.status}`);
}

try {
  await Promise.any(probeUrls(localAddresses(), port).map(answers));
} catch {
  process.exitCode = 1;
}
