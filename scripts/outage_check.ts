// White-box exception paths: the routes must answer a clean 500 (never crash) when the database fails.
// No input can reach these paths, so they are verified with Oracle stopped:
//   1. Open Windows "Services" and stop OracleServiceXE
//   2. npx tsx scripts/outage_check.ts   (the dev server must be running)
//   3. Start OracleServiceXE again
// Each new module adds its exception paths here.

import { spawn } from "child_process";

const BASE = "http://localhost:3000";
const FAKE_TOKEN = "f".repeat(64);

let passed = 0;
let failed = 0;

const ipPrefix = `10.${1 + Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;
let ipCounter = 0;
const nextIp = () => `${ipPrefix}.${++ipCounter}`;

// Sends a request and returns the status and message
async function call(method: string, path: string, opts: { body?: unknown; token?: string } = {}) {
  const headers: Record<string, string> = { "x-forwarded-for": nextIp() };
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  if (opts.token) headers["Cookie"] = `foodie_session=${opts.token}`;
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
  return { status: res.status, message: data.error ?? data.message ?? "" };
}

function check(id: string, path: string, reply: { status: number; message: string }, message: string) {
  const ok = reply.status === 500 && reply.message === message;
  if (ok) passed++;
  else failed++;
  const tag = ok ? "\x1b[32mPASS\x1b[0m" : "\x1b[31mFAIL\x1b[0m";
  const detail = ok ? "" : `  [expected 500, got ${reply.status} "${reply.message}". Is Oracle stopped?]`;
  console.log(`${tag}  ${id.padEnd(9)} ${path}${detail}`);
}

async function main() {
  console.log("\nException paths (Oracle must be stopped)");

  // FR3: login, path 6
  check("CP-L-06", "POST /api/login: user lookup throws -> 500",
    await call("POST", "/api/login", { body: { email: "outage@whitebox.test", password: "Passw0rd!x" } }),
    "Something went wrong logging in");

  // FR5: session check, path 1 (needs a cookie, or no database call happens)
  check("CP-ME-1", "GET /api/me: session lookup throws -> 500",
    await call("GET", "/api/me", { token: FAKE_TOKEN }),
    "Something went wrong checking your session");

  // FR7: logout, path 1 (needs a cookie, or no database call happens)
  check("CP-LO-1", "POST /api/logout: ending the session throws -> 500",
    await call("POST", "/api/logout", { token: FAKE_TOKEN }),
    "Something went wrong logging out");

  // FR8-FR11: restaurant list, path 7
  check("CP-R-07", "GET /api/restaurants: the query throws -> 500",
    await call("GET", "/api/restaurants"),
    "Something went wrong loading restaurants");

  // FR10: categories, path 2
  check("CP-C-02", "GET /api/categories: the query throws -> 500",
    await call("GET", "/api/categories"),
    "Something went wrong loading categories");

  // FR12, FR13: menu, path 2
  check("CP-MR-2", "GET /api/restaurants/[id]: the menu lookup throws -> 500",
    await call("GET", "/api/restaurants/1"),
    "Something went wrong loading this menu");

  // FR15-FR17: cart, path 1 of each handler (with a cookie, so the session lookup reaches the database)
  check("CP-CG-1", "GET /api/cart: a database step throws -> 500",
    await call("GET", "/api/cart", { token: FAKE_TOKEN }),
    "Something went wrong loading your cart");
  check("CP-CP-01", "POST /api/cart: a database step throws -> 500",
    await call("POST", "/api/cart", { token: FAKE_TOKEN, body: { menuItemId: 1, quantity: 1 } }),
    "Something went wrong updating your cart");
  check("CP-CU-1", "PATCH /api/cart/[id]: a database step throws -> 500",
    await call("PATCH", "/api/cart/1", { token: FAKE_TOKEN, body: { quantity: 1 } }),
    "Something went wrong updating your cart");
  check("CP-CD-1", "DELETE /api/cart/[id]: a database step throws -> 500",
    await call("DELETE", "/api/cart/1", { token: FAKE_TOKEN }),
    "Something went wrong updating your cart");

  // FR21, FR22: buying credits, path 1 (with a cookie, so the session lookup reaches the database)
  check("CP-CR-01", "POST /api/credits/purchase: a database step throws -> 500",
    await call("POST", "/api/credits/purchase", {
      token: FAKE_TOKEN,
      body: { amount: 25, cardNumber: "4242424242424242", expiry: "12/30", securityCode: "123" },
    }),
    "Something went wrong buying credits");

  // FR18-FR20, FR23: checkout, path 1 of each handler (with a cookie, so the session lookup reaches the database)
  check("CP-CQ-1", "GET /api/checkout: a database step throws -> 500",
    await call("GET", "/api/checkout?lat=4.809243&lng=-75.760298", { token: FAKE_TOKEN }),
    "Something went wrong loading checkout");
  check("CP-CO-01", "POST /api/checkout: a database step throws -> 500",
    await call("POST", "/api/checkout", { token: FAKE_TOKEN, body: { lat: 4.809243, lng: -75.760298, expectedTotal: 10 } }),
    "Something went wrong placing your order");

  // FR30, FR31: order tracking, path 1 of each handler (with a cookie, so the session lookup reaches the database)
  check("CP-OA-1", "GET /api/orders/active: a database step throws -> 500",
    await call("GET", "/api/orders/active", { token: FAKE_TOKEN }),
    "Something went wrong checking your orders");
  check("CP-OT-1", "GET /api/orders/tracking: a database step throws -> 500",
    await call("GET", "/api/orders/tracking", { token: FAKE_TOKEN }),
    "Something went wrong loading your order");

  // FR6, FR32, FR33: account, path 1 of each handler (with a cookie, so the session lookup reaches the database)
  check("CP-AC-01", "PATCH /api/me: a database step throws -> 500",
    await call("PATCH", "/api/me", { token: FAKE_TOKEN, body: { name: "Outage Check" } }),
    "Something went wrong saving your profile");
  check("CP-HR-1", "GET /api/orders/history: a database step throws -> 500",
    await call("GET", "/api/orders/history", { token: FAKE_TOKEN }),
    "Something went wrong loading your past orders");
  check("CP-HD-1", "GET /api/orders/history/[id]: a database step throws -> 500",
    await call("GET", "/api/orders/history/1", { token: FAKE_TOKEN }),
    "Something went wrong loading this order");

  // FR34: Discord linking, path 1 of each handler
  check("CP-DD-1", "DELETE /api/discord: a database step throws -> 500",
    await call("DELETE", "/api/discord", { token: FAKE_TOKEN }), "Something went wrong disconnecting Discord");
  for (const [id, path] of [["CP-CN-1", "/api/discord/connect"], ["CP-DC-1b", "/api/discord/callback?state=x&code=y"]]) {
    const res = await fetch(BASE + path, { headers: { Cookie: `foodie_session=${FAKE_TOKEN}` }, redirect: "manual" });
    const ok = (res.status === 307 || res.status === 302) && (res.headers.get("location") ?? "").includes("discord=error");
    if (ok) passed++;
    else failed++;
    console.log(`${ok ? "\x1b[32mPASS\x1b[0m" : "\x1b[31mFAIL\x1b[0m"}  ${id.padEnd(9)} GET ${path.split("?")[0]}: a database step throws -> back with ?discord=error` +
      (ok ? "" : `  [${res.status} ${res.headers.get("location")}]`));
  }

  // FR26: the timer process, path X(T): a tick that cannot reach Oracle is logged, and the timer keeps going.
  // FR4, FR24, FR27: the sending round after it fails on its own and is logged separately. Dummy Discord
  // settings make sure the round runs (it stops before the database without them); nothing reaches Discord.
  const timer = await new Promise<{ code: number | null; out: string }>((resolve) => {
    const child = spawn(process.execPath, ["--import", "tsx", "worker/timer.ts"], {
      env: {
        ...process.env,
        DISCORD_API_URL: "http://127.0.0.1:9", DISCORD_CLIENT_ID: "x", DISCORD_CLIENT_SECRET: "x",
        DISCORD_BOT_TOKEN: "x", DISCORD_GUILD_ID: "1", DISCORD_REDIRECT_URI: "http://localhost:3000/api/discord/callback",
      },
    });
    let out = "";
    let stopped = false;
    const feed = (chunk: Buffer) => {
      out += chunk.toString();
      if (!stopped && out.includes("notifications failed")) {
        stopped = true;
        child.kill("SIGINT");
      }
    };
    child.stdout.on("data", feed);
    child.stderr.on("data", feed);
    const guard = setTimeout(() => child.kill("SIGKILL"), 60000);
    child.on("exit", (code) => {
      clearTimeout(guard);
      resolve({ code, out });
    });
  });
  const timerOk = timer.out.includes("tick failed") && timer.code === 0;
  if (timerOk) passed++;
  else failed++;
  console.log(`${timerOk ? "\x1b[32mPASS\x1b[0m" : "\x1b[31mFAIL\x1b[0m"}  ${"CP-TM-5".padEnd(9)} ` +
    `worker/timer.ts: a tick cannot reach Oracle -> "tick failed" is logged and Ctrl+C still stops it cleanly` +
    (timerOk ? "" : `  [exit ${timer.code}: ${timer.out.trim().slice(-200)}]`));
  const notifyOk = timer.out.includes("notifications failed") && timer.out.indexOf("tick failed") < timer.out.indexOf("notifications failed");
  if (notifyOk) passed++;
  else failed++;
  console.log(`${notifyOk ? "\x1b[32mPASS\x1b[0m" : "\x1b[31mFAIL\x1b[0m"}  ${"CP-RN-0".padEnd(9)} ` +
    `worker/timer.ts: the sending round cannot reach Oracle -> "notifications failed" is logged after the tick's own error` +
    (notifyOk ? "" : `  [${timer.out.trim().slice(-200)}]`));

  console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total`);
}

main().catch((err) => {
  console.error("Run failed (is the dev server running?):", err);
  process.exit(1);
});
