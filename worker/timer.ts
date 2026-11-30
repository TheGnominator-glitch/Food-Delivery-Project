// FR26-FR29: the timer process (architecture diagram: "Timer process for order status and driver movement").
// FR4, FR24, FR27, NFR8: on every tick it also sends the queued Discord messages (decision: one process).
// It runs next to the website, in its own terminal: npx tsx worker/timer.ts   (Ctrl+C stops it)
// Stop it while running the test suites, so it does not move their test orders.

import "./env";
import { TIMER_TICK_MS } from "../lib/constants";
import { runTick, simulationSpeed } from "../lib/orderTimer";
import { runNotifications } from "../lib/notifier";
import { discordConfig } from "../lib/discord";
import { closePool, enablePool } from "../lib/db";

let stopping = false;
process.on("SIGINT", () => {
  if (stopping) process.exit(1);
  stopping = true;
  console.log("\nStopping after this tick… (Ctrl+C again to quit now)");
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const time = () => new Date().toLocaleTimeString();

async function main() {
  // NFR1: the timer runs all day, so it reuses pooled connections instead of opening new ones every tick
  enablePool();
  const speed = simulationSpeed();
  console.log(`Order timer running: a tick every ${TIMER_TICK_MS / 1000} s, at ${speed}x speed. Ctrl+C stops it.`);
  // FR35, NFR6: without Discord settings the app works the same; messages simply wait in the queue
  console.log(discordConfig()
    ? "Discord notifications: on."
    : "Discord notifications: off (DISCORD_* settings missing in .env.local); messages stay queued.");

  while (!stopping) {
    try {
      const report = await runTick(speed);
      for (const r of report.routes) {
        const how = r.source === "osrm" ? "road route from OSRM" : "straight line (OSRM unavailable)";
        console.log(`${time()}  order ${r.orderId}: ${how}, ${r.distanceKm} km`);
      }
      for (const c of report.changes) console.log(`${time()}  order ${c.orderId}: ${c.from} -> ${c.to}`);
      for (const e of report.errors) console.error(`${time()}  order ${e.orderId}: ${e.message}`);
    } catch (err) {
      // A tick that cannot reach Oracle is retried on the next one
      console.error(`${time()}  tick failed: ${(err as Error).message}`);
    }
    // Sending runs separately, so a Discord or queue problem never stops orders from moving
    try {
      const n = await runNotifications();
      const parts = [
        n.sent && `${n.sent} sent`, n.retried && `${n.retried} to retry`, n.failed && `${n.failed} failed`,
        n.cancelled && `${n.cancelled} cancelled (opted out)`, n.expired && `${n.expired} expired (Discord not connected)`,
      ].filter(Boolean);
      if (parts.length) console.log(`${time()}  notifications: ${parts.join(", ")}`);
    } catch (err) {
      console.error(`${time()}  notifications failed: ${(err as Error).message}`);
    }
    // Ticks never overlap: the next one starts only after this one finished and the pause passed
    for (let waited = 0; waited < TIMER_TICK_MS && !stopping; waited += 250) await sleep(250);
  }
  await closePool();
  console.log("Order timer stopped.");
}

main().catch((err) => {
  console.error("Order timer could not start:", (err as Error).message);
  process.exit(1);
});
