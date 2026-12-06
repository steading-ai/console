// A real HTTP server on a real unix socket stands in for mill serve's
// transport, the same pattern cmd/steading/handler_test.go's unixBackend
// uses on the Go side — not a mock of mill's responses, a real server
// answering canned ones, so the request framing and the polling loops are
// what's under test.
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NoRunError, advanceTo, callMill, startRun, waitForDone, waitForNotResumable } from "./run";

let dir: string;
let socketPath: string;
let server: http.Server | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "run-test-"));
  socketPath = join(dir, "mill.sock");
});

afterEach(async () => {
  if (server) await new Promise((r) => server!.close(r));
  rmSync(dir, { recursive: true, force: true });
});

function serve(handler: (method: string, path: string, body: string) => { status: number; body: unknown }) {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const { status, body } = handler(req.method ?? "", req.url ?? "", Buffer.concat(chunks).toString("utf8"));
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    });
  });
  server.listen(socketPath);
  return new Promise<void>((resolve) => server!.once("listening", () => resolve()));
}

describe("callMill", () => {
  it("POSTs Connect-JSON framing to /mill.v1.StoreService/<method>", async () => {
    let seen: { method: string; path: string; body: string } | undefined;
    await serve((method, path, body) => {
      seen = { method, path, body };
      return { status: 200, body: { ok: true } };
    });

    const res = await callMill<{ ok: boolean }>(socketPath, "Health", { hello: "world" });

    expect(res).toEqual({ ok: true });
    expect(seen).toEqual({
      method: "POST",
      path: "/mill.v1.StoreService/Health",
      body: JSON.stringify({ hello: "world" }),
    });
  });

  it("rejects on a non-2xx response, with the body in the error", async () => {
    await serve(() => ({ status: 500, body: { code: "internal", message: "boom" } }));
    await expect(callMill(socketPath, "Health", {})).rejects.toThrow(/500/);
  });
});

describe("startRun", () => {
  it("polls ListRuns until a run appears, then returns its id", async () => {
    let calls = 0;
    await serve((_method, path, body) => {
      expect(path).toBe("/mill.v1.StoreService/ListRuns");
      expect(JSON.parse(body)).toEqual({ project: "steading-e2e", nodeRef: "steading-e2e#1" });
      calls++;
      if (calls < 3) return { status: 200, body: { runs: [] } };
      return { status: 200, body: { runs: [{ run: { id: "run-1" } }] } };
    });

    const id = await startRun(socketPath, "steading-e2e", "steading-e2e#1", 5000);

    expect(id).toBe("run-1");
    expect(calls).toBe(3);
  });

  it("throws once the timeout elapses with no run", async () => {
    await serve(() => ({ status: 200, body: { runs: [] } }));
    const err = await startRun(socketPath, "steading-e2e", "steading-e2e#1", 300).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NoRunError);
    expect((err as Error).message).toMatch(/within 300ms/);
  });

  it("lets a failing mill call through as itself, not as NoRunError", async () => {
    await serve(() => ({ status: 500, body: { code: "internal", message: "boom" } }));
    const err = await startRun(socketPath, "steading-e2e", "steading-e2e#1", 300).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(NoRunError);
  });

  it("treats an omitted runs field as none yet, not a crash", async () => {
    // protojson omits an empty repeated field rather than emitting [],
    // so an in-flight ListRuns response is `{}` on the wire, not `{"runs":[]}`.
    await serve(() => ({ status: 200, body: {} }));
    await expect(startRun(socketPath, "steading-e2e", "steading-e2e#1", 300)).rejects.toThrow(/within 300ms/);
  });
});

