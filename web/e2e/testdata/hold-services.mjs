// A stand-in for Playwright's runner in services.test.ts: starts one run's
// services, prints what it started as one JSON line, then waits to be
// signaled or killed. With --mill-bin it starts with that binary instead,
// to fail after Postgres is up; it then prints the error and exits 1.
import { startServices } from "../services.ts";

const i = process.argv.indexOf("--mill-bin");
const opts = i > 0 ? { millBin: process.argv[i + 1] } : {};
try {
  const s = await startServices(opts);
  console.log(JSON.stringify({ containerName: s.containerName, dir: s.dir, skiftPid: s.skift.pid, millPid: s.mill.pid }));
  setInterval(() => {}, 1 << 30);
} catch (err) {
  console.log(JSON.stringify({ error: String(err) }));
  process.exit(1);
}
