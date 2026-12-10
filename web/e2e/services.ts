// Starts and stops the real skift and mill services a Playwright run
// drives, one PostgreSQL container and one pair of unix sockets per run
// (docs/adrs/006-real-services-under-every-test.md). Nothing here is
// shared between checkouts: every name is randomised so two `make e2e`
// invocations on one machine never collide.
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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
export async function waitForSocket(path: string, timeoutMs: number): Promise<void> {
  const start = Date.now();
  while (!existsSync(path)) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`services: ${path} did not appear within ${timeoutMs}ms`);
    }
    await new Promise((r) => setTimeout(r, 100));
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

// removeContainer is the teardown startServices' own error path and
// stopServices share: force-remove the podman container and the run's
// temp directory.
function removeContainer(containerName: string, dir: string): void {
  execFileSync("podman", ["rm", "-f", containerName], { stdio: "ignore" });
  rmSync(dir, { recursive: true, force: true });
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

// startServices brings up one PostgreSQL container (two databases, one
// each for skift and mill), then `skift serve` and `mill serve` on unix
// sockets under a fresh temp directory. Every name it mints carries a
// random suffix so parallel checkouts never share a container, a
// database, or a socket path (Principle 7's "not once for the whole
// machine").
export async function startServices(): Promise<Services> {
  const suffix = randomSuffix();
  const dir = mkdtempSync(join(tmpdir(), `steading-e2e-${suffix}-`));
  const containerName = `steading-e2e-${suffix}`;
  const skiftSocket = join(dir, "skift.sock");
  const millSocket = join(dir, "mill.sock");

  execFileSync("podman", [
    "run",
    "-d",
    "--name",
    containerName,
    "-e",
    "POSTGRES_PASSWORD=postgres",
    "-e",
    "POSTGRES_USER=postgres",
    "-P",
    "docker.io/library/postgres",
  ]);

  try {
    await waitForPostgres(containerName, 30000);

    const skiftDB = `skift_${suffix}`;
    const millDB = `mill_${suffix}`;
    execFileSync("podman", ["exec", containerName, "psql", "-U", "postgres", "-c", `CREATE DATABASE ${skiftDB};`]);
    execFileSync("podman", ["exec", containerName, "psql", "-U", "postgres", "-c", `CREATE DATABASE ${millDB};`]);

    const port = hostPort(containerName);
    const skiftURL = `postgres://postgres:postgres@127.0.0.1:${port}/${skiftDB}?sslmode=disable`;
    const millURL = `postgres://postgres:postgres@127.0.0.1:${port}/${millDB}?sslmode=disable`;

    execFileSync("skift", ["migrate", "--database-url", skiftURL]);

    const skift = spawn("skift", ["serve", "--socket", skiftSocket, "--database-url", skiftURL], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    await waitForSocket(skiftSocket, 15000);

    // mill migrates itself at start (mill serve --help), so no separate
    // migrate step is needed the way skift's is.
    const millLogDir = join(dir, "logs");
    const mill = spawn(
      "mill",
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
    await waitForSocket(millSocket, 15000);

    return { dir, skiftSocket, millSocket, skiftDatabaseURL: skiftURL, millDatabaseURL: millURL, containerName, skift, mill };
  } catch (err) {
    removeContainer(containerName, dir);
    throw err;
  }
}

// stopServices stops both services, then the container and the temp
// directory — the reverse of startServices, and what makes AC1's "leaves
// no process, container or temp directory behind" true.
export async function stopServices(services: Services): Promise<void> {
  await Promise.all([stopProcess(services.skift), stopProcess(services.mill)]);
  removeContainer(services.containerName, services.dir);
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
  });
}
