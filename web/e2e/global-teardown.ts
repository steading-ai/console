// Undoes global-setup.ts: the steading binary, skift serve, mill serve,
// anything else the run spawned, the podman container with its volumes, and
// the run's temp directory. Global setup and teardown share the CLI's own
// process, not a worker's, so the pids and paths setup discovered are read
// back from process.env rather than an import — Playwright loads the two
// files as separate modules.
import type { State } from "./global-setup";
import { disarmReaper, reap, stopByPid } from "./services";

export default async function globalTeardown(): Promise<void> {
  const raw = process.env.STEADING_E2E_STATE;
  if (!raw) return; // global setup never got far enough to leave anything running

  const state = JSON.parse(raw) as State;

  // The three it knows by pid stop gracefully first; reap then catches what
  // a spec spawned or restarted itself (a skift serve brought back after a
  // restart scenario, say), which no pid in State names.
  await Promise.all([stopByPid(state.steadingPid), stopByPid(state.millPid), stopByPid(state.skiftPid)]);
  // reap stops what's left (a spec's restarts), then keeps the run's service
  // logs in web/test-results/service-logs before it deletes the folder.
  disarmReaper(state.containerName);
  reap(state.containerName, state.servicesDir);
}
