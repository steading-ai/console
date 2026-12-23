// The browser suite cleans up after itself (console#137): against real
// podman, skift and mill, so it runs from `make e2e` under
// e2e/vitest.config.ts, not from `pnpm test`. Each run under test is owned
// by a child process: a real Playwright runner (testdata/signal/) for the
// signal tests, and a bare holder (testdata/hold-services.mjs) for the
// rest. Every child gets a TMPDIR of the test's own, so "no temp directory
// left" and "no process left" can be checked without seeing the parallel
// runs other sessions may have going.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { hostname } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { checkDiskSpace, reap, spawnService, sweepLeftovers, waitForListenAddr, waitForSocket } from "./services";
import globalSetup from "./global-setup";

const __dirname = dirname(fileURLToPath(import.meta.url));
const HOLDER = join(__dirname, "testdata", "hold-services.mjs");
const SPAWN_SERVICE = join(__dirname, "testdata", "spawn-service.mjs");
// Where the runs these tests start keep their service logs (vitest.config.ts
// points it at a temp folder of its own).
const KEPT_LOGS = process.env.STEADING_E2E_SERVICE_LOGS!;
// The kept log folders that appeared since `before`, a listing from earlier.
const keptSince = (before: readonly string[]) => (existsSync(KEPT_LOGS) ? readdirSync(KEPT_LOGS) : []).filter((d) => !before.includes(d));
const keptNow = () => (existsSync(KEPT_LOGS) ? readdirSync(KEPT_LOGS) : []);
afterAll(() => rmSync(KEPT_LOGS, { recursive: true, force: true }));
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

