// Starts and stops the real skift and mill services a Playwright run
// drives, one PostgreSQL container and one pair of unix sockets per run
// (docs/adrs/006-real-services-under-every-test.md). Nothing here is
// shared between checkouts: every name is randomised so two `make e2e`
// invocations on one machine never collide.
import { randomBytes } from "node:crypto";
import { appendFileSync, closeSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";

const __dirname = dirname(fileURLToPath(import.meta.url));

function randomSuffix(): string {
  return randomBytes(4).toString("hex");
}

// Where a run's services write their output: service-logs/ in its services
// folder, one file per service, appended to by every process of it (a
// restart writes on after the one it replaced).
const SERVICE_LOGS = "service-logs";

// Where reap keeps a run's service logs once it deletes the services
// folder: beside the specs' own output, so CI's artifact of web/test-results
// carries them (console#146). `make e2e` clears it before a run.
// STEADING_E2E_SERVICE_LOGS puts them elsewhere: e2e/vitest.config.ts
// points it at a temp folder, so the suite's own tests keep theirs there.
const serviceLogsOut = () => process.env.STEADING_E2E_SERVICE_LOGS || join(__dirname, "..", "test-results", "service-logs");

// Who is starting a service, for its log's header: a Playwright worker (a
// spec's restart), Playwright's runner (global setup), or another process
// (the suite's own tests, a script).
const starter = () => {
  if (process.env.TEST_WORKER_INDEX !== undefined) return `Playwright worker ${process.env.TEST_WORKER_INDEX} (pid ${process.pid})`;
  const script = basename(process.argv[1] ?? "node");
  return /playwright/.test(process.argv.join(" ")) ? `the Playwright runner (pid ${process.pid})` : `${script} (pid ${process.pid})`;
};

// The Playwright projects a process was asked to run, from its argv
// (`--project serial`, `--project=graph`, or several), for a kept log's
// folder name: "all" when none was named.
function projectsOf(argv: readonly string[]): string {
  const names: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--project=")) names.push(a.slice("--project=".length));
    else if (a === "--project") for (let j = i + 1; j < argv.length && !argv[j].startsWith("-"); j++) names.push(argv[j]);
  }
  return names.filter(Boolean).join("+") || "all";
}

// spawnService starts a long-lived service (skift serve, mill serve) with
// its stdout and stderr going to <dir>/service-logs/<name>.log, never a pipe
// (console#146). A pipe belongs to the process that spawned the service: a
// spec's restart is spawned from a Playwright worker, which exits after any
// test fails, and a Go server whose next log line meets that closed pipe
// dies of SIGPIPE, leaving every spec after it without skift. A pipe nobody
// reads fills, too, and then blocks the server's writes. The file outlives
// both, and reap keeps it (keepServiceLogs).
//
// Each start writes a header line naming the process, who started it and
// when, so the instances one file holds can be told apart; and an exit line
// when the starter sees it exit, which it doesn't once it has exited itself.
// A service killed by a signal (SIGPIPE, SIGKILL) writes nothing of its own:
// a log that stops with no "shutdown signal received" after its header is
// one.
export function spawnService(dir: string, name: string, command: string, args: string[]): ChildProcess {
  const logs = join(dir, SERVICE_LOGS);
  mkdirSync(logs, { recursive: true });
  const file = join(logs, `${name}.log`);
  const out = openSync(file, "a");
  let child: ChildProcess;
  try {
    child = spawn(command, args, { stdio: ["ignore", out, out] });
  } finally {
    // The child has its own copy now.
    closeSync(out);
  }
  const note = (line: string) => {
    try {
      appendFileSync(file, `--- ${new Date().toISOString()} (UTC) ${name} ${line} ---\n`);
    } catch {
      // the services folder is already gone: nothing left to note in
    }
  };
  if (child.pid === undefined) {
    // It never started (a missing binary, say): its error event says why.
    note(`spawn failed, started by ${starter()}: ${command} ${args.join(" ")}`);
    return child;
  }
  note(`(pid ${child.pid}) started by ${starter()}: ${command} ${args.join(" ")}`);
  child.once("exit", (code, signal) => note(`(pid ${child.pid}) exited (${signal ?? code})`));
  return child;
}

