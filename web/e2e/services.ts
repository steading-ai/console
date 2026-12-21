// Starts and stops the real skift and mill services a Playwright run
// drives, one PostgreSQL container and one pair of unix sockets per run
// (docs/adrs/006-real-services-under-every-test.md). Nothing here is
// shared between checkouts: every name is randomised so two `make e2e`
// invocations on one machine never collide.
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";

const __dirname = dirname(fileURLToPath(import.meta.url));

function randomSuffix(): string {
  return randomBytes(4).toString("hex");
}

// waitForSocket polls until path exists, so a caller never dials a unix
// socket before the process behind it has bound it. Exported so a spec file
// that restarts or spawns a service outside global-setup (step-page.spec.ts,
// runs-index.spec.ts, step-fidelity.spec.ts, run-verbs.spec.ts) can wait on
// the same terms setup does.
//
// Given the child that is to bind it, it also fails as soon as that child
// cannot start (a spawn `error` event, such as a missing binary) or exits,
// rather than waiting out the timeout: an `error` event nobody listens for
// kills the whole Playwright runner before any teardown can run.
export async function waitForSocket(path: string, timeoutMs: number, child?: ChildProcess): Promise<void> {
  const start = Date.now();
  let failed: Error | undefined;
  const onError = (err: Error) => (failed = err);
  const onExit = (code: number | null, signal: string | null) =>
    (failed = new Error(`services: ${child?.spawnfile} exited (${signal ?? code}) before binding ${path}`));
  child?.once("error", onError).once("exit", onExit);
  try {
    while (!existsSync(path)) {
      if (failed) throw failed;
      if (Date.now() - start > timeoutMs) {
        throw new Error(`services: ${path} did not appear within ${timeoutMs}ms`);
      }
      await new Promise((r) => setTimeout(r, 100));
    }
  } finally {
    child?.off("error", onError).off("exit", onExit);
  }
}

// firstRunId polls ListRuns through steading's own /mill proxy (the path a
// browser takes) until nodeRef has a run in project, and returns its id.
// Shared by run-page.spec.ts and run-verbs.spec.ts, both of which read the
// same already-`done` fixture run global-setup.ts drove.
export async function firstRunId(
  request: { post(url: string, opts: { data: unknown }): Promise<{ json(): Promise<{ runs?: { run: { id: string } }[] }> }> },
  baseURL: string,
  project: string,
  nodeRef: string,
  timeoutMs = 10000,
): Promise<string> {
  const start = Date.now();
  for (;;) {
    const res = await (await request.post(`${baseURL}/mill/mill.v1.StoreService/ListRuns`, { data: { project, nodeRef } })).json();
    const runs = res.runs ?? [];
    if (runs.length > 0) return runs[0].run.id;
    if (Date.now() - start > timeoutMs) {
      throw new Error(`firstRunId: no run for ${nodeRef} in ${project} within ${timeoutMs}ms`);
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}

// stopByPid sends SIGTERM and waits, escalating to SIGKILL if the process
// outlives the grace window — the same shape mill's own worker gives a step
// (mill work --help's SIGTERM/SIGKILL description). It takes a bare pid, not
// a ChildProcess handle, so global-teardown.ts can use it too: Playwright
// loads global-setup and global-teardown as separate modules, so teardown
// only ever has the pid setup wrote to process.env, never the handle.
export function stopByPid(pid: number, graceMs = 5000): Promise<void> {
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const start = Date.now();
    const check = setInterval(() => {
      try {
        process.kill(pid, 0);
      } catch {
        clearInterval(check);
        resolve();
        return;
      }
      if (Date.now() - start > graceMs) {
        clearInterval(check);
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // already gone
        }
        resolve();
      }
    }, 200);
  });
}

// stopProcess is stopByPid for a handle this process spawned, and a no-op
// once the child has exited: signalling the pid of a process that is gone
// could reach whatever the OS gave that pid to next.
export async function stopProcess(child: ChildProcess | undefined, graceMs = 5000): Promise<void> {
  if (!child || child.exitCode !== null || child.signalCode !== null || !child.pid) return;
  await stopByPid(child.pid, graceMs);
}

// Every container this suite starts carries these labels, so a later run
// can tell its own leftovers from anything else in podman and sweep them
// (sweepLeftovers below). The owner is the process that called
// startServices — Playwright's runner, which runs global setup and
// teardown — on this host; dir is the run's temp directory, which every
// process the run spawns names in its arguments (a socket or log path).
const LABEL = "steading-e2e";
const LABEL_OWNER_PID = "steading-e2e.owner-pid";
const LABEL_OWNER_HOST = "steading-e2e.owner-host";
const LABEL_DIR = "steading-e2e.dir";
const DIR_PREFIX = "steading-e2e-";