describe("advanceTo", () => {
  it("returns once the named step's latest attempt is running", async () => {
    await serve(() => ({
      status: 200,
      body: {
        summary: { run: { status: "RUN_STATUS_RUNNING" } },
        steps: [
          { stepRun: { stepName: "gather-context", attempt: 1, status: "STEP_RUN_STATUS_CLOSED" } },
          { stepRun: { stepName: "implement", attempt: 1, status: "STEP_RUN_STATUS_RUNNING" } },
        ],
      },
    }));

    await expect(advanceTo(socketPath, "run-1", "implement", 1000)).resolves.toBeUndefined();
  });

  it("picks the latest attempt when a step was retried", async () => {
    await serve(() => ({
      status: 200,
      body: {
        summary: { run: { status: "RUN_STATUS_RUNNING" } },
        steps: [
          { stepRun: { stepName: "gather-context", attempt: 1, status: "STEP_RUN_STATUS_SUPERSEDED" } },
          { stepRun: { stepName: "gather-context", attempt: 2, status: "STEP_RUN_STATUS_CLOSED" } },
        ],
      },
    }));

    await expect(advanceTo(socketPath, "run-1", "gather-context", 1000)).resolves.toBeUndefined();
  });

  it("throws once the timeout elapses without reaching running or closed", async () => {
    await serve(() => ({
      status: 200,
      body: { summary: { run: { status: "RUN_STATUS_RUNNING" } }, steps: [] },
    }));
    await expect(advanceTo(socketPath, "run-1", "implement", 300)).rejects.toThrow(/within 300ms/);
  });

  it("treats an omitted steps field as none yet, not a crash", async () => {
    await serve(() => ({ status: 200, body: { summary: { run: { status: "RUN_STATUS_RUNNING" } } } }));
    await expect(advanceTo(socketPath, "run-1", "implement", 300)).rejects.toThrow(/within 300ms/);
  });
});

describe("waitForDone", () => {
  it("returns once the run's status is done", async () => {
    let calls = 0;
    await serve(() => {
      calls++;
      const status = calls < 2 ? "RUN_STATUS_RUNNING" : "RUN_STATUS_DONE";
      return { status: 200, body: { summary: { run: { status } }, steps: [] } };
    });

    await expect(waitForDone(socketPath, "run-1", 5000)).resolves.toBeUndefined();
  });

  it("throws immediately when the run ends failed rather than waiting out the timeout", async () => {
    await serve(() => ({
      status: 200,
      body: { summary: { run: { status: "RUN_STATUS_FAILED" } }, steps: [] },
    }));
    await expect(waitForDone(socketPath, "run-1", 5000)).rejects.toThrow(/RUN_STATUS_FAILED/);
  });
});

describe("waitForNotResumable", () => {
  it("polls Inspect for the run and waits through every resumable status", async () => {
    const statuses = ["RUN_STATUS_SELECTING", "RUN_STATUS_RUNNING", "RUN_STATUS_STOPPED", "RUN_STATUS_PARKED"];
    const seen: { path: string; body: string }[] = [];
    await serve((_method, path, body) => {
      seen.push({ path, body });
      const status = statuses[Math.min(seen.length - 1, statuses.length - 1)];
      return { status: 200, body: { summary: { run: { status } }, steps: [] } };
    });

    await expect(waitForNotResumable(socketPath, "run-1", 5000)).resolves.toBe("RUN_STATUS_PARKED");
    expect(seen).toHaveLength(4);
    for (const call of seen) {
      expect(call).toEqual({ path: "/mill.v1.StoreService/Inspect", body: JSON.stringify({ id: "run-1" }) });
    }
  });

  it.each(["RUN_STATUS_DONE", "RUN_STATUS_FAILED", "RUN_STATUS_WAITING", "RUN_STATUS_ABANDONED"])(
    "returns %s as it finds it, leaving the caller to decide whether that ending is acceptable",
    async (status) => {
      await serve(() => ({ status: 200, body: { summary: { run: { status } }, steps: [] } }));
      await expect(waitForNotResumable(socketPath, "run-1", 5000)).resolves.toBe(status);
    },
  );

  it("throws, naming the last status, when the run stays resumable past the timeout", async () => {
    await serve(() => ({ status: 200, body: { summary: { run: { status: "RUN_STATUS_STOPPED" } }, steps: [] } }));
    await expect(waitForNotResumable(socketPath, "run-1", 300)).rejects.toThrow(/still resumable after 300ms \(last: RUN_STATUS_STOPPED\)/);
  });
});