// keepServiceLogs copies a run's service logs out of its services folder,
// which is about to be deleted, into serviceLogsOut(), under a folder named
// for when, which Playwright projects it ran (or `tag`: the sweep keeps an
// earlier run's as "swept"), and its services folder: one per Playwright
// invocation (`make e2e` makes two, graph and serial). Best effort: a run
// that never started a service has none.
function keepServiceLogs(dir: string, tag = projectsOf(process.argv)): void {
  const from = join(dir, SERVICE_LOGS);
  if (!existsSync(from)) return;
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const to = join(serviceLogsOut(), `${stamp}-${tag}-${basename(dir)}`);
  try {
    cpSync(from, to, { recursive: true });
  } catch (err) {
    console.warn(`services: couldn't keep ${from} in ${to}: ${(err as Error).message}`);
  }
}

// restartSkift brings back the run's skift serve on its own socket, once a
// spec has found it gone, and returns once it answers. A server that died
// uncleanly (SIGPIPE, SIGKILL) leaves its socket file behind, so waiting
// for the file alone would return at once, before the new server has bound
// it (skift removes a dead server's file itself as it starts, and refuses
// to start over a live one). So the new process is watched for an early
// exit, and counts as back only when a read through it succeeds: it is
// retried while skift is not reachable yet, and any other answer is
// reported as it is (console#146).
export async function restartSkift(dir: string, socket: string, databaseURL: string, timeoutMs = 15000): Promise<ChildProcess> {
  const child = spawnService(dir, "skift", "skift", ["serve", "--socket", socket, "--database-url", databaseURL]);
  await waitForSocket(socket, timeoutMs, child);
  const start = Date.now();
  for (;;) {
    try {
      execFileSync("skift", ["project", "list", "--socket", socket, "-o", "json"], { stdio: ["ignore", "pipe", "pipe"], timeout: 5000 });
      return child;
    } catch (err) {
      const said = `${(err as { stderr?: Buffer }).stderr ?? ""}`.trim() || (err as Error).message;
      if (child.exitCode !== null || child.signalCode !== null) throw new Error(`services: skift exited (${child.signalCode ?? child.exitCode}) before answering on ${socket}`);
      if (!said.includes("not reachable")) throw new Error(`services: skift answered on ${socket}, but not as expected: ${said}`);
      if (Date.now() - start > timeoutMs) throw new Error(`services: skift wasn't reachable on ${socket} within ${timeoutMs}ms: ${said}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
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
// The temp directory carries the same owner in OWNER_FILE, so a directory
// whose container never started, or is already gone, can be swept too.
const LABEL = "steading-e2e";
const LABEL_OWNER_PID = "steading-e2e.owner-pid";
const LABEL_OWNER_HOST = "steading-e2e.owner-host";
const LABEL_DIR = "steading-e2e.dir";
const DIR_PREFIX = "steading-e2e-";
const OWNER_FILE = "owner.json";

// A run directory with no owner file predates it. Such a directory is swept
// only once nothing names it and it is older than this: a live run always
// has a process naming its directory (skift serve, mill serve, steading),
// and the age covers a run of another checkout that is still early in
// setup.
const UNOWNED_DIR_MIN_AGE_MS = 60 * 60 * 1000;

interface Owner {
  pid: number;
  host: string;
}

// sleepSync blocks the thread: the reaper runs from signal and exit
// handlers, where nothing asynchronous gets to finish.
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// pidsNaming lists the processes whose command line contains the name of
// dir. The name (steading-e2e-<suffix>-<mkdtemp's own>) is unique to its
// run, and matching on it rather than the whole path also finds a process
// that spelled the path another way (/tmp vs /private/tmp on macOS). That
// is every process the run spawned — skift serve, mill serve, a worker,
// steading, or one a spec restarted — and never another run's; but it is
// also any other process that names the directory, such as a `tail -f` on
// one of its logs, which is stopped with it. Throws when pgrep itself
// fails: "nothing matched" must not be mistaken for "could not look".
function pidsNaming(dir: string): number[] {
  const pattern = basename(dir).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  try {
    return execFileSync("pgrep", ["-f", "--", pattern], { stdio: ["ignore", "pipe", "pipe"] })
      .toString()
      .split("\n")
      .map(Number)
      .filter((pid) => pid > 0 && pid !== process.pid);
  } catch (err) {
    if ((err as { status?: number }).status === 1) return []; // pgrep's "nothing matched"
    throw new Error(`services: pgrep failed looking for processes naming ${dir}: ${err}`);
  }
}

// stopProcessesNaming stops every process naming dir: SIGTERM, then SIGKILL
// after a grace window. It returns false when pgrep failed, so it could not
// tell which processes those are: the failure is reported, a teardown goes
// on without it, and the sweep keeps the run for a later sweep to retry.
function stopProcessesNaming(dir: string, graceMs: number): boolean {
  try {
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
    return true;
  } catch (err) {
    console.warn(String(err));
    return false;
  }
}

// reap is the one synchronous teardown everything shares — startServices'
// error path, stopServices, global teardown, the signal and exit handlers:
// stop every process naming dir, keep the run's service logs, force-remove
// the container with its volumes, and delete the temp directory. It is safe
// to repeat:
// each step tolerates what an earlier one already removed.
export function reap(containerName: string, dir: string, graceMs = 3000): void {
  stopProcessesNaming(dir, graceMs);
  // Once every service has stopped, so its log ends where it did (a
  // restart's included), and before the folder goes: on every path,
  // a failed global setup's too, when the logs say the most (console#146).
  keepServiceLogs(dir);
  removeRun(containerName, dir);
}

// removeRun is reap without stopping processes or keeping logs: the
// container with its volumes, then the temp directory.
function removeRun(containerName: string, dir: string): void {
  try {
    execFileSync("podman", ["rm", "-f", "-v", "-i", containerName], { stdio: "ignore" });
  } catch {
    // podman itself failing (a full disk, say) must not stop the rest
  }
  rmSync(dir, { recursive: true, force: true });
}

// The runs this process owns and has not torn down yet, by container name,
// with the process handlers that reap them if it ends first. It lives on
// globalThis, not in this module, because Playwright loads global setup
// and global teardown as separate modules: teardown has to find the run
// setup armed to disarm it.
interface Reapers {
  runs: Map<string, string>;
  onExit: () => void;
  onSignal: (signal: NodeJS.Signals) => void;
}

const REAPERS = Symbol.for("steading-e2e.reapers");

function reapers(): Reapers {
  const g = globalThis as { [REAPERS]?: Reapers };
  if (g[REAPERS]) return g[REAPERS];
  const r: Reapers = {
    runs: new Map(),
    onExit: () => {
      for (const [name, dir] of r.runs) reap(name, dir);
      r.runs.clear();
    },
    // When the handler is the only one left for the signal, it re-raises
    // it so the process still dies of it; when another is listening
    // (Playwright's runner has its own SIGINT handler), that one decides
    // what happens next, and global teardown finds nothing left to do.
    onSignal: (signal) => {
      const runs = [...r.runs];
      r.runs.clear();
      uninstall(r);
      for (const [name, dir] of runs) reap(name, dir);
      if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
    },
  };
  g[REAPERS] = r;
  return r;
}

function uninstall(r: Reapers): void {
  process.off("exit", r.onExit).off("SIGINT", r.onSignal).off("SIGTERM", r.onSignal);
}

// armReaper reaps the run if this process ends before stopServices or
// global teardown does: on SIGINT or SIGTERM (Ctrl-C, or an agent stopping
// its task), and on any other exit, such as an uncaught exception. One set
// of handlers serves every run the process owns, installed while it owns
// any.
function armReaper(containerName: string, dir: string): void {
  const r = reapers();
  if (r.runs.size === 0) process.on("exit", r.onExit).on("SIGINT", r.onSignal).on("SIGTERM", r.onSignal);
  r.runs.set(containerName, dir);
}

// disarmReaper forgets a run its owner is tearing down itself, and takes
// the handlers away once no run is left.
export function disarmReaper(containerName: string): void {
  const r = reapers();
  if (!r.runs.delete(containerName)) return;
  if (r.runs.size === 0) uninstall(r);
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

// ownerGone is the sweep's one test of a run's owner: it ran on this host
// and is no longer alive. An owner on another host can't be checked from
// here, so it is never gone.
function ownerGone(owner: Partial<Owner>): boolean {
  return !!owner.pid && owner.pid > 0 && owner.host === hostname() && !ownerAlive(owner.pid);
}

interface PodmanContainer {
  Names: string[];
  Labels: Record<string, string> | null;
}

export interface Swept {
  containers: string[];
  dirs: string[];
}

// sweepLeftovers removes what earlier runs on this host left behind, so
// that several sessions can run the suite at once without one ever
// touching another's live run:
//
//   - every container labeled steading-e2e whose owner is gone, with the
//     processes naming its temp directory and the directory itself. A
//     container whose owner is alive is never touched, nor one from
//     another host (its pid means nothing here), nor one without the labels
//     (it predates them, so its owner can't be told);
//   - every steading-e2e-* directory under tmpdir() whose owner file names
//     an owner that is gone (its container never started, or was removed
//     before the directory), with the processes naming it;
//   - every such directory with no owner file (it predates the file) that
//     no process names and that is older than UNOWNED_DIR_MIN_AGE_MS.
//
// A directory sweep never removes a container: a container is only ever
// removed by its own labels.
export function sweepLeftovers(): Swept {
  const swept: Swept = { containers: [], dirs: [] };
  const out = execFileSync("podman", ["ps", "-a", "--filter", `label=${LABEL}`, "--format", "json"]).toString();
  for (const c of JSON.parse(out || "[]") as PodmanContainer[]) {
    const labels = c.Labels ?? {};
    const owner = { pid: Number(labels[LABEL_OWNER_PID]), host: labels[LABEL_OWNER_HOST] };
    const dir = labels[LABEL_DIR] ?? "";
    // The label names what reap deletes; refuse anything that is not one
    // of this suite's own temp directories.
    if (!basename(dir).startsWith(DIR_PREFIX)) continue;
    if (owner.host && owner.host !== hostname()) {
      console.warn(`services: leaving ${c.Names[0]}: its owner ran on ${owner.host}, not ${hostname()}`);
      continue;
    }
    if (!ownerGone(owner)) continue;
    // A run whose processes can't be found is left whole, label and
    // directory included, so the next sweep can find them.
    if (!stopProcessesNaming(dir, 3000)) continue;
    // A run whose runner was killed outright never reached reap: its logs
    // say the most, and this is the last chance to keep them.
    keepServiceLogs(dir, "swept");
    removeRun(c.Names[0], dir);
    swept.containers.push(c.Names[0]);
  }

  const root = tmpdir();
  for (const name of readdirSync(root)) {
    if (!name.startsWith(DIR_PREFIX)) continue;
    const dir = join(root, name);
    let stat;
    try {
      stat = lstatSync(dir);
    } catch {
      continue; // removed while we looked
    }
    if (!stat.isDirectory()) continue;
    const owner = readOwner(dir);
    if (owner) {
      if (!ownerGone(owner)) continue;
    } else if (Date.now() - stat.mtimeMs < UNOWNED_DIR_MIN_AGE_MS || named(dir)) {
      continue;
    }
    if (!stopProcessesNaming(dir, 3000)) continue;
    keepServiceLogs(dir, "swept");
    rmSync(dir, { recursive: true, force: true });
    swept.dirs.push(dir);
  }
  return swept;
}

// named reports whether any process names dir, counting a pgrep failure as
// named: an unowned directory is kept when its liveness can't be told.
function named(dir: string): boolean {
  try {
    return pidsNaming(dir).length > 0;
  } catch (err) {
    console.warn(String(err));
    return true;
  }
}

// readOwner reads a run directory's owner file, or undefined when it has
// none (or one that can't be read, which is treated the same way).
function readOwner(dir: string): Partial<Owner> | undefined {
  try {
    return JSON.parse(readFileSync(join(dir, OWNER_FILE), "utf8")) as Partial<Owner>;
  } catch {
    return undefined;
  }
}

// MIN_FREE_BYTES is the free disk global setup asks for before starting
// anything. A run itself writes next to nothing to disk (Postgres is on
// tmpfs; the container's own layer and logs are a few megabytes), so this
// is headroom for everything else in the VM — a postgres image pull is
// about 0.5GB — so it trips well before podman's own state stops being
// writable. STEADING_E2E_MIN_FREE_MB overrides it.
//
// Memory is not checked. Postgres's data now lives in the podman VM's RAM:
// measured on 2026-12-20, a run's tmpfs held 64MB after setup and 72MB after
// the heavier specs, and its container used 155MB to 194MB in all. The VM
// has no swap, so several parallel runs share what it has (about 2GB by
// default); max_wal_size (startServices) keeps the WAL from growing toward
// Postgres's 1GB default.
const MIN_FREE_BYTES = 2 * 1024 ** 3;

// minFreeBytes is MIN_FREE_BYTES, or STEADING_E2E_MIN_FREE_MB when set.
function minFreeBytes(): number {
  const raw = process.env.STEADING_E2E_MIN_FREE_MB;
  if (raw === undefined || raw === "") return MIN_FREE_BYTES;
  const mb = Number(raw);
  if (!Number.isFinite(mb) || mb < 0) {
    throw new Error(`services: STEADING_E2E_MIN_FREE_MB must be a number of megabytes, not ${JSON.stringify(raw)}`);
  }
  return mb * 1024 ** 2;
}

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
// it, when podman's storage has less than minFree free: better than
// Postgres failing with "No space left on device" halfway through a suite.
export function checkDiskSpace(minFree = minFreeBytes()): void {
  const free = podmanFreeBytes();
  if (free >= minFree) return;
  const gb = (n: number) => `${(n / 1024 ** 3).toFixed(1)}GB`;
  throw new Error(
    `services: podman's storage has ${gb(free)} free, below the ${gb(minFree)} the browser suite needs. ` +
      "See what holds it with `podman system df -v`. " +
      "Anonymous volumes this suite leaked before console#137 are reclaimed by `podman volume prune -f`; " +
      "check its help first, since on some podman versions it also removes unused named volumes. " +
      "Containers from before console#137 carry no labels, so no sweep removes them, and their volumes stay in use: " +
      "list them with `podman ps -a --filter name=steading-e2e- --format '{{.Names}} {{.Status}} {{.Labels}}'` " +
      "and remove the unlabeled ones by hand with `podman rm -f -v <name>` once no session is using them.",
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
// before stopServices or global teardown runs (armReaper).
export async function startServices(opts: StartOptions = {}): Promise<Services> {
  const skiftBin = opts.skiftBin ?? "skift";
  const millBin = opts.millBin ?? "mill";
  const suffix = randomSuffix();
  const dir = mkdtempSync(join(tmpdir(), `steading-e2e-${suffix}-`));
  const containerName = `steading-e2e-${suffix}`;
  const skiftSocket = join(dir, "skift.sock");
  const millSocket = join(dir, "mill.sock");
  const owner: Owner = { pid: process.pid, host: hostname() };
  writeFileSync(join(dir, OWNER_FILE), JSON.stringify(owner));

  armReaper(containerName, dir);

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
      // Whatever volume the image declares becomes a tmpfs, not an
      // anonymous volume: the default tag moves, and with it the path (PG 18
      // and later declare /var/lib/postgresql, earlier ones
      // /var/lib/postgresql/data). The explicit mount caps the current one.
      "--image-volume",
      "tmpfs",
      "--tmpfs",
      "/var/lib/postgresql:rw,size=1g",
      "-e",
      "POSTGRES_PASSWORD=postgres",
      "-e",
      "POSTGRES_USER=postgres",
      "-P",
      "docker.io/library/postgres",
      // The data is in memory: hold the WAL to a quarter of Postgres's 1GB
      // default, well inside the tmpfs's 1g cap (see MIN_FREE_BYTES on
      // memory).
      "-c",
      "max_wal_size=256MB",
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

    const skift = spawnService(dir, "skift", skiftBin, ["serve", "--socket", skiftSocket, "--database-url", skiftURL]);
    await waitForSocket(skiftSocket, 15000, skift);

    // mill migrates itself at start (mill serve --help), so no separate
    // migrate step is needed the way skift's is.
    const millLogDir = join(dir, "logs");
    const mill = spawnService(
      dir,
      "mill",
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
    };
  } catch (err) {
    disarmReaper(containerName);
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
  disarmReaper(services.containerName);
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
