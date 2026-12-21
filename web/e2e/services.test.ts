// The browser suite cleans up after itself (console#137): against real
// podman, skift and mill, so it runs from `make e2e` under
// e2e/vitest.config.ts, not from `pnpm test`. Each run under test is owned
// by a child process: a real Playwright runner (testdata/signal/) for the
// signal tests, and a bare holder (testdata/hold-services.mjs) for the
// rest. Every child gets a TMPDIR of the test's own, so "no temp directory
// left" and "no process left" can be checked without seeing the parallel
// runs other sessions may have going.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { checkDiskSpace, sweepLeftovers, waitForListenAddr, waitForSocket } from "./services";
import globalSetup from "./global-setup";

const __dirname = dirname(fileURLToPath(import.meta.url));
const HOLDER = join(__dirname, "testdata", "hold-services.mjs");
const SIGNAL_CONFIG = join(__dirname, "testdata", "signal", "playwright.config.ts");
const PLAYWRIGHT_CLI = createRequire(import.meta.url).resolve("@playwright/test/cli");

interface Held {
  child: ChildProcess;
  tmp: string;
  containerName: string;
  dir: string;
  error?: string;
}

const children: ChildProcess[] = [];
const tmps: string[] = [];

afterEach(() => {
  for (const c of children.splice(0)) {
    if (c.exitCode !== null || c.signalCode !== null) continue;
    try {
      process.kill(-c.pid!, "SIGKILL"); // a detached runner leads its own group
    } catch {
      c.kill("SIGKILL");
    }
  }
  // Anything a test left (it failed partway) goes through the sweep, whose
  // owner is now dead.
  sweepLeftovers();
  for (const t of tmps.splice(0)) rmSync(t, { recursive: true, force: true });
});

// testTmp makes a TMPDIR for one child. It is short and under /tmp: the
// run's unix sockets live beneath it, and macOS caps a socket path at 104
// bytes.
function testTmp(): string {
  const tmp = mkdtempSync("/tmp/svc-test-");
  tmps.push(tmp);
  return tmp;
}

// start runs a child with its own TMPDIR and resolves once its stdout has
// shown every marker, with the run it reported as JSON on the line starting
// with `report`.
function start(args: string[], opts: { report: string; markers?: string[]; detached?: boolean }): Promise<Held> {
  const tmp = testTmp();
  const child = spawn(process.execPath, args, {
    env: { ...process.env, TMPDIR: tmp },
    stdio: ["ignore", "pipe", "inherit"],
    detached: opts.detached,
    cwd: join(__dirname, ".."),
  });
  children.push(child);
  return new Promise((resolve, reject) => {
    let out = "";
    let done = false;
    child.stdout!.on("data", (c: Buffer) => {
      out += c.toString();
      const lines = out.split("\n");
      const line = lines.find((l) => l.startsWith(opts.report));
      if (done || !line || !(opts.markers ?? []).every((m) => lines.some((l) => l.includes(m)))) return;
      done = true;
      resolve({ child, tmp, ...JSON.parse(line.slice(line.indexOf("{"))) });
    });
    child.once("exit", (code, signal) => {
      if (!done) reject(new Error(`child exited (${signal ?? code}) before reporting: ${out}`));
    });
  });
}

// hold starts the bare holder, which reports its run as a bare JSON line.
function hold(args: string[] = []): Promise<Held> {
  return start([HOLDER, ...args], { report: "{" });
}

// runPlaywright starts a real Playwright runner on the signal config and
// resolves once its global setup has started services and its test is
// running. Detached, so it leads a process group the way a terminal's
// foreground job does, and Ctrl-C can be sent to the whole group.
function runPlaywright(): Promise<Held> {
  return start([PLAYWRIGHT_CLI, "test", "--config", SIGNAL_CONFIG], {
    report: "HELD ",
    markers: ["WAITING"],
    detached: true,
  });
}

function exited(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((r) => child.once("exit", () => r()));
}

