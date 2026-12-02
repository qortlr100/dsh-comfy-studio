/**
 * DNS resolution, numeric IP classification, and address-pinned HTTP/HTTPS downloads for `@cs/image-provider`.
 * Prevents SSRF via hostnames resolving to loopback, link-local, unspecified, private, or multicast addresses
 * (including IPv4-mapped/compatible/NAT64 IPv6 encodings) and binds every download and redirect hop strictly to
 * the validated IP snapshot so DNS rebinding cannot occur between validation and socket connect.
 *
 * @module @cs/image-provider/ssrf
 */
import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";

/** One resolved IP address returned prior to connecting. */
export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

/** Injectable hostname resolver used to obtain all candidate IPs before dialing. */
export type LookupAddresses = (hostname: string) => Promise<ResolvedAddress[]>;

/** Policy controlling which non-public IP ranges are allowed for a download hop. */
export interface AddressPolicy {
  allowLoopback: boolean;
  allowPrivate: boolean;
}

const MAX_RESPONSE_BUFFER_STALL = 64;

/** Strip IPv6 brackets (`[::1]` -> `::1`). */
export function stripHostBrackets(hostname: string): string {
  return hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
}

/** Parse dotted-quad IPv4 strictly into four octets `0..255`. */
function parseIpv4(text: string): readonly [number, number, number, number] | null {
  const parts = text.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) return null;
    const value = Number(part);
    if (!Number.isInteger(value) || value < 0 || value > 255) return null;
    octets.push(value);
  }
  const [a, b, c, d] = octets;
  if (a === undefined || b === undefined || c === undefined || d === undefined) return null;
  return [a, b, c, d];
}

function parseHextets(part: string): number[] | null {
  if (part === "") return [];
  const pieces = part.split(":");
  const out: number[] = [];
  for (const piece of pieces) {
    if (!/^[0-9a-f]{1,4}$/i.test(piece)) return null;
    out.push(Number.parseInt(piece, 16));
  }
  return out;
}

/** Parse IPv6 address (with optional `::` compression and embedded IPv4 suffix) into 8 16-bit groups. */
function parseIpv6(text: string): readonly number[] | null {
  if (text.includes("%")) return null;
  let candidate = text;
  const lastColon = candidate.lastIndexOf(":");
  let embeddedIpv4: readonly [number, number, number, number] | null = null;
  if (lastColon !== -1 && candidate.slice(lastColon + 1).includes(".")) {
    embeddedIpv4 = parseIpv4(candidate.slice(lastColon + 1));
    if (embeddedIpv4 === null) return null;
    candidate = candidate.slice(0, lastColon);
    if (candidate.endsWith(":")) candidate = `${candidate}:`;
  }

  const dblIndex = candidate.indexOf("::");
  let head: number[];
  let tail: number[];
  if (dblIndex === -1) {
    const parsed = parseHextets(candidate);
    if (parsed === null) return null;
    head = parsed;
    tail = [];
  } else {
    if (candidate.indexOf("::", dblIndex + 2) !== -1) return null;
    const leftRaw = candidate.slice(0, dblIndex);
    const rightRaw = candidate.slice(dblIndex + 2);
    const leftParsed = parseHextets(leftRaw);
    const rightParsed = parseHextets(rightRaw);
    if (leftParsed === null || rightParsed === null) return null;
    head = leftParsed;
    tail = rightParsed;
  }

  const extra = embeddedIpv4 === null ? 0 : 2;
  const targetGroups = 8 - extra;
  if (dblIndex === -1 && head.length !== targetGroups) return null;
  if (dblIndex !== -1 && head.length + tail.length > targetGroups) return null;

  const zeros = dblIndex === -1 ? 0 : targetGroups - head.length - tail.length;
  const groups: number[] = [...head, ...Array.from({ length: zeros }, () => 0), ...tail];
  if (embeddedIpv4 !== null) {
    groups.push((embeddedIpv4[0] << 8) | embeddedIpv4[1], (embeddedIpv4[2] << 8) | embeddedIpv4[3]);
  }
  return groups.length === 8 ? groups : null;
}

