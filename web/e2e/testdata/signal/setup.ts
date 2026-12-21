// Starts one run's services in Playwright's runner, as e2e/global-setup.ts
// does, and reports what it started on one HELD line for the test to read.
import { startServices } from "../../services";

export default async function setup(): Promise<void> {
  const s = await startServices();
  const held = { containerName: s.containerName, dir: s.dir };
  process.env.STEADING_E2E_SIGNAL_STATE = JSON.stringify(held);
  console.log(`HELD ${JSON.stringify(held)}`);
}