function containerExists(name: string): boolean {
  try {
    execFileSync("podman", ["container", "exists", name]);
    return true;
  } catch {
    return false;
  }
}

function containersOwnedBy(pid: number): string[] {
  return execFileSync("podman", ["ps", "-a", "-q", "--filter", `label=steading-e2e.owner-pid=${pid}`])
    .toString()
    .split("\n")
    .filter(Boolean);
}

function processesNaming(path: string): string[] {
  try {
    return execFileSync("pgrep", ["-fl", "--", path]).toString().split("\n").filter(Boolean);
  } catch {
    return [];
  }
}

// expectNothingLeft is the whole claim for one run: no container, no
// process naming the test's TMPDIR, and no run directory under it. (The
// podman CLI keeps a storage-run-<uid> directory of its own there.)
function expectNothingLeft(h: Held): void {
  if (h.containerName) expect(containerExists(h.containerName)).toBe(false);
  expect(containersOwnedBy(h.child.pid!)).toEqual([]);
  expect(processesNaming(h.tmp)).toEqual([]);
  expect(readdirSync(h.tmp).filter((n) => n.startsWith("steading-e2e-"))).toEqual([]);
}

// expectRunning is the opposite, before a run is stopped: its container
// and both of its services are up.
function expectRunning(h: Held): void {
  expect(containerExists(h.containerName)).toBe(true);
  expect(processesNaming(h.dir).length).toBeGreaterThanOrEqual(2); // skift serve and mill serve
}