function isDisallowedIpv4(
  [a, b]: readonly [number, number, number, number],
  policy: AddressPolicy,
): boolean {
  // Unspecified (`0.0.0.0/8`), link-local / cloud metadata (`169.254.0.0/16`), multicast/reserved (`224.0.0.0/3`).
  if (a === 0 || (a === 169 && b === 254) || a >= 224) return true;
  // Loopback (`127.0.0.0/8`).
  if (a === 127) return !policy.allowLoopback;
  // Private RFC1918 (`10/8`, `172.16/12`, `192.168/16`) and CGNAT (`100.64/10`).
  if (
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  ) {
    return !policy.allowPrivate;
  }
  return false;
}

/**
 * Determine whether a numeric IPv4 or IPv6 address must be blocked under the given policy.
 * Fails closed for unparseable addresses or IPv6 zone IDs (`%...`).
 */
export function isDisallowedIpAddress(ip: string, policy: AddressPolicy): boolean {
  const clean = stripHostBrackets(ip).trim();
  const v4 = parseIpv4(clean);
  if (v4 !== null) return isDisallowedIpv4(v4, policy);

  const v6 = parseIpv6(clean);
  if (v6 === null) return true;

  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = v6;
  // Unspecified `::` -> always blocked.
  if (
    g0 === 0 &&
    g1 === 0 &&
    g2 === 0 &&
    g3 === 0 &&
    g4 === 0 &&
    g5 === 0 &&
    g6 === 0 &&
    g7 === 0
  ) {
    return true;
  }
  // Loopback `::1`.
  if (
    g0 === 0 &&
    g1 === 0 &&
    g2 === 0 &&
    g3 === 0 &&
    g4 === 0 &&
    g5 === 0 &&
    g6 === 0 &&
    g7 === 1
  ) {
    return !policy.allowLoopback;
  }
  // IPv4-mapped `::ffff:w.x.y.z`, IPv4-compatible `::w.x.y.z`, and NAT64 `64:ff9b::w.x.y.z`.
  const isMapped =
    g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && (g5 === 0xffff || g5 === 0);
  const isNat64 = g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0;
  if (isMapped || isNat64) {
    return isDisallowedIpv4([(g6 >> 8) & 0xff, g6 & 0xff, (g7 >> 8) & 0xff, g7 & 0xff], policy);
  }
  // Link-local `fe80::/10` and multicast `ff00::/8`.
  if ((g0 & 0xffc0) === 0xfe80 || (g0 & 0xff00) === 0xff00) return true;
  // Unique local IPv6 (`fc00::/7`).
  if ((g0 & 0xfe00) === 0xfc00) return !policy.allowPrivate;
  // Site-local deprecated `fec0::/10`.
  if ((g0 & 0xffc0) === 0xfec0) return !policy.allowPrivate;
  return false;
}

/** Whether a literal host string directly identifies a private/internal IP (without DNS). */
export function isPrivateIpLiteral(hostname: string): boolean {
  const clean = stripHostBrackets(hostname).trim();
  return (
    isIP(clean) !== 0 && isDisallowedIpAddress(clean, { allowLoopback: true, allowPrivate: false })
  );
}

/** Resolve all IP addresses for a hostname (or accept literal IPv4/IPv6 without DNS). */
export async function defaultLookupAddresses(hostname: string): Promise<ResolvedAddress[]> {
  const clean = stripHostBrackets(hostname);
  const family = isIP(clean);
  if (family === 4 || family === 6) {
    return [{ address: clean, family }];
  }
  const results = await dnsLookup(clean, { all: true, verbatim: true });
  return results.map((entry) => ({
    address: entry.address,
    family: entry.family === 6 ? 6 : 4,
  }));
}

/**
 * Validate scheme, credentials, and resolved destination IPs for an output image download or redirect hop.
 * Rejects the target if ANY resolved address is disallowed under `policy`.
 */