// sleepSync blocks the thread: the reaper runs from signal and exit
// handlers, where nothing asynchronous gets to finish.
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// pidsNaming lists the processes whose command line contains dir. A run's
// temp directory is unique to it (a random suffix plus mkdtemp's own), so
// a match is one of that run's processes — skift serve, mill serve, a
// worker, steading, or one a spec restarted — never another run's.
function pidsNaming(dir: string): number[] {
  const pattern = dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  try {
    return execFileSync("pgrep", ["-f", "--", pattern])
      .toString()
      .split("\n")
      .map(Number)
      .filter((pid) => pid > 0 && pid !== process.pid);
  } catch {
    return []; // pgrep exits 1 when nothing matches
  }
}

// reap is the one synchronous teardown everything shares — startServices'
// error path, stopServices, global teardown, the signal and exit handlers,
// and the sweep: stop every process naming dir (SIGTERM, then SIGKILL after
// a grace window), force-remove the container with its volumes, and delete
// the temp directory. It is safe to repeat: each step tolerates what an
// earlier one already removed.
export function reap(containerName: string, dir: string, graceMs = 3000): void {
  const signalAll = (signal: NodeJS.Signals) => {
    for (const pid of pidsNaming(dir)) {
      try {
        process.kill(pid, signal);
      } catch {
        // already gone
      }
    }
  };
  signalAll("SIGTERM");
  const start = Date.now();
  while (pidsNaming(dir).length > 0 && Date.now() - start < graceMs) sleepSync(100);
  signalAll("SIGKILL");
  try {
    execFileSync("podman", ["rm", "-f", "-v", "-i", containerName], { stdio: "ignore" });
  } catch {
    // podman itself failing (a full disk, say) must not stop the rest
  }
  rmSync(dir, { recursive: true, force: true });
}

// armReaper reaps the run if this process ends before stopServices does:
// on SIGINT or SIGTERM (Ctrl-C, or an agent stopping its task), and on any
// other exit, such as an uncaught exception. The returned function disarms
// it. A signal handler that is the only one left re-raises the signal so
// the process still dies of it; when another is listening (Playwright's
// runner has its own), that one decides what happens next.
function armReaper(containerName: string, dir: string): () => void {
  const onExit = () => reap(containerName, dir);
  const onSignal = (signal: NodeJS.Signals) => {
    disarm();
    reap(containerName, dir);
    if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
  };
  const disarm = () => {
    process.off("exit", onExit).off("SIGINT", onSignal).off("SIGTERM", onSignal);
  };
  process.on("exit", onExit).on("SIGINT", onSignal).on("SIGTERM", onSignal);
  return disarm;
}

// ownerAlive reports whether pid names a live process. EPERM means it
// exists but belongs to someone else, which is still alive.
function ownerAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

interface PodmanContainer {
  Names: string[];
  Labels: Record<string, string> | null;
}

// sweepLeftovers removes what earlier runs on this host left behind: every
// container labeled steading-e2e whose owner pid is gone, with the
// processes naming its temp directory and the directory itself. Several
// sessions run the suite at once, so a container whose owner is alive is
// never touched, nor one from another host (its pid means nothing here),
// nor one without the labels (it predates them, so its owner can't be
// told). Returns the names it removed.
export function sweepLeftovers(): string[] {
  const out = execFileSync("podman", ["ps", "-a", "--filter", `label=${LABEL}`, "--format", "json"]).toString();
  const swept: string[] = [];
  for (const c of JSON.parse(out || "[]") as PodmanContainer[]) {
    const labels = c.Labels ?? {};
    const pid = Number(labels[LABEL_OWNER_PID]);
    const dir = labels[LABEL_DIR] ?? "";
    if (!(pid > 0) || labels[LABEL_OWNER_HOST] !== hostname() || ownerAlive(pid)) continue;
    // The label names what reap deletes; refuse anything that is not one
    // of this suite's own temp directories.
    if (!basename(dir).startsWith(DIR_PREFIX)) continue;
    reap(c.Names[0], dir);
    swept.push(c.Names[0]);
  }
  return swept;
}

// MIN_FREE_BYTES is the free disk global setup asks for before starting
// anything. A run itself writes next to nothing to disk (Postgres is on
// tmpfs; the container's own layer and logs are a few megabytes), so this
// is headroom for everything else in the VM — a postgres image pull is
// about 0.5GB — set well below the point where podman's own state stops
// being writable. STEADING_E2E_MIN_FREE_MB overrides it.
const MIN_FREE_BYTES = 2 * 1024 ** 3;