describe("services", () => {
  it("keeps Postgres off disk: the container mounts no volume", async () => {
    const h = await hold();
    const mounts = JSON.parse(execFileSync("podman", ["inspect", "--format", "{{json .Mounts}}", h.containerName]).toString()) as {
      Type: string;
    }[];
    expect(mounts.filter((m) => m.Type === "volume")).toEqual([]);
    h.child.kill("SIGTERM");
    await exited(h.child);
    expectNothingLeft(h);
  });

  it("a Playwright run stopped by Ctrl-C (SIGINT to its process group) leaves no container, process or temp directory", async () => {
    const h = await runPlaywright();
    expectRunning(h);

    process.kill(-h.child.pid!, "SIGINT");
    await exited(h.child);

    expectNothingLeft(h);
  });

  it("a Playwright run whose runner alone gets SIGTERM leaves no container, process or temp directory", async () => {
    const h = await runPlaywright();
    expectRunning(h);

    h.child.kill("SIGTERM");
    await exited(h.child);

    expect(h.child.signalCode).toBe("SIGTERM"); // the runner still dies of the signal
    expectNothingLeft(h);
  });

  it("a run whose owner alone has SIGINT, and no other handler, still dies of it and leaves nothing", async () => {
    const h = await hold();
    expectRunning(h);

    h.child.kill("SIGINT");
    await exited(h.child);

    expect(h.child.signalCode).toBe("SIGINT");
    expectNothingLeft(h);
  });

  it("a run whose setup fails after Postgres starts leaves no container, process or temp directory", async () => {
    // skift migrate and skift serve succeed; mill cannot spawn, an `error`
    // event rather than a throw — the crash console#134 hit.
    const h = await hold(["--mill-bin", "/nonexistent/mill"]);
    await exited(h.child);

    expect(h.error).toMatch(/ENOENT/);
    expect(h.child.exitCode).toBe(1);
    expectNothingLeft(h);
  });

  it("a binary that cannot spawn rejects the wait for it, instead of crashing the process", async () => {
    // Unheard, the `error` event would be an uncaught exception that ends
    // this test process; global setup waits on steading the first way and
    // startServices waits on skift and mill the second.
    await expect(waitForListenAddr(spawn("/nonexistent/steading"), 5000)).rejects.toThrow(/ENOENT/);
    await expect(waitForSocket("/nonexistent/sock", 5000, spawn("/nonexistent/skift"))).rejects.toThrow(/ENOENT/);
  });

  it("sweeps a leftover whose owner is dead, and leaves one whose owner is alive", async () => {
    const [dead, alive] = await Promise.all([hold(), hold()]);
    // SIGKILL leaves the owner no chance to clean up: its container,
    // skift serve and mill serve all outlive it.
    dead.child.kill("SIGKILL");
    await exited(dead.child);
    expectRunning(dead);

    const swept = sweepLeftovers();

    expect(swept.containers).toContain(dead.containerName);
    expectNothingLeft(dead);
    expect(swept.containers).not.toContain(alive.containerName);
    expectRunning(alive);

    alive.child.kill("SIGTERM");
    await exited(alive.child);
    expectNothingLeft(alive);
  });

  it("sweeps run directories by their owner file, and old unowned ones nothing names", async () => {
    const tmp = testTmp();
    const gone = spawn("true");
    await exited(gone);
    const hourAndMore = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const dir = (name: string, owner?: object, old = false): string => {
      const d = join(tmp, `steading-e2e-${name}`);
      mkdirSync(d);
      if (owner) writeFileSync(join(d, "owner.json"), JSON.stringify(owner));
      if (old) utimesSync(d, hourAndMore, hourAndMore);
      return d;
    };
    const deadOwner = dir("dead-owner", { pid: gone.pid, host: hostname() });
    const liveOwner = dir("live-owner", { pid: process.pid, host: hostname() }, true);
    const otherHost = dir("other-host", { pid: gone.pid, host: `not-${hostname()}` }, true);
    const unownedOld = dir("unowned-old", undefined, true);
    const unownedFresh = dir("unowned-fresh");
    const unownedNamed = dir("unowned-named", undefined, true);
    // A process naming the directory, as a run's skift serve would; the
    // trailing `true` keeps the shell from exec-ing sleep and dropping it.
    const naming = spawn("/bin/sh", ["-c", "sleep 60; true", unownedNamed]);
    children.push(naming);
    utimesSync(unownedNamed, hourAndMore, hourAndMore);

    const before = process.env.TMPDIR;
    process.env.TMPDIR = tmp;
    let swept;
    try {
      swept = sweepLeftovers();
    } finally {
      process.env.TMPDIR = before;
    }

    expect(swept.dirs.sort()).toEqual([deadOwner, unownedOld].sort());
    // (The sweep's own podman call leaves podman's storage-run-<uid> here.)
    expect(readdirSync(tmp).filter((n) => n.startsWith("steading-e2e-")).sort()).toEqual(
      [liveOwner, otherHost, unownedFresh, unownedNamed].map((d) => d.slice(tmp.length + 1)).sort(),
    );
    expect(naming.exitCode).toBeNull(); // the process naming a kept directory is left alone
  });

  it("fails at once, naming the free space and how to reclaim it, when disk is short", () => {
    expect(() => checkDiskSpace(0)).not.toThrow();
    expect(() => checkDiskSpace(Number.MAX_SAFE_INTEGER)).toThrow(
      /podman's storage has [\d.]+GB free, below the [\d.]+GB .*podman system df -v.*podman volume prune -f/,
    );
  });

  it("global setup checks the disk before starting anything, and names a malformed threshold", async () => {
    const before = process.env.STEADING_E2E_MIN_FREE_MB;
    try {
      process.env.STEADING_E2E_MIN_FREE_MB = String(Number.MAX_SAFE_INTEGER);
      const start = Date.now();
      await expect(globalSetup()).rejects.toThrow(/below the .* the browser suite needs/);
      expect(Date.now() - start).toBeLessThan(10000);
      expect(containersOwnedBy(process.pid)).toEqual([]);

      process.env.STEADING_E2E_MIN_FREE_MB = "2gb";
      await expect(globalSetup()).rejects.toThrow(/STEADING_E2E_MIN_FREE_MB must be a number of megabytes, not "2gb"/);
    } finally {
      if (before === undefined) delete process.env.STEADING_E2E_MIN_FREE_MB;
      else process.env.STEADING_E2E_MIN_FREE_MB = before;
    }
  });
});
