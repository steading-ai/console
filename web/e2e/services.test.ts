// The browser suite cleans up after itself (console#137): against real
// podman, skift and mill, so it runs from `make e2e` under
// e2e/vitest.config.ts, not from `pnpm test`. Each run under test is held
// by a child process (testdata/hold-services.mjs) standing in for
// Playwright's runner, with TMPDIR pointed at a directory of the test's own,
// so "no temp directory left" and "no process left" can be checked without
// seeing the parallel runs other sessions may have going.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { checkDiskSpace, sweepLeftovers } from "./services";
import globalSetup from "./global-setup";

const __dirname = dirname(fileURLToPath(import.meta.url));
const HOLDER = join(__dirname, "testdata", "hold-services.mjs");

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
  for (const c of children.splice(0)) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL");
  // Anything a test left (it failed partway) goes through the sweep, whose
  // owner is now dead.
  sweepLeftovers();
  for (const t of tmps.splice(0)) rmSync(t, { recursive: true, force: true });
});

// hold starts a holder and resolves with the first JSON line it prints.
// The test's TMPDIR is short and under /tmp: the run's unix sockets live
// beneath it, and macOS caps a socket path at 104 bytes.
function hold(args: string[] = []): Promise<Held> {
  const tmp = mkdtempSync("/tmp/svc-test-");
  tmps.push(tmp);
  const child = spawn(process.execPath, [HOLDER, ...args], {
    env: { ...process.env, TMPDIR: tmp },
    stdio: ["ignore", "pipe", "inherit"],
  });
  children.push(child);
  return new Promise((resolve, reject) => {
    let out = "";
    child.stdout!.on("data", (c: Buffer) => {
      out += c.toString();
      const line = out.split("\n").find((l) => l.startsWith("{"));
      if (line) resolve({ child, tmp, ...JSON.parse(line) });
    });
    child.once("exit", (code, signal) => {
      if (!out.includes("{")) reject(new Error(`holder exited (${signal ?? code}) without reporting: ${out}`));
    });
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

  it("a run killed with SIGINT leaves no container, process or temp directory", async () => {
    const h = await hold();
    expect(containerExists(h.containerName)).toBe(true);
    expect(processesNaming(h.dir).length).toBeGreaterThanOrEqual(2); // skift serve and mill serve

    h.child.kill("SIGINT");
    await exited(h.child);

    expect(h.child.signalCode).toBe("SIGINT"); // it still dies of the signal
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

  it("sweeps a leftover whose owner is dead, and leaves one whose owner is alive", async () => {
    const [dead, alive] = await Promise.all([hold(), hold()]);
    // SIGKILL leaves the owner no chance to clean up: its container,
    // skift serve and mill serve all outlive it.
    dead.child.kill("SIGKILL");
    await exited(dead.child);
    expect(containerExists(dead.containerName)).toBe(true);
    expect(processesNaming(dead.dir).length).toBeGreaterThanOrEqual(2);

    const swept = sweepLeftovers();

    expect(swept).toContain(dead.containerName);
    expectNothingLeft(dead);
    expect(swept).not.toContain(alive.containerName);
    expect(containerExists(alive.containerName)).toBe(true);
    expect(processesNaming(alive.dir).length).toBeGreaterThanOrEqual(2);

    alive.child.kill("SIGTERM");
    await exited(alive.child);
    expectNothingLeft(alive);
  });

  it("fails at once, naming the free space and how to reclaim it, when disk is short", () => {
    expect(() => checkDiskSpace(0)).not.toThrow();
    expect(() => checkDiskSpace(Number.MAX_SAFE_INTEGER)).toThrow(
      /podman's storage has [\d.]+GB free, below the [\d.]+GB .*podman volume prune -f/,
    );
  });

  it("global setup checks the disk before starting anything", async () => {
    const before = process.env.STEADING_E2E_MIN_FREE_MB;
    process.env.STEADING_E2E_MIN_FREE_MB = String(Number.MAX_SAFE_INTEGER);
    try {
      const start = Date.now();
      await expect(globalSetup()).rejects.toThrow(/below the .* the browser suite needs/);
      expect(Date.now() - start).toBeLessThan(10000);
      expect(containersOwnedBy(process.pid)).toEqual([]);
    } finally {
      if (before === undefined) delete process.env.STEADING_E2E_MIN_FREE_MB;
      else process.env.STEADING_E2E_MIN_FREE_MB = before;
    }
  });
});
