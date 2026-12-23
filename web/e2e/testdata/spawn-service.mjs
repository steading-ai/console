// A stand-in for a Playwright worker in services.test.ts: starts one service
// through spawnService (a node one-liner that prints a line every 100ms),
// prints its pid as one JSON line, then exits, as a worker does after a
// test fails. The service must outlive it, still logging (console#146).
import { spawnService } from "../services.ts";

const dir = process.argv[2];
const child = spawnService(dir, "ticker", process.execPath, ["-e", "setInterval(() => console.log('tick'), 100)"]);
console.log(JSON.stringify({ pid: child.pid }));
process.exit(0);