// podmanFreeBytes reads the free space on the filesystem holding podman's
// storage: inside the podman machine's VM when podman is remote (macOS),
// on this host otherwise.
function podmanFreeBytes(): number {
  const info = JSON.parse(execFileSync("podman", ["info", "--format", "json"]).toString()) as {
    host: { serviceIsRemote: boolean };
    store: { graphRoot: string };
  };
  const df = info.host.serviceIsRemote
    ? execFileSync("podman", ["machine", "ssh", "df", "-Pk", info.store.graphRoot])
    : execFileSync("df", ["-Pk", info.store.graphRoot]);
  const fields = df.toString().trim().split("\n").pop()!.trim().split(/\s+/);
  const availableKB = Number(fields[3]);
  if (!Number.isFinite(availableKB)) throw new Error(`services: could not parse df output: ${df}`);
  return availableKB * 1024;
}

// checkDiskSpace fails at once, naming the free space and how to reclaim
// it, when podman's storage has less than minFreeBytes free: better than
// Postgres failing with "No space left on device" halfway through a suite.
export function checkDiskSpace(
  minFreeBytes = process.env.STEADING_E2E_MIN_FREE_MB ? Number(process.env.STEADING_E2E_MIN_FREE_MB) * 1024 ** 2 : MIN_FREE_BYTES,
): void {
  const free = podmanFreeBytes();
  if (free >= minFreeBytes) return;
  const gb = (n: number) => `${(n / 1024 ** 3).toFixed(1)}GB`;
  throw new Error(
    `services: podman's storage has ${gb(free)} free, below the ${gb(minFreeBytes)} the browser suite needs. ` +
      "Reclaim space with `podman volume prune -f` and `podman container prune -f` (they remove only what no container uses), " +
      "or `podman system df` to see what holds it.",
  );
}

export interface Services {
  dir: string;
  skiftSocket: string;
  millSocket: string;
  // skift admin bootstrap talks to the database directly rather than through
  // skift serve's socket, so global-setup.ts needs the URL skift migrate and
  // skift serve were themselves given.
  skiftDatabaseURL: string;
  // A spec that restarts the shared mill serve (step-page.spec.ts's resume-
  // after-reconnect scenario, mirroring this file's own skift-restart
  // pattern) needs the same URL mill serve was started with to bring it back
  // on the same database.
  millDatabaseURL: string;
  containerName: string;
  skift: ChildProcess;
  mill: ChildProcess;
  // disarm turns off the signal and exit handlers that reap this run if
  // its owner ends early; stopServices and global teardown call it once
  // they have torn down themselves.
  disarm: () => void;
}

// The binaries startServices runs, from PATH by default. A test of the
// error path names one that does not exist.
export interface StartOptions {
  skiftBin?: string;
  millBin?: string;
}

