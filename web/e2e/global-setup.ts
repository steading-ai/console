// Brings up everything the smoke spec reads: postgres, skift serve, mill
// serve, a bare git repo standing in for a forge (no MILL_ACCEPTANCE_FORGE_URL
// here, so mill's own "Without a forge" runbook pattern applies — a
// placeholder vcs_url plus `mill work --origin` pointed at the bare repo),
// the vendored scripted-feature workflow, one worker that drives a node of
// it to `done` at zero model cost, and the steading binary itself in local
// mode. global-teardown.ts undoes all of it.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startRun, waitForAbandoned, waitForDone } from "./lib/run";
import { startServices, stopByPid, stopServices, type Services } from "./services";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..", "..");
const FIXTURE_DIR = resolve(__dirname, "testdata", "workflows", "scripted-feature");
// scripted-feature-regressed is the same workflow name, a second version:
// review-plan always revises, so its run parks and mill restart abandons
// it — the workflows page's one real "died at review-plan" version.
const REGRESSED_FIXTURE_DIR = resolve(__dirname, "testdata", "workflows", "scripted-feature-regressed");
const PROJECT = "steading-e2e";

// seedBareRepo makes a bare repository with one commit on main, the
// smallest thing `git clone` (what mill work --origin does) can check out.
// The scripted fixture writes its own files via fs.write dispatches, so
// the seed commit's content does not matter.
function seedBareRepo(bareRepo: string, workDir: string): void {
  execFileSync("git", ["init", "--bare", "-q", "-b", "main", bareRepo]);
  const seed = mkdtempSync(join(workDir, "seed-"));
  execFileSync("git", ["init", "-q", "-b", "main", seed]);
  writeFileSync(join(seed, "README.md"), "# steading-e2e scratch\n");
  execFileSync("git", ["-C", seed, "add", "README.md"]);
  execFileSync("git", [
    "-C",
    seed,
    "-c",
    "user.email=e2e@steading.test",
    "-c",
    "user.name=steading e2e",
    "commit",
    "-q",
    "-m",
    "seed",
  ]);
  execFileSync("git", ["-C", seed, "remote", "add", "origin", bareRepo]);
  execFileSync("git", ["-C", seed, "push", "-q", "origin", "main"]);
  rmSync(seed, { recursive: true, force: true });
}

export interface State {
  baseURL: string;
  nodeRef: string;
  // A second node, left unclaimed: no worker is spawned for it here, so a
  // spec can claim it with a worker of its own at the moment it needs one.
  secondNodeRef: string;
  // The label secondNodeRef carries. The worker that claims it is scoped to
  // this label, so it can claim nothing else in the shared project: not
  // before secondNodeRef, and not after its run is done but before the
  // worker is stopped, which would leave a run resumable for the next
  // worker to reclaim (steading-ai/console#40).
  secondNodeLabel: string;
  project: string;
  millSocket: string;
  skiftSocket: string;
  skiftDatabaseURL: string;
  // step-page.spec.ts's resume-after-reconnect scenario restarts the shared
  // mill serve; it needs the same database it was started with.
  millDatabaseURL: string;
  regressedNodeRef: string;
  regressedWorkflowId: string;
  servicesDir: string;
  containerName: string;
  skiftPid: number;
  millPid: number;
  steadingPid: number;
}

