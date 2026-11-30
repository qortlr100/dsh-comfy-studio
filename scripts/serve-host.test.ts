import { describe, expect, it } from "vitest";
import {
  launcherFirst,
  onlyAddress,
  probeUrls,
  serveHostArgs,
  type LocalAddress,
} from "./serve-host.ts";

const loopback: LocalAddress = { address: "127.0.0.1", family: "IPv4", internal: true };
const bridge: LocalAddress = { address: "172.18.0.5", family: "IPv4", internal: false };
const second: LocalAddress = { address: "172.19.0.7", family: "IPv4", internal: false };
const linkLocal: LocalAddress = { address: "fe80::1", family: "IPv6", internal: false };

describe("launcherFirst", () => {
  it("moves every patch file and --dump-config before the web app's options, keeping each order", () => {
    expect(
      launcherFirst([
        "--no-open",
        "--port",
        "3080",
        "--trusted-host",
        "studio.example.com",
        "--patch",
        "/config/a.yml",
        "--patch=/config/b.yml",
        "--dump-config",
      ]),
    ).toEqual([
      "--patch",
      "/config/a.yml",
      "--patch=/config/b.yml",
      "--dump-config",
      "--no-open",
      "--port",
      "3080",
      "--trusted-host",
      "studio.example.com",
    ]);
  });

  it("leaves arguments without launcher options as they are, and a --patch without a file where it is", () => {
    expect(launcherFirst(["--no-open", "--port", "0"])).toEqual(["--no-open", "--port", "0"]);
    expect(launcherFirst(["--port", "0", "--patch"])).toEqual(["--port", "0", "--patch"]);
  });
});

describe("onlyAddress", () => {
  it("picks the one address that is not loopback", () => {
    expect(onlyAddress([loopback, bridge, linkLocal])).toBe("172.18.0.5");
  });

  it("falls back to loopback on a machine without a network", () => {
    expect(onlyAddress([loopback])).toBe("127.0.0.1");
  });

  it("refuses to guess between several", () => {
    expect(() => onlyAddress([loopback, bridge, second])).toThrow(/172\.18\.0\.5, 172\.19\.0\.7/);
  });
});

describe("probeUrls", () => {
  it("asks every address dsh may listen on, IPv6 in brackets, link-local left out", () => {
    const unique: LocalAddress = { address: "fd00::3", family: "IPv6", internal: false };
    const loopback6: LocalAddress = { address: "::1", family: "IPv6", internal: true };
    expect(probeUrls([loopback, bridge, loopback6, unique, linkLocal], 3080)).toEqual([
      "http://127.0.0.1:3080/",
      "http://172.18.0.5:3080/",
      "http://[::1]:3080/",
      "http://[fd00::3]:3080/",
    ]);
  });
});

describe("serveHostArgs", () => {
  it("passes nothing when the variable is not set", async () => {
    expect(await serveHostArgs(undefined)).toEqual([]);
    expect(await serveHostArgs("  ")).toEqual([]);
  });

  it("passes a concrete address as given", async () => {
    expect(await serveHostArgs("10.0.0.3")).toEqual(["--host", "10.0.0.3"]);
    expect(await serveHostArgs("fd00::3")).toEqual(["--host", "fd00::3"]);
  });

  it("refuses a wildcard and a value that is no address", async () => {
    await expect(serveHostArgs("0.0.0.0")).rejects.toThrow(/every address/);
    await expect(serveHostArgs("::")).rejects.toThrow(/every address/);
    await expect(serveHostArgs("studio.example.com")).rejects.toThrow(/not an address/);
  });

  it("resolves auto from the machine's addresses", async () => {
    expect(await serveHostArgs("auto", { addresses: [loopback, bridge] })).toEqual([
      "--host",
      "172.18.0.5",
    ]);
  });

  it("asks for the local address toward a named host", async () => {
    const asked: string[] = [];
    const args = await serveHostArgs("toward:proxy", {
      resolve: (name) => {
        asked.push(name);
        return Promise.resolve("172.19.0.2");
      },
      toward: (address) => Promise.resolve(address === "172.19.0.2" ? "172.19.0.7" : "wrong"),
    });
    expect(args).toEqual(["--host", "172.19.0.7"]);
    expect(asked).toEqual(["proxy"]);
  });

  it("keeps asking while the name does not resolve yet, then gives up", async () => {
    let calls = 0;
    const late = await serveHostArgs("toward:proxy", {
      pauseMs: 1,
      resolve: () => {
        calls += 1;
        return calls < 3 ? Promise.reject(new Error("ENOTFOUND")) : Promise.resolve("172.19.0.2");
      },
      toward: () => Promise.resolve("172.19.0.7"),
    });
    expect(late).toEqual(["--host", "172.19.0.7"]);
    expect(calls).toBe(3);
    await expect(
      serveHostArgs("toward:proxy", {
        attempts: 2,
        pauseMs: 1,
        resolve: () => Promise.reject(new Error("ENOTFOUND")),
      }),
    ).rejects.toThrow(/no local address toward proxy \(ENOTFOUND\)/);
    await expect(serveHostArgs("toward:")).rejects.toThrow(/needs a host name/);
  });
});
