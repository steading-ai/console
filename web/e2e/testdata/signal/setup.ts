// Starts one run's services in Playwright's runner, as e2e/global-setup.ts
// does, and reports what it started on one HELD line for the test to read.
// With SIGNAL_HOLD_SETUP=1 it then stays in global setup, as the real one
// does for about 30s while it drives its fixture runs, so a signal can land
// there: before global teardown has anything to read.
import { startServices } from "../../services";

export default async function setup(): Promise<void> {
  const s = await startServices();
  const held = { containerName: s.containerName, dir: s.dir };
  if (process.env.SIGNAL_HOLD_SETUP !== "1") process.env.STEADING_E2E_SIGNAL_STATE = JSON.stringify(held);
  console.log(`HELD ${JSON.stringify(held)}`);
  if (process.env.SIGNAL_HOLD_SETUP === "1") await new Promise((r) => setTimeout(r, 80000));
}