afterEach(async () => {
  const killed = children.splice(0).filter((c) => c.exitCode === null && c.signalCode === null);
  for (const c of killed) {
    try {
      process.kill(-c.pid!, "SIGKILL"); // a detached runner leads its own group
    } catch {
      c.kill("SIGKILL");
    }
  }
  // Until it is waited on, a killed child is a zombie, which still counts as
  // alive to the sweep's owner check.
  await Promise.all(killed.map(exited));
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
function start(
  args: string[],
  opts: { report: string; markers?: string[]; detached?: boolean; env?: Record<string, string> },
): Promise<Held> {
  const tmp = testTmp();
  const child = spawn(process.execPath, args, {
    env: { ...process.env, ...opts.env, TMPDIR: tmp },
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
// resolves once its global setup has started services and, by default, its
// test is running; with inSetup, while global setup is still holding.
// Detached, so it leads a process group the way a terminal's foreground job
// does, and Ctrl-C can be sent to the whole group.
function runPlaywright(opts: { inSetup?: boolean } = {}): Promise<Held> {
  return start([PLAYWRIGHT_CLI, "test", "--config", SIGNAL_CONFIG], {
    report: "HELD ",
    markers: opts.inSetup ? [] : ["WAITING"],
    detached: true,
    env: opts.inSetup ? { SIGNAL_HOLD_SETUP: "1" } : {},
  });
}

// The fixture's test and its held setup each wait 80s; a runner that dies
// of a signal well inside that did not just run to its end.
const PROMPT_MS = 20000;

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

    const signaled = Date.now();
    process.kill(-h.child.pid!, "SIGINT");
    await exited(h.child);

    expect(h.child.exitCode).toBe(130); // Playwright's own answer to SIGINT
    expect(Date.now() - signaled).toBeLessThan(PROMPT_MS);
    expectNothingLeft(h);
  });

  it("a Playwright run stopped by Ctrl-C during global setup leaves no container, process or temp directory", async () => {
    // Before setup returns, global teardown has no state to read: only the
    // reaper can clean up.
    const h = await runPlaywright({ inSetup: true });
    expectRunning(h);

    const signaled = Date.now();
    process.kill(-h.child.pid!, "SIGINT");
    await exited(h.child);

    expect(h.child.exitCode).toBe(130);
    expect(Date.now() - signaled).toBeLessThan(PROMPT_MS);
    expectNothingLeft(h);
  });

  it("a Playwright run whose runner alone gets SIGTERM leaves no container, process or temp directory", async () => {
    const h = await runPlaywright();
    expectRunning(h);

    const signaled = Date.now();
    h.child.kill("SIGTERM");
    await exited(h.child);

    expect(h.child.signalCode).toBe("SIGTERM"); // the runner still dies of the signal
    expect(Date.now() - signaled).toBeLessThan(PROMPT_MS);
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
    const before = keptNow();
    const h = await hold(["--mill-bin", "/nonexistent/mill"]);
    await exited(h.child);

    expect(h.error).toMatch(/ENOENT/);
    expect(h.child.exitCode).toBe(1);
    expectNothingLeft(h);
    // console#146: the failed run's service logs were kept before its folder
    // went, skift's and mill's: mill's says it never started.
    const kept = keptSince(before);
    expect(kept, "one kept log folder for the failed run").toHaveLength(1);
    expect(readFileSync(join(KEPT_LOGS, kept[0], "skift.log"), "utf8")).toMatch(/skift \(pid \d+\) started by/);
    expect(readFileSync(join(KEPT_LOGS, kept[0], "mill.log"), "utf8")).toMatch(/mill spawn failed, started by .*\/nonexistent\/mill/);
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
    // Processes are matched on a directory's name alone, machine-wide, so
    // each name carries this run's own suffix: a parallel session's copy of
    // this test can never match these.
    const tag = randomBytes(4).toString("hex");
    const dir = (name: string, owner?: object, old = false): string => {
      const d = join(tmp, `steading-e2e-${name}-${tag}`);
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
    const unownedRespelled = dir("unowned-respelled", undefined, true);
    // A process naming a directory and holding, as a run's skift serve
    // would: one node process, so a signal ends all of it.
    const nameIt = (d: string) => {
      const p = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)", d]);
      children.push(p);
      return p;
    };
    // The sweep reads the directories through their real path, which on
    // macOS is /private/tmp/... while tmp is /tmp/... (on Linux the two are
    // one spelling). One directory is named through the sweep's spelling,
    // the other through the other one: both are named, so both are kept.
    const sweepTmp = realpathSync(tmp);
    const naming = nameIt(join(sweepTmp, basename(unownedNamed)));
    const respelled = nameIt(unownedRespelled);
    const deadOwnersService = nameIt(deadOwner);
    // A container labeled with the dead owner's directory but owned by this
    // live process: the directory goes, and the container must not. It is
    // never started, and --image-volume ignore keeps it from making a volume.
    const container = `steading-e2e-dirsweep-${tag}`;

    let swept;
    let containerKept;
    const before = process.env.TMPDIR;
    try {
      execFileSync("podman", [
        "create",
        "--name",
        container,
        "--image-volume",
        "ignore",
        "--label",
        "steading-e2e",
        "--label",
        `steading-e2e.owner-pid=${process.pid}`,
        "--label",
        `steading-e2e.owner-host=${hostname()}`,
        "--label",
        `steading-e2e.dir=${deadOwner}`,
        "docker.io/library/postgres",
      ]);
      process.env.TMPDIR = sweepTmp;
      swept = sweepLeftovers();
      containerKept = containerExists(container);
    } finally {
      // Assigning undefined would store the string "undefined".
      if (before === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = before;
      execFileSync("podman", ["rm", "-f", "-v", "-i", container], { stdio: "ignore" });
    }
    await Promise.race([exited(deadOwnersService), new Promise((r) => setTimeout(r, 5000))]);

    expect(swept.dirs.map((d) => basename(d)).sort()).toEqual([deadOwner, unownedOld].map((d) => basename(d)).sort());
    // (The sweep's own podman call leaves podman's storage-run-<uid> here.)
    expect(readdirSync(tmp).filter((n) => n.startsWith("steading-e2e-")).sort()).toEqual(
      [liveOwner, otherHost, unownedFresh, unownedNamed, unownedRespelled].map((d) => basename(d)).sort(),
    );
    expect(naming.exitCode).toBeNull(); // a process naming a kept directory is left alone
    expect(respelled.exitCode).toBeNull();
    expect(deadOwnersService.signalCode).toBe("SIGTERM"); // the one naming a swept directory is stopped
    expect(containerKept).toBe(true); // a directory sweep never removes a container
  });

  it("fails at once, naming the free space and how to reclaim it, when disk is short", () => {
    expect(() => checkDiskSpace(0)).not.toThrow();
    expect(() => checkDiskSpace(Number.MAX_SAFE_INTEGER)).toThrow(
      /podman's storage has [\d.]+GB free, below the [\d.]+GB .*podman system df -v.*podman volume prune -f.*podman rm -f -v/,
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

  // console#146: a service a spec starts must outlive the Playwright
  // worker that started it, which exits after any test fails. On a pipe to
  // that worker, a server dies on its next write; on a file, it lives on.
  it("a service started with spawnService outlives the process that started it, and keeps logging to its file", async () => {
    const dir = mkdtempSync(join(realpathSync(process.env.TMPDIR ?? "/tmp"), "spawn-service-"));
    tmps.push(dir);
    let pid: number | undefined;
    try {
      // The starter prints the service's pid and exits, as a worker does
      // after a test fails.
      const out = execFileSync(process.execPath, [SPAWN_SERVICE, dir]).toString();
      pid = (JSON.parse(out.trim().split("\n").pop()!) as { pid: number }).pid;
      const log = join(dir, "service-logs", "ticker.log");
      const ticks = () => (existsSync(log) ? (readFileSync(log, "utf8").match(/^tick$/gm) ?? []).length : 0);
      await expect.poll(ticks, { timeout: 10_000 }).toBeGreaterThan(0);
      const first = ticks();
      // Still running, and still writing, after its starter is gone.
      await expect.poll(ticks, { timeout: 10_000 }).toBeGreaterThan(first);
      expect(() => process.kill(pid!, 0), "the service is still running").not.toThrow();
      expect(readFileSync(log, "utf8")).toMatch(new RegExp(`^--- \\S+ \\(UTC\\) ticker \\(pid ${pid}\\) started by spawn-service\\.mjs`, "m"));
    } finally {
      if (pid)
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // already gone
        }
    }
  });

  it("reap keeps a run's service logs, after it stops the run's services, before it deletes the run's folder", async () => {
    const dir = mkdtempSync(join(realpathSync(process.env.TMPDIR ?? "/tmp"), "steading-e2e-keeplogs-"));
    tmps.push(dir);
    const before = keptNow();
    // A service that names the run's folder (as skift and mill do), so reap
    // stops it, and that says goodbye when it is stopped: a copy taken
    // before the stop would not have that line.
    const svc = spawnService(dir, "goodbye", process.execPath, [
      "-e",
      "process.on('SIGTERM', () => { console.log('goodbye'); process.exit(0); }); setInterval(() => console.log('tick'), 100);",
      dir,
    ]);
    try {
      const log = join(dir, "service-logs", "goodbye.log");
      // A line of its own: the header names the command, "tick" and all.
      await expect.poll(() => existsSync(log) && /^tick$/m.test(readFileSync(log, "utf8")), { timeout: 10_000 }).toBe(true);
      reap(`steading-e2e-keeplogs-${randomBytes(3).toString("hex")}`, dir, 5000);
      expect(existsSync(dir), "the run's folder is gone").toBe(false);
      const kept = keptSince(before).filter((d) => d.endsWith(basename(dir)));
      expect(kept, "one copy, named for this run").toHaveLength(1);
      const text = readFileSync(join(KEPT_LOGS, kept[0], "goodbye.log"), "utf8");
      expect(text, "the copy was taken after the service had stopped").toMatch(/^goodbye$/m);
    } finally {
      if (svc.exitCode === null && svc.signalCode === null) svc.kill("SIGKILL");
      for (const d of keptSince(before)) rmSync(join(KEPT_LOGS, d), { recursive: true, force: true });
    }
  });

});