// waitForListenAddr reads steading's own startup log line ("steading
// starting" ... addr=<addr>, cmd/steading/main.go) off stdout — the
// binary's own onListen hook is a Go-test-only seam, not something a
// spawned subprocess can reach into.
function waitForListenAddr(child: ChildProcess, timeoutMs: number): Promise<string> {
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

// createNode files one node under PROJECT and returns its reference.
function createNode(services: Services, title: string, body: string, labels: string[] = []): string {
  const args = ["create", title, "--body", body, "--socket", services.skiftSocket, "-p", PROJECT];
  for (const l of labels) args.push("--label", l);
  const created = JSON.parse(execFileSync("skift", args).toString()) as { nodes: { reference: string }[] };
  return created.nodes[0].reference;
}

// The seed worker below claims "whatever ready node it can" in PROJECT, so
// left unscoped it could also claim secondNodeRef (created ready, for
// another spec's own worker to claim later). Scoping both this worker and
// nodeRef to SEED_WORKER_LABEL keeps secondNodeRef genuinely unclaimed.
const SEED_WORKER_LABEL = "global-setup-seed-worker";

// secondNodeRef's label, handed to specs as State.secondNodeLabel.
const SECOND_NODE_LABEL = "run-page-worker";

export default async function globalSetup(): Promise<void> {
  const services: Services = await startServices();
  let worker: ChildProcess | undefined;
  let steading: ChildProcess | undefined;

  try {
    execFileSync("skift", [
      "admin",
      "bootstrap",
      String(process.getuid?.() ?? 0),
      PROJECT,
      "--database-url",
      services.skiftDatabaseURL,
    ]);

    const bareRepo = join(services.dir, "repo.git");
    seedBareRepo(bareRepo, services.dir);

    execFileSync("skift", [
      "project",
      "create",
      PROJECT,
      "--slug",
      PROJECT,
      "--vcs-url",
      "https://github.example.test/steading-e2e/scratch.git",
      "--socket",
      services.skiftSocket,
    ]);

    execFileSync("mill", ["workflow", "push", FIXTURE_DIR, "--socket", services.millSocket, "--scope", "org"], {
      env: { ...process.env, MILL_ACCEPTANCE: "1" },
    });

    const nodeRef = createNode(
      services,
      "scripted acceptance fixture",
      "Prove the scripted harness end to end; see docs/adrs/006-real-services-under-every-test.md.",
      [SEED_WORKER_LABEL],
    );
    const secondNodeRef = createNode(
      services,
      "a second, unclaimed node for the run page's own worker",
      "Left unclaimed by global-setup.ts; a spec spawns its own worker against it.",
      [SECOND_NODE_LABEL],
    );

    worker = spawn(
      "mill",
      [
        "work",
        "--config",
        "/dev/null",
        "--socket",
        services.millSocket,
        "--skift-socket",
        services.skiftSocket,
        "--project",
        PROJECT,
        "--workflow",
        "scripted-feature",
        "--workflow-dir",
        FIXTURE_DIR,
        "--origin",
        bareRepo,
        "--workspace",
        "local",
        "--workspace-dir",
        join(services.dir, "workspaces"),
        "--log-dir",
        join(services.dir, "logs"),
        "--concurrency",
        "1",
        "--label",
        SEED_WORKER_LABEL,
      ],
      { env: { ...process.env, MILL_ACCEPTANCE: "1" }, stdio: ["ignore", "pipe", "pipe"] },
    );
    let workerOut = "";
    worker.stdout?.on("data", (c) => (workerOut += c.toString()));
    worker.stderr?.on("data", (c) => (workerOut += c.toString()));
    const workerExited = new Promise<never>((_, reject) => {
      worker!.once("exit", (code) => {
        if (code !== null && code !== 0) reject(new Error(`mill work exited ${code}:\n${workerOut}`));
      });
    });

    // This worker is cold: it loads the workflow, clones the origin and runs
    // every scripted step before the run is terminal, which takes about 10s
    // on a fast runner and longer on a slow one. The 10s bound in startRun
    // is for an already-warm worker.
    const runId = await Promise.race([startRun(services.millSocket, PROJECT, nodeRef, 60000), workerExited]);
    await Promise.race([waitForDone(services.millSocket, runId as string, 120000), workerExited]);

    // The worker has nothing left to do: the smoke spec only reads what is
    // already in the ledger, through the steading binary's own proxy.
    await stopByPid(worker.pid!);
    worker = undefined;

    // A second version of the same workflow name, whose plan review-plan
    // never approves. Pushed after the first fixture's run reaches done,
    // so ListWorkflows(allVersions=true) has both to sort newest-first.
    execFileSync(
      "mill",
      ["workflow", "push", REGRESSED_FIXTURE_DIR, "--socket", services.millSocket, "--scope", "org"],
      { env: { ...process.env, MILL_ACCEPTANCE: "1" } },
    );

    const createdRegressed = JSON.parse(
      execFileSync("skift", [
        "create",
        "regressed acceptance fixture",
        "--body",
        "Prove a version that dies at review-plan; see docs/plans/2026-09-26-steading-20.md.",
        "--socket",
        services.skiftSocket,
        "-p",
        PROJECT,
      ]).toString(),
    ) as { nodes: { reference: string }[] };
    const regressedNodeRef = createdRegressed.nodes[0].reference;

    // One-shot and foreground, not the long-lived worker above: review-plan
    // revises until its own retries exhaust, so this returns only once the
    // run has parked on review-plan — there is nothing left for a worker
    // to claim afterward.
    execFileSync(
      "mill",
      [
        "run",
        regressedNodeRef,
        "--workflow",
        "scripted-feature",
        "--workflow-dir",
        REGRESSED_FIXTURE_DIR,
        "--socket",
        services.millSocket,
        "--skift-socket",
        services.skiftSocket,
        "--project",
        PROJECT,
        "--origin",
        bareRepo,
        "--workspace",
        "local",
        "--workspace-dir",
        join(services.dir, "workspaces"),
        "--log-dir",
        join(services.dir, "logs"),
        "--no-ask",
      ],
      { env: { ...process.env, MILL_ACCEPTANCE: "1" } },
    );

    // A parked run costs a human decision (mill restart --help); this is
    // that decision, made once, so the fixture's version reads as died
    // rather than stuck. See waitForAbandoned's own comment on why this
    // call's exit code is ignored.
    try {
      execFileSync("mill", [
        "restart",
        regressedNodeRef,
        "--socket",
        services.millSocket,
        "--skift-socket",
        services.skiftSocket,
        "--project",
        PROJECT,
        "--workspace",
        "local",
        "--workspace-dir",
        join(services.dir, "workspaces"),
      ]);
    } catch {
      // waitForAbandoned below is the real check.
    }
    const regressed = await waitForAbandoned(services.millSocket, PROJECT, regressedNodeRef, 10000);

    steading = spawn(
      join(REPO_ROOT, "steading"),
      [
        "--mode",
        "local",
        "--listen",
        "127.0.0.1:0",
        "--mill-socket",
        services.millSocket,
        "--skift-socket",
        services.skiftSocket,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    const addr = await waitForListenAddr(steading, 15000);

    const state: State = {
      baseURL: `http://${addr}`,
      nodeRef,
      secondNodeRef,
      secondNodeLabel: SECOND_NODE_LABEL,
      project: PROJECT,
      millSocket: services.millSocket,
      skiftSocket: services.skiftSocket,
      skiftDatabaseURL: services.skiftDatabaseURL,
      millDatabaseURL: services.millDatabaseURL,
      regressedNodeRef,
      regressedWorkflowId: regressed.workflowId,
      servicesDir: services.dir,
      containerName: services.containerName,
      skiftPid: services.skift.pid!,
      millPid: services.mill.pid!,
      steadingPid: steading.pid!,
    };
    process.env.STEADING_E2E_STATE = JSON.stringify(state);
    process.env.STEADING_E2E_BASE_URL = state.baseURL;
  } catch (err) {
    await Promise.all([
      worker?.pid ? stopByPid(worker.pid) : undefined,
      steading?.pid ? stopByPid(steading.pid) : undefined,
    ]);
    await stopServices(services);
    throw err;
  }
}
