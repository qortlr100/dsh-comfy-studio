// What `node scripts/dsh.ts` works out before it hands over to dsh: the order of the arguments, and which
// address `serve` tells dsh to listen on.
//
// dsh listens on loopback unless `--host` names one concrete address, and it refuses a wildcard
// (0.0.0.0, ::): every address of the machine would then reach an agent that can run tools. In a
// container the reverse proxy comes in over a container network, so dsh has to listen on the
// container's own address on that network, which is only known once the container runs.
// `CS_SERVE_HOST` says how to find it:
//
//   (unset)         nothing is passed: dsh listens on loopback
//   <address>       that address, as given
//   auto            the machine's one address that is not loopback; loopback when it has none
//   toward:<name>   the local address this machine uses to reach <name> (the proxy's host name):
//                   the right one when the container is on several networks
//
// Background: docs/ARCHITECTURE.md "접속과 배포".

import { createSocket } from "node:dgram";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { networkInterfaces } from "node:os";

/**
 * Put dsh's launcher options before the web app's. dsh reads `--patch` (and `--dump-config`) itself and hands the rest
 * to the web app, which ends with "unknown option '--patch'" when one comes after its own options (`--port`,
 * `--trusted-host` ...). A service's fixed arguments name the port first and the deployment adds its patch files
 * after them, so the order is put right here instead of being a rule each caller must know.
 * @param args - the arguments for dsh, in any order.
 * @returns the same arguments with every `--patch <file>`, `--patch=<file>` and `--dump-config` first, each group in
 *   its own order.
 */
export function launcherFirst(args: readonly string[]): string[] {
  const launcher: string[] = [];
  const rest: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (arg === "--patch" && index + 1 < args.length) {
      launcher.push(arg, args[index + 1] ?? "");
      index += 1;
    } else if (arg.startsWith("--patch=") || arg === "--dump-config") launcher.push(arg);
    else rest.push(arg);
  }
  return [...launcher, ...rest];
}

/** One address of a network interface, as far as the choice needs it. */
export interface LocalAddress {
  address: string;
  family: "IPv4" | "IPv6";
  internal: boolean;
}

const LOOPBACK = "127.0.0.1";
const WILDCARDS = new Set(["0.0.0.0", "::", "[::]", "*"]);

/** Every address of this machine's interfaces. */
export function localAddresses(): LocalAddress[] {
  return Object.values(networkInterfaces())
    .flatMap((list) => list ?? [])
    .map(({ address, family, internal }) => ({ address, family, internal }));
}

/**
 * The address for `auto`: the only one that is not loopback.
 * @param addresses - the machine's addresses.
 * @returns that address, or loopback when the machine has no other.
 * @throws when there are several: the caller has to say which network the proxy is on.
 */
export function onlyAddress(addresses: readonly LocalAddress[]): string {
  // IPv4 only: a link-local IPv6 address needs a zone and is of no use to a proxy.
  const outside = addresses.filter((entry) => entry.family === "IPv4" && !entry.internal);
  const [first, ...others] = outside;
  if (first === undefined) return LOOPBACK;
  if (others.length > 0) {
    throw new Error(
      `CS_SERVE_HOST=auto: this machine has several addresses (${outside
        .map((entry) => entry.address)
        .join(", ")}). Name one, or use CS_SERVE_HOST=toward:<the proxy's host name>.`,
    );
  }
  return first.address;
}

/**
 * Where a health check asks whether dsh answers: every address dsh may have been told to listen on. It can be any
 * address `CS_SERVE_HOST` accepts, IPv6 included, so all of the machine's are asked. A link-local IPv6 address is
 * left out: it cannot be written in a URL without its zone, and `serveHostArgs` never picks one by itself.
 * @param addresses - the machine's addresses.
 * @param port - the port dsh listens on.
 * @returns the URLs of the root path, IPv6 addresses in brackets.
 */
export function probeUrls(addresses: readonly LocalAddress[], port: number): string[] {
  return addresses
    .filter((entry) => entry.family === "IPv4" || !/^fe[89ab]/i.test(entry.address))
    .map((entry) =>
      entry.family === "IPv6"
        ? `http://[${entry.address}]:${port}/`
        : `http://${entry.address}:${port}/`,
    );
}

/** The local address the routing table picks for `target`. Nothing is sent: UDP connect only binds. */
function localAddressToward(target: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = createSocket(isIP(target) === 6 ? "udp6" : "udp4");
    socket.once("error", (error) => {
      socket.close();
      reject(error);
    });
    socket.connect(9, target, () => {
      const { address } = socket.address();
      socket.close();
      resolve(address);
    });
  });
}

export interface ServeHostOptions {
  /** How often the name of `toward:` is looked up before giving up; the proxy may start after us. */
  attempts?: number;
  /** Pause between two lookups. */
  pauseMs?: number;
  /** The machine's addresses; read from the system when absent. */
  addresses?: readonly LocalAddress[];
  /** Resolves a host name to an address; DNS when absent. */
  resolve?: (name: string) => Promise<string>;
  /** The local address used to reach an address; asked of the system when absent. */
  toward?: (address: string) => Promise<string>;
}

/**
 * The dsh arguments that `CS_SERVE_HOST` asks for.
 * @param spec - the value of `CS_SERVE_HOST`; undefined or empty when it is not set.
 * @param options - test seams and the patience of `toward:`.
 * @returns `["--host", address]`, or nothing when the variable is not set.
 * @throws for a wildcard, for an address that cannot be found, and for a name that does not resolve.
 */
export async function serveHostArgs(
  spec: string | undefined,
  options: ServeHostOptions = {},
): Promise<string[]> {
  const value = spec?.trim() ?? "";
  if (value === "") return [];
  if (WILDCARDS.has(value)) {
    throw new Error(
      `CS_SERVE_HOST=${value}: dsh does not listen on every address. ` +
        "Use auto, toward:<the proxy's host name>, or one concrete address.",
    );
  }
  if (value === "auto") return ["--host", onlyAddress(options.addresses ?? localAddresses())];
  if (value.startsWith("toward:")) {
    const name = value.slice("toward:".length);
    if (name === "") throw new Error("CS_SERVE_HOST=toward: needs a host name after the colon.");
    const resolve = options.resolve ?? (async (host) => (await lookup(host)).address);
    const toward = options.toward ?? localAddressToward;
    const attempts = options.attempts ?? 30;
    let last: unknown;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        return ["--host", await toward(isIP(name) === 0 ? await resolve(name) : name)];
      } catch (error) {
        last = error;
        await new Promise((done) => setTimeout(done, options.pauseMs ?? 1000));
      }
    }
    throw new Error(
      `CS_SERVE_HOST=${value}: no local address toward ${name} ` +
        `(${last instanceof Error ? last.message : String(last)}).`,
    );
  }
  if (isIP(value) === 0) {
    throw new Error(
      `CS_SERVE_HOST=${value}: not an address. Use auto, toward:<host name>, or an IP address.`,
    );
  }
  return ["--host", value];
}
