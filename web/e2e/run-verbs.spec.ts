// Cancel and rerun on the run page, confirmed by the stream: docs/domain-
// model.md §Sources (WhoAmI decides whether the verbs render, never this
// page) and mill/docs/tools.md §cancel/§rerun (both need `operator`; a
// worker still holding a run's lease refuses rerun outright). Reads and
// clicks go through the steading binary's own /mill proxy, the same path a
// browser takes, except the role-gating scenario's own second `mill
// serve`/`steading` pair, which this file spawns and owns.
//
// Rerunning a step on a `done` run supersedes that step's own attempts
// (CLOSED to SUPERSEDED) but never reopens the run: RerunResponse.reopened's
// own doc comment says why ("a span superseded on a run no claim can take
// over would strand the node"). The run's status stays RUN_STATUS_DONE.
// The "rerun" scenario below asserts exactly that, not a live "attempt N+1".
import { spawn, execFile, execFileSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, writeFileSync, chmodSync, copyFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import type { State } from "./global-setup";
import { firstRunId as pollFirstRunId, stopByPid, stopProcess, waitForSocket } from "./services";
import { ANY_RUN_STATUS, NoRunError, RESUMABLE_RUN_STATUSES, callMill, startRun, waitForNotResumable, type InspectResponse } from "./lib/run";

const execFileAsync = promisify(execFile);

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = resolve(__dirname, "testdata", "workflows", "scripted-feature");

const state = JSON.parse(process.env.STEADING_E2E_STATE ?? "{}") as State;

// firstRunId discovers the run global-setup.ts already drove to done, whose
// worker has already stopped. Its result never changes across this file,
// so it's fetched once and cached.
let cachedFirstRunId: Promise<string> | undefined;
async function firstRunId(request: APIRequestContext, timeoutMs = 10000): Promise<string> {
  cachedFirstRunId ??= pollFirstRunId(request, state.baseURL, state.project, state.nodeRef, timeoutMs);
  return cachedFirstRunId;
}

async function inspect(request: APIRequestContext, runId: string) {
  return (await request.post(`${state.baseURL}/mill/mill.v1.StoreService/Inspect`, { data: { id: runId } })).json();
}

// millRunArgs drives one node with scripted-feature, the same way
// global-setup.ts's own one-shot `mill run` does: claim it, walk the
// workflow, and exit, never claiming anything else.
function millRunArgs(node: string, extra: string[] = []): string[] {
  return [
    "run",
    node,
    "--workflow",
    "scripted-feature",
    "--workflow-dir",
    FIXTURE_DIR,
    "--socket",
    state.millSocket,
    "--skift-socket",
    state.skiftSocket,
    "--project",
    state.project,
    "--origin",
    join(state.servicesDir, "repo.git"),
    "--workspace",
    "local",
    "--workspace-dir",
    join(state.servicesDir, "workspaces"),
    "--log-dir",
    join(state.servicesDir, "logs"),
    "--no-ask",
    ...extra,
  ];
}

// RunHeader.tsx mounts <Verbs/> twice — once for desktop, once for the
// phone layout — hidden from each other by CSS, not by conditional
// rendering, so both exist in the DOM at once. .first() is the desktop
// instance (it comes first in the JSX), the one Playwright's default
// viewport actually shows.
function verb(page: Page, id: string) {
  return page.getByTestId(id).first();
}

test.describe("cancel, and the one reachable non-role refusal", () => {
  // Provoking the refusal needs the worker below to still hold the run's
  // lease at the exact moment Rerun reaches mill. The scripted fixture's
  // implement step (round 1) holds its attempt open for a real window
  // (scripted-feature/scripts/implement.yaml's `after: 8s`) precisely so
  // this test's click sequence has a deterministic window to land Rerun
  // and Cancel in, rather than racing a turn that would otherwise close in
  // a couple hundred ms. Both clicks wait for that window: mill stops a
  // run on cancel only when its heartbeat interrupts a step's session; one
  // that interrupts the worker's own store writes between sessions (the
  // earlier steps are almost nothing else) releases the lease as a crash
  // and leaves the run `running`, so the next claim resumes it.
  //
  // The worker is a one-shot `mill run <node>`, not `mill work`. A cancel
  // releases the node back to skift's ready set and leaves the run
  // resumable, so a `mill work` loop claims the same node again at once and
  // resumes the run (SetRunLease puts it back to `running` and clears
  // cancel_requested). If that lands before the page's watch refetch, the
  // page never sees the run leave RUNNING and Cancel stays enabled
  // (steading-ai/console#46). `mill run` drives the one node it is given
  // and exits once the cancel releases it, so the run stays `stopped`.
  let worker: ChildProcess | undefined;
  let nodeRef: string | undefined;
  let runId: string | undefined;
  let workerLog = "";

  // Stops the worker whether the test passed or failed, then settles the
  // test's run somewhere no worker will resume it. Every worker the suite
  // spawns shares one worker_ref (account@host), and mill's reclaim resumes
  // a resumable run under that ref before a new `mill work` claims
  // anything else, so a run left stopped here would strand the next spec's
  // worker on it (steading-ai/console#40).
  //
  // The settling is a second `mill run`, which resumes the run, and is
  // skipped when the run has already settled. It is a fresh process, so
  // the scripted harness replays the script from its first turn (its turn
  // cursor lives in the process), and the run typically parks within a few
  // seconds rather than reaching done. Only parked and done are accepted.
  // Parked is what CI has observed, with every later spec passing beside
  // it; done is what an uncancelled run reaches. Anything else is unproven
  // against the specs that follow: a failed run, for one, would count as
  // "died" in the original version's funnel, which workflows.spec.ts
  // asserts is clean. It is far better caught here, naming the status,
  // than as a puzzling failure in a later spec.
  //
  // A node that never got a run is left as it is: nothing on it is
  // resumable. Any other failure to look the run up fails the hook rather
  // than being mistaken for that.
  //
  // The hook sets Playwright's after-hooks slot to 90s, a budget it shares
  // with the test's fixture teardown (closing the page among them). Every
  // step is asynchronous, so that timeout can still interrupt it. Stopping
  // the worker and the cleanup `mill run` have time limits of their own;
  // the calls to mill serve have none, and only the slot bounds them.
  // Both mill runs' output is attached whenever the body or this hook
  // fails.
  test.afterEach(async ({}, testInfo) => {
    testInfo.setTimeout(90000);
    await stopProcess(worker);
    worker = undefined;
    const logs = workerLog ? [`--- the test's mill run ---\n${workerLog}`] : [];
    let hookFailed = false;
    try {
      if (!nodeRef) return;
      if (!runId) {
        try {
          runId = await startRun(state.millSocket, state.project, nodeRef, 2000, ANY_RUN_STATUS);
        } catch (err) {
          // startRun's own timeout: the node never got a run.
          if (err instanceof NoRunError) return;
          throw err;
        }
      }
      const current = await callMill<InspectResponse>(state.millSocket, "Inspect", { id: runId });
      if (RESUMABLE_RUN_STATUSES.includes(current.summary.run.status)) {
        try {
          const { stdout, stderr } = await execFileAsync("mill", millRunArgs(nodeRef), {
            env: { ...process.env, MILL_ACCEPTANCE: "1" },
            timeout: 45000,
            killSignal: "SIGKILL",
            maxBuffer: 16 * 1024 * 1024,
          });
          logs.push(`--- the cleanup mill run ---\n${stdout}${stderr}`);
        } catch (err) {
          // A resume that errors or overruns: the status check below is what
          // decides, and this output is what explains it.
          const e = err as { stdout?: string; stderr?: string; message?: string };
          logs.push(`--- the cleanup mill run (did not exit cleanly) ---\n${e.stdout ?? ""}${e.stderr ?? ""}\n${e.message ?? ""}`);
        }
      }
      const status = await waitForNotResumable(state.millSocket, runId, 20000);
      expect(["RUN_STATUS_PARKED", "RUN_STATUS_DONE"], `run ${runId} settled in ${status}`).toContain(status);
    } catch (err) {
      hookFailed = true;
      throw err;
    } finally {
      if ((hookFailed || testInfo.status !== testInfo.expectedStatus) && logs.length) {
        const body = logs.join("\n\n");
        await testInfo.attach("mill run output", { body, contentType: "text/plain" });
        console.log(`mill run output for the failed test:\n${body}`);
      }
      nodeRef = undefined;
      runId = undefined;
      workerLog = "";
    }
  });

  test("rerun refuses a run its own worker still holds; cancel then stops it", async ({ page }) => {
    // A fresh node of its own, not global-setup.ts's own unclaimed
    // secondNodeRef: that node is a one-shot resource another spec already
    // claims.
    const created = JSON.parse(
      execFileSync("skift", [
        "create",
        "cancel/rerun-refusal scratch node",
        "--body",
        "Claimed by run-verbs.spec.ts's own worker, to hold a live lease under it.",
        "--socket",
        state.skiftSocket,
        "-p",
        state.project,
      ]).toString(),
    ) as { nodes: { reference: string }[] };
    const freshNodeRef = created.nodes[0].reference;
    nodeRef = freshNodeRef;

    // Land on the runs index before the worker exists, exactly as
    // run-page.spec.ts's own worker-catching test does: the scripted
    // fixture's whole run (all its rounds, not just the first) finishes
    // in well under a page load's worth of time, so a fresh page.goto
    // issued only once the run exists always loses that race. Landing
    // here first means the only cost paid once the run appears is a
    // client-side route change, not a load.
    await page.goto(`${state.baseURL}/runs/`);

    // Mill only notices cancel_requested at its next heartbeat (default a
    // third of a 15-minute TTL); far too slow for a test's patience. 150ms
    // leaves comfortable margin against this scripted fixture's own total
    // run time, so cancellation lands well before the worker would
    // otherwise finish the run normally.
    worker = spawn("mill", millRunArgs(freshNodeRef, ["--heartbeat", "150ms"]), {
      env: { ...process.env, MILL_ACCEPTANCE: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    // Read, so a full pipe never blocks the worker, and kept, so a failure
    // carries what the worker said.
    workerLog = "";
    worker.stdout?.on("data", (b: Buffer) => (workerLog += b.toString()));
    worker.stderr?.on("data", (b: Buffer) => (workerLog += b.toString()));

    // Catching the run, opening the chooser, picking a step, and
    // confirming all happen inside one evaluate: the scripted fixture's
    // whole run finishes in well under even one Playwright
    // actionability-wait round trip, so every step here is awaited via
    // requestAnimationFrame instead of a separate round trip back to
    // Node — the same reason run-page.spec.ts's own worker-catching click
    // is one evaluate too. Rerun is clicked only once the stepper shows
    // implement running, the window the describe block's comment names.
    // By then the rerun button is enabled (rerunnableSteps offers every
    // step up to implement); it and confirm are still checked, since a
    // native .click() on a disabled button is a silent no-op, and confirm
    // only enables once React has re-rendered with the chosen step.
    //
    // The evaluate gives up before the test's own timeout and names the
    // phase it was stuck in, so a failure here says what never appeared
    // instead of only "Test timeout of 60000ms exceeded".
    await page.evaluate(
      ([nodeRef, deadlineMs]) =>
        new Promise<void>((resolveEval, rejectEval) => {
          let phase = "waiting for the run's link on /runs/";
          let done = false;
          const runLinks = () =>
            [...document.querySelectorAll<HTMLAnchorElement>("tbody a[href^='/runs/'], article a[href^='/runs/']")].map((a) => a.textContent);
          const timer = setTimeout(() => {
            done = true;
            rejectEval(new Error(`gave up after ${deadlineMs}ms ${phase} (run links on the page: ${JSON.stringify(runLinks())})`));
          }, deadlineMs);
          const next = (fn: () => void) => {
            if (!done) requestAnimationFrame(fn);
          };
          const clickLink = () => {
            // The default `/runs/` view is the feed (steading#15), whose
            // rows are article cards rather than table rows; both
            // selectors are tried, matching run-page.spec.ts's own
            // worker-catching click.
            const link = [...document.querySelectorAll<HTMLAnchorElement>("tbody a[href^='/runs/'], article a[href^='/runs/']")].find(
              (a) => a.textContent === nodeRef,
            );
            if (link) {
              link.click();
              phase = "waiting for the stepper to show implement running";
              waitForImplement();
            } else {
              next(clickLink);
            }
          };
          // Stepper.tsx's ring.running class, on the desktop instance.
          const waitForImplement = () => {
            const pill = document.querySelectorAll<HTMLElement>('[data-testid="step-pill-implement"]')[0];
            if (pill?.classList.contains("text-live")) {
              phase = "waiting for the rerun button to enable";
              clickRerun();
            } else {
              next(waitForImplement);
            }
          };
          const clickRerun = () => {
            const btn = document.querySelectorAll<HTMLButtonElement>('[data-testid="verb-rerun"]')[0];
            if (btn && !btn.disabled) {
              btn.click();
              phase = "waiting for the rerun step chooser";
              waitForSelect();
            } else {
              next(clickRerun);
            }
          };
          const waitForSelect = () => {
            const select = document.querySelectorAll<HTMLSelectElement>('[data-testid="verb-rerun-step"]')[0];
            if (select) {
              const option = select.querySelector<HTMLOptionElement>("option:not([value=''])")!;
              select.value = option.value;
              select.dispatchEvent(new Event("change", { bubbles: true }));
              phase = "waiting for rerun's confirm button to enable";
              clickConfirm();
            } else {
              next(waitForSelect);
            }
          };
          const clickConfirm = () => {
            const confirm = document.querySelectorAll<HTMLButtonElement>('[data-testid="verb-rerun-confirm"]')[0];
            if (confirm && !confirm.disabled) {
              confirm.click();
              done = true;
              clearTimeout(timer);
              resolveEval();
            } else {
              next(clickConfirm);
            }
          };
          clickLink();
        }),
      [freshNodeRef, 45000] as const,
    );
    runId = new URL(page.url()).pathname.split("/runs/")[1]?.split("/")[0] || undefined;

    // mill rerun --help: "A run a worker is still holding is refused naming
    // the holder: cancel it first." Confirmed verbatim against the real
    // service (see the plan's step 4): failed_precondition, "run <id> is
    // running under lease <leaseId> held by <workerRef>: run is held under
    // a live lease". The component renders ConnectError.message verbatim,
    // so this is the wording under test, not anything this node hardcodes.
    const rerunError = verb(page, "verb-rerun-error");
    await expect(rerunError).toBeVisible();
    await expect(rerunError).toContainText("held under a live lease");

    // Cancel: no local state ever shows cancelled before the wire does. The
    // badge is read straight after the click, before anything async could
    // have moved it — it's driven only by the watch stream's own
    // invalidation (services/mill/watch.ts), never by this mutation's
    // onSuccess. The button itself goes pending-or-disabled on the same
    // click (cancel.isPending, or run.run.status having already left
    // RUNNING/SELECTING once the wire catches up) and stays disabled once
    // mill actually parks the run, so this holds regardless of exactly how
    // fast the real Cancel call resolves over the local socket.
    const before = await page.getByTestId("run-status").textContent();
    await verb(page, "verb-cancel").click();
    expect(await page.getByTestId("run-status").textContent()).toBe(before);
    await expect(verb(page, "verb-cancel")).toBeDisabled();

    // Bounded to a small multiple of the --heartbeat above: the watch
    // stream's own invalidation (services/mill/watch.ts) is what moves the
    // badge once mill's worker actually stops the step and releases the
    // lease, not anything this mutation's onSuccess writes.
    await expect
      .poll(async () => page.getByTestId("run-status").textContent(), { timeout: 10000, intervals: [100] })
      .not.toBe(before);

    // The stepper reflects it too: whichever step the worker was holding
    // is left STEP_RUN_STATUS_ABORTED ("the worker stopped or was fenced
    // out", mill_pb.ts's own doc comment on the enum value), which
    // position() (domain/rounds.ts) reads as "failed" — Stepper.tsx's
    // ring.failed class. Queried fresh here, not from a pill captured
    // before the click: the scripted fixture's own revises can move which
    // step is "live" out from under an earlier reference before mill even
    // notices cancel_requested, superseding it for an unrelated reason.
    await expect(page.locator('[data-testid^="step-pill-"].text-bad')).not.toHaveCount(0);
  });
});

test.describe("rerun", () => {
  test("on a done run supersedes the named step's attempt but does not reopen the run", async ({ page, request }) => {
    const runId = await firstRunId(request);
    await page.goto(`${state.baseURL}/runs/${runId}`);

    await verb(page, "verb-rerun").click();
    await verb(page, "verb-rerun-step").selectOption("implement");
    await verb(page, "verb-rerun-confirm").click();

    // No refusal: unlike the held-run case above, mill accepts this rerun
    // outright — it just does not do what a literal reading of "attempt
    // N+1" would suggest (see this file's header comment).
    await expect(verb(page, "verb-rerun-error")).toHaveCount(0);

    // The watch stream's own invalidation refetches Inspect once mill
    // reports the "rerun" event; Stepper.tsx rings a step with no attempt
    // in the live round "superseded" (ring.superseded's own border/text
    // classes — the line-through class it also applies sits on a nested
    // span around the step name, not this pill's own class list).
    await expect
      .poll(async () => page.getByTestId("step-pill-implement").getAttribute("class"), { timeout: 10000, intervals: [100] })
      .toMatch(/text-superseded/);

    const res = await inspect(request, runId);
    expect(res.summary.run.status).toBe("RUN_STATUS_DONE");
    const implementRuns = res.steps.filter((s: { stepRun?: { stepName?: string } }) => s.stepRun?.stepName === "implement");
    expect(implementRuns.some((s: { stepRun?: { status?: string } }) => s.stepRun?.status === "STEP_RUN_STATUS_SUPERSEDED")).toBe(true);
  });
});

test.describe("role gating", () => {
  let secondMill: ChildProcess | undefined;
  let secondSteading: ChildProcess | undefined;
  let dir: string | undefined;

  test.afterAll(async () => {
    if (secondSteading?.pid) await stopByPid(secondSteading.pid);
    // Not stopByPid: secondMill runs as the `mill` account (sudo -u mill
    // below), so a plain process.kill from this process's own uid would be
    // refused; sudo is what sent it SIGTERM in the first place too.
    if (secondMill?.pid) {
      try {
        execFileSync("sudo", ["kill", String(secondMill.pid)]);
      } catch {
        // already gone
      }
    }
  });

  // The shared services.ts starts one podman container holding both
  // databases, named skift_<suffix> and mill_<suffix> off one random
  // suffix; skiftDatabaseURL and containerName (both already in State) are
  // enough to reconstruct mill's own database URL without global-setup.ts
  // or services.ts exposing a new field.
  function millDatabaseURL(): string {
    const url = new URL(state.skiftDatabaseURL);
    const db = url.pathname.slice(1);
    if (!db.startsWith("skift_")) throw new Error(`role gating: unexpected skift database name: ${db}`);
    url.pathname = `/mill_${db.slice("skift_".length)}`;
    return url.toString();
  }

  // The second `mill serve` below needs a real, distinct system account;
  // the guest has one already provisioned, but a CI runner does not.
  // Creating it on the fly (passwordless sudo, same as everything else
  // this describe does under sudo) works in both places; if sudo can't
  // even do that, the spec skips by name rather than spinning to a socket
  // that will never appear.
  function ensureMillAccount(): boolean {
    try {
      execFileSync("id", ["mill"], { stdio: "ignore" });
      return true;
    } catch {
      // fall through to create it
    }
    try {
      execFileSync("sudo", ["useradd", "--system", "--no-create-home", "--shell", "/usr/sbin/nologin", "mill"]);
      return true;
    } catch {
      return false;
    }
  }

  // `sudo -H` replaces the whole child's PATH with its own secure_path, so
  // `env ... mill serve` below cannot find a `mill` that only this
  // process's own PATH names (CI's is the workflow-extracted
  // .e2e-bin/mill, appended to GITHUB_PATH, which secure_path does not
  // contain) — resolved here, off this process's own PATH, and handed
  // down as an absolute path instead of a bare name.
  function resolveMillBinary(): string {
    const found = (process.env.PATH ?? "").split(":").map((p) => join(p, "mill")).find(existsSync);
    if (!found) throw new Error("role gating: mill not found on this process's own PATH");
    return found;
  }

  function waitForListenAddr(child: ChildProcess, timeoutMs: number): Promise<string> {
    return new Promise((resolve, reject) => {
      let out = "";
      const timer = setTimeout(() => reject(new Error(`role gating: no listen address within ${timeoutMs}ms: ${out}`)), timeoutMs);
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
        reject(new Error(`role gating: steading exited ${code} before logging its address: ${out}`));
      });
    });
  }

  test("a reader sees neither verb", async ({ page, request }) => {
    // mill always answers WhoAmI as "service" for the uid its own process
    // runs as, no matter what --roles says about that uid (confirmed
    // against the real binary in the plan's step 4) — so a genuine
    // "reader" response needs a second mill serve running as a genuinely
    // different real account. This sandbox has passwordless sudo and a
    // real `mill` system account for exactly this.
    //
    // This second stack gets the same 60s budget the shared stack gets on
    // a loaded runner (services.ts's own startServices), not the 15s a
    // once-per-suite stack can afford. The two waits below are sequential
    // (mill serve, then steading against it), so the suite's default 60s
    // test timeout has to widen past their 120s worst case, with room left
    // for the assertions after — or a slow-but-successful start would fail
    // on the test's own timeout instead of either wait's own error.
    test.setTimeout(150_000);
    test.skip(!ensureMillAccount(), "no `mill` system account, and sudo could not create one");
    dir = mkdtempSync(join(tmpdir(), "steading-e2e-role-"));
    chmodSync(dir, 0o777);
    const rolesFile = join(dir, "roles.json");
    writeFileSync(rolesFile, JSON.stringify({ reader: [process.getuid!()] }));
    const secondSocket = join(dir, "mill.sock");

    // Copied into dir, not run from wherever resolveMillBinary found it:
    // dir is already world-traversable (chmodSync above), which the
    // binary's own original directory (CI's checked-out tree) is not
    // guaranteed to be for a brand-new account — sudo drops to mill's uid
    // before the execve, so mill itself needs read+execute on whatever
    // path it's finally handed, not just root (sudo) needing it.
    const secondMillBinary = join(dir, "mill");
    copyFileSync(resolveMillBinary(), secondMillBinary);
    chmodSync(secondMillBinary, 0o755);

    secondMill = spawn(
      "sudo",
      [
        "-u",
        "mill",
        "-H",
        "env",
        `HOME=${dir}`,
        secondMillBinary,
        "serve",
        "--config",
        "/dev/null",
        "--socket",
        secondSocket,
        "--database-url",
        millDatabaseURL(),
        "--skift-socket",
        state.skiftSocket,
        "--roles",
        rolesFile,
        "--sandbox-root",
        dir,
        "--log-dir",
        dir,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    await waitForSocket(secondSocket, 60000);
    // mill serve creates its socket at mode 0660, owned by the account it
    // ran as (`mill`) — unreadable by this process's own uid until widened.
    execFileSync("sudo", ["chmod", "666", secondSocket]);

    secondSteading = spawn(
      resolve(__dirname, "..", "..", "steading"),
      ["--mode", "local", "--listen", "127.0.0.1:0", "--mill-socket", secondSocket, "--skift-socket", state.skiftSocket],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    const addr = await waitForListenAddr(secondSteading, 60000);
    const secondBaseURL = `http://${addr}`;

    const runId = await firstRunId(request);
    await page.goto(`${secondBaseURL}/runs/${runId}`);

    await expect(page.getByTestId("run-status")).toBeVisible();
    await expect(page.getByTestId("verb-cancel")).toHaveCount(0);
    await expect(page.getByTestId("verb-rerun")).toHaveCount(0);
  });
});