// startServices brings up one PostgreSQL container (two databases, one
// each for skift and mill), then `skift serve` and `mill serve` on unix
// sockets under a fresh temp directory. Every name it mints carries a
// random suffix so parallel checkouts never share a container, a
// database, or a socket path (Principle 7's "not once for the whole
// machine").
//
// Postgres keeps its data on a tmpfs mounted over the image's declared
// volume, so no anonymous volume is ever created: a container that leaks
// leaks no disk. The container is labeled with its owner and temp
// directory (sweepLeftovers), and the run is reaped if this process ends
// before stopServices runs (armReaper).
export async function startServices(opts: StartOptions = {}): Promise<Services> {
  const skiftBin = opts.skiftBin ?? "skift";
  const millBin = opts.millBin ?? "mill";
  const suffix = randomSuffix();
  const dir = mkdtempSync(join(tmpdir(), `steading-e2e-${suffix}-`));
  const containerName = `steading-e2e-${suffix}`;
  const skiftSocket = join(dir, "skift.sock");
  const millSocket = join(dir, "mill.sock");

  const disarm = armReaper(containerName, dir);

  try {
    execFileSync("podman", [
      "run",
      "-d",
      "--name",
      containerName,
      "--label",
      LABEL,
      "--label",
      `${LABEL_OWNER_PID}=${process.pid}`,
      "--label",
      `${LABEL_OWNER_HOST}=${hostname()}`,
      "--label",
      `${LABEL_DIR}=${dir}`,
      // The image declares /var/lib/postgresql a volume (PGDATA lives under
      // it); a tmpfs there takes its place.
      "--tmpfs",
      "/var/lib/postgresql:rw,size=1g",
      "-e",
      "POSTGRES_PASSWORD=postgres",
      "-e",
      "POSTGRES_USER=postgres",
      "-P",
      "docker.io/library/postgres",
    ]);

    await waitForPostgres(containerName, 30000);

    const skiftDB = `skift_${suffix}`;
    const millDB = `mill_${suffix}`;
    execFileSync("podman", ["exec", containerName, "psql", "-U", "postgres", "-c", `CREATE DATABASE ${skiftDB};`]);
    execFileSync("podman", ["exec", containerName, "psql", "-U", "postgres", "-c", `CREATE DATABASE ${millDB};`]);

    const port = hostPort(containerName);
    const skiftURL = `postgres://postgres:postgres@127.0.0.1:${port}/${skiftDB}?sslmode=disable`;
    const millURL = `postgres://postgres:postgres@127.0.0.1:${port}/${millDB}?sslmode=disable`;

    execFileSync(skiftBin, ["migrate", "--database-url", skiftURL]);

    const skift = spawn(skiftBin, ["serve", "--socket", skiftSocket, "--database-url", skiftURL], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    await waitForSocket(skiftSocket, 15000, skift);

    // mill migrates itself at start (mill serve --help), so no separate
    // migrate step is needed the way skift's is.
    const millLogDir = join(dir, "logs");
    const mill = spawn(
      millBin,
      [
        "serve",
        // An explicit --config keeps this process from reading whatever
        // system config.yaml the host running the suite has (this sandbox's
        // own mill deployment, for one, turns on the credential gateway
        // there) — the suite needs no deployment default of any kind except
        // a rates table: testdata/mill-config.yaml carries nothing else, so
        // step-fidelity.spec.ts can price its fixture's usage without the
        // suite depending on whatever mill's own packaged rates.yaml prices.
        "--config",
        join(__dirname, "testdata", "mill-config.yaml"),
        "--socket",
        millSocket,
        "--skift-socket",
        skiftSocket,
        "--database-url",
        millURL,
        // Every worker this suite spawns (global-setup.ts, run-page.spec.ts,
        // step-page.spec.ts) is given --log-dir join(services.dir, "logs"):
        // mill serve has to agree, or its own Logs RPC can never find the
        // activity files a finished attempt's reader (mill logs, or the
        // step page) asks for.
        "--log-dir",
        millLogDir,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    await waitForSocket(millSocket, 15000, mill);

    return {
      dir,
      skiftSocket,
      millSocket,
      skiftDatabaseURL: skiftURL,
      millDatabaseURL: millURL,
      containerName,
      skift,
      mill,
      disarm,
    };
  } catch (err) {
    disarm();
    reap(containerName, dir);
    throw err;
  }
}

// stopServices stops both services, then whatever else names the run's
// temp directory, the container with its volumes, and the directory — the
// reverse of startServices, and what makes AC1's "leaves no process,
// container or temp directory behind" true.
export async function stopServices(services: Services): Promise<void> {
  await Promise.all([stopProcess(services.skift), stopProcess(services.mill)]);
  services.disarm();
  reap(services.containerName, services.dir);
}

// waitForPostgres requires two consecutive ready checks, a beat apart. The
// official postgres image answers pg_isready once during initdb's own
// temporary standalone instance, then shuts that down and restarts as the
// real server — a single ready check can land in that window and hand back
// a connection that drops mid-query moments later.
async function waitForPostgres(containerName: string, timeoutMs: number): Promise<void> {
  const start = Date.now();
  let consecutive = 0;
  for (;;) {
    try {
      execFileSync("podman", ["exec", containerName, "pg_isready", "-U", "postgres"], { stdio: "ignore" });
      consecutive++;
      if (consecutive >= 2) return;
      await new Promise((r) => setTimeout(r, 500));
      continue;
    } catch {
      consecutive = 0;
      if (Date.now() - start > timeoutMs) {
        throw new Error(`services: postgres in ${containerName} did not become ready within ${timeoutMs}ms`);
      }
      await new Promise((r) => setTimeout(r, 300));
    }
  }
}

// hostPort reads the random host port podman -P bound container 5432 to.
function hostPort(containerName: string): string {
  const out = execFileSync("podman", ["port", containerName, "5432/tcp"]).toString().trim();
  const port = out.split(":").pop();
  if (!port) throw new Error(`services: could not parse podman port output: ${out}`);
  return port;
}

// waitForListenAddr reads steading's own startup log line ("steading
// starting" ... addr=<addr>, cmd/steading/main.go) off stdout — the
// binary's own onListen hook is a Go-test-only seam, not something a
// spawned subprocess can reach into.
export function waitForListenAddr(child: ChildProcess, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let out = "";
    const timer = setTimeout(
      () => reject(new Error(`steading: no listen address within ${timeoutMs}ms: ${out}`)),
      timeoutMs,
    );
    const onData = (c: Buffer) => {
      out += c.toString();
      const m = out.match(/msg="steading starting".*addr=(\S+)/);
      if (m) {
        clearTimeout(timer);
        child.stdout?.off("data", onData);
        resolve(m[1]);
      }
    };
    child.stdout?.on("data", onData);
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`steading exited ${code} before logging its address: ${out}`));
    });
    // A binary that cannot start emits `error`, not `exit`; unheard, that
    // event kills the runner before any teardown runs.
    child.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}
