// Undoes global-setup.ts: the steading binary, skift serve, mill serve,
// anything else the run spawned, the podman container with its volumes, and
// the run's temp directory. Global setup and teardown share the CLI's own
// process, not a worker's, so the pids and paths setup discovered are read
// back from process.env rather than an import — Playwright loads the two
// files as separate modules.
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { State } from "./global-setup";
import { copyServiceLogs, disarmReaper, reap, stopByPid } from "./services";

// Where the run's service logs are kept: beside the specs' own output, so
// CI's artifact of web/test-results carries them (console#146).
const SERVICE_LOGS_OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "test-results", "service-logs");

export default async function globalTeardown(): Promise<void> {
  const raw = process.env.STEADING_E2E_STATE;
  if (!raw) return; // global setup never got far enough to leave anything running

  const state = JSON.parse(raw) as State;

  // The three it knows by pid stop gracefully first; reap then catches what
  // a spec spawned or restarted itself (a skift serve brought back after a
  // restart scenario, say), which no pid in State names.
  await Promise.all([stopByPid(state.steadingPid), stopByPid(state.millPid), stopByPid(state.skiftPid)]);
  // Before reap deletes the services folder: skift's and mill's output, from
  // setup's servers and every restart a spec made, one folder per run.
  copyServiceLogs(state.servicesDir, join(SERVICE_LOGS_OUT, basename(state.servicesDir)));
  disarmReaper(state.containerName);
  reap(state.containerName, state.servicesDir);
}