export async function resolveAndValidateDownload(
  rawUrl: string,
  policy: AddressPolicy,
  lookupFn: LookupAddresses = defaultLookupAddresses,
): Promise<{ url: URL; addresses: ResolvedAddress[] }> {
  let target: URL;
  try {
    target = new URL(rawUrl);
  } catch {
    throw new Error("The image server returned a malformed output URL.");
  }
  if (target.protocol !== "http:" && target.protocol !== "https:") {
    throw new Error("The image server returned a non-HTTP output URL.");
  }
  if (target.username !== "" || target.password !== "") {
    throw new Error("The image server returned an output URL carrying embedded credentials.");
  }
  const hostname = stripHostBrackets(target.hostname);
  if (hostname === "" || hostname.includes("%")) {
    throw new Error("The image server returned a restricted output URL address.");
  }
  let addresses: ResolvedAddress[];
  try {
    addresses = await lookupFn(hostname);
  } catch (error) {
    throw new Error("Could not resolve image download host.", { cause: error });
  }
  if (addresses.length === 0) {
    throw new Error("Could not resolve image download host.");
  }
  for (const resolved of addresses) {
    if (isDisallowedIpAddress(resolved.address, policy)) {
      throw new Error("The image server returned a restricted output URL address.");
    }
  }
  return { url: target, addresses };
}

function buildPinnedLookup(addresses: readonly ResolvedAddress[]): LookupFunction {
  return (_hostname, options, callback) => {
    const first = addresses[0];
    if (first === undefined) {
      callback(new Error("No validated network address available."), "");
      return;
    }
    if (options.all === true) {
      callback(
        null,
        addresses.map((entry) => ({ address: entry.address, family: entry.family })),
      );
      return;
    }
    callback(null, first.address, first.family);
  };
}

function responseHeadersFromNode(res: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(res.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item);
    } else {
      headers.set(key, value);
    }
  }
  return headers;
}

function responseStreamFromNode(res: IncomingMessage): ReadableStream<Uint8Array> {
  let finished = false;
  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        res.on("data", (chunk: Buffer) => {
          if (finished) return;
          controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
          if ((controller.desiredSize ?? 1) <= 0) res.pause();
        });
        res.on("end", () => {
          if (finished) return;
          finished = true;
          controller.close();
        });
        res.on("error", (err) => {
          if (finished) return;
          finished = true;
          controller.error(err);
        });
        res.on("close", () => {
          if (!finished && !res.complete) {
            finished = true;
            controller.error(new Error("Download connection closed unexpectedly."));
          }
        });
      },
      pull() {
        res.resume();
      },
      cancel() {
        finished = true;
        res.destroy();
      },
    },
    { highWaterMark: MAX_RESPONSE_BUFFER_STALL },
  );
}

/**
 * Execute an HTTP/HTTPS GET request pinned strictly to `addresses` (never performing a second DNS lookup and
 * never following redirects automatically), returning a standard Fetch `Response`.
 */
export function fetchPinnedGet(
  url: URL,
  addresses: readonly ResolvedAddress[],
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    let settled = false;
    const isHttps = url.protocol === "https:";
    const cleanHost = stripHostBrackets(url.hostname);
    const pinnedLookup = buildPinnedLookup(addresses);
    const common = {
      method: "GET",
      headers,
      signal,
      agent: false,
      lookup: pinnedLookup,
    };

    const onResponse = (res: IncomingMessage): void => {
      if (settled) {
        res.destroy();
        return;
      }
      settled = true;
      const status = res.statusCode ?? 0;
      if (status < 200 || status > 599) {
        res.destroy();
        reject(new Error(`Unexpected HTTP status ${String(status)} while downloading image.`));
        return;
      }
      const webHeaders = responseHeadersFromNode(res);
      if (status === 204 || status === 205 || status === 304) {
        res.resume();
        resolve(new Response(null, { status, headers: webHeaders }));
        return;
      }
      resolve(new Response(responseStreamFromNode(res), { status, headers: webHeaders }));
    };

    const req = isHttps
      ? httpsRequest(
          url,
          {
            ...common,
            ...(isIP(cleanHost) === 0 ? { servername: cleanHost } : {}),
            rejectUnauthorized: true,
          },
          onResponse,
        )
      : httpRequest(url, common, onResponse);

    req.on("error", (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
    req.end();
  });
}
