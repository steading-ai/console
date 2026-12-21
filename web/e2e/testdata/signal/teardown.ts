// Undoes setup.ts the way e2e/global-teardown.ts undoes global setup: from
// what process.env carries, since Playwright loads the two as separate
// modules.
import { disarmReaper, reap } from "../../services";

export default async function teardown(): Promise<void> {
  const raw = process.env.STEADING_E2E_SIGNAL_STATE;
  if (!raw) return;
  const { containerName, dir } = JSON.parse(raw) as { containerName: string; dir: string };
  disarmReaper(containerName);
  reap(containerName, dir);
}
