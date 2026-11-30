// White-box tests for signup: one test per basis path of each graph in "diagrams/cfg/signup.png":
// POST /api/signup (V(G) = 17), createUser (4), insertUser (2), the rate limiter's checkRateLimit (2),
// sweepExpired (4), getClientIp (2) and its store setup (2), getConnection (3), getPool (3) and closePool (3);
// plus MC/DC for the compound decisions, and a check of the connection pool under load.
// Needs the dev server running. Run: npx tsx scripts/signup_whitebox.ts
import "./env";
import { spawnSync } from "child_process";
import path from "path";
import bcrypt from "bcrypt";
import oracledb from "oracledb";
import { NextRequest } from "next/server";
import { POST as signupRoute } from "../app/api/signup/route";
import { createUser } from "../lib/userRepository";
import { getConnection } from "../lib/db";

const URL = "http://localhost:3000/api/signup";

let passed = 0;
let failed = 0;
let noted = 0;

// A fake client IP per request, so the rate limiter (NFR4) does not interfere; random per run
const ipPrefix = `10.${1 + Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;
let ipCounter = 0;
const nextIp = () => `${ipPrefix}.${++ipCounter}`;

const rand = () => Math.random().toString(36).slice(2, 10).toUpperCase();

// A valid signup; each path changes one field
function validBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "TST" + rand(),
    name: "Test User",
    email: `tst${rand().toLowerCase()}@whitebox.test`,
    password: "Passw0rd!x",
    phone: "+573001234567",
    addressLat: 4.8133, addressLng: -75.6961,
    notifyOptIn: true,
    ...overrides,
  };
}

// The exact message each return node of the route answers with
const MSG = {
  R1: "Too many signup attempts. Please try again later.",
  R2: "Request body is not valid JSON",
  R3: "Request body must be a JSON object",
  R4: "All fields are required",
  R5: "One or more fields are too long",
  R6: "Invalid email format",
  R7: "Invalid phone number format",
  R8: "Password must be between 8 and 72 characters",
  R9: "notifyOptIn must be true or false",
  R10: "Choose where your address is on the map",
  R11: "We only deliver within 15 km of Plaza de Bolívar in Pereira. Move the pin closer.",
  R12: "Something went wrong creating your account",
  R13: "An account with this email already exists. Log in instead.",
  R14: "National ID already exists",
  // R15 answers with R13's or R14's message, whichever was taken
  R16: "Account created successfully",
};

// FR28: a pin 20 km north of Plaza de Bolívar, outside the 15 km service area
const OUTSIDE_AREA = { addressLat: 4.993197, addressLng: -75.696111 };

interface Reply {
  status: number;
  message: string;
}

// Sends a signup request and returns the status and the message
async function post(body: unknown, opts: { ip?: string; raw?: string } = {}): Promise<Reply> {
  const res = await fetch(URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-forwarded-for": opts.ip ?? nextIp(),
    },
    body: opts.raw !== undefined ? opts.raw : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
  return { status: res.status, message: data.error ?? data.message ?? "" };
}

// A path is confirmed by both status and message, since several return nodes share a status
// A path that cannot be run from here, with the reason
function note(id: string, path: string, reason: string) {
  noted++;
  console.log(`\x1b[33mNOTE\x1b[0m  ${id.padEnd(9)} ${path}  [${reason}]`);
}

function check(id: string, path: string, reply: Reply, status: number, message: string) {
  const ok = reply.status === status && reply.message === message;
  if (ok) passed++;
  else failed++;
  const tag = ok ? "\x1b[32mPASS\x1b[0m" : "\x1b[31mFAIL\x1b[0m";
  const detail = ok ? "" : `  [expected ${status} "${message}", got ${reply.status} "${reply.message}"]`;
  console.log(`${tag}  ${id.padEnd(9)} ${path}${detail}`);
}

// A check on a value rather than on an HTTP reply
function checkTrue(id: string, path: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  const tag = ok ? "\x1b[32mPASS\x1b[0m" : "\x1b[31mFAIL\x1b[0m";
  console.log(`${tag}  ${id.padEnd(9)} ${path}${ok ? "" : `  [${detail}]`}`);
}

// Runs a few lines of TypeScript in a fresh Node process (a fresh copy of every module), returning what it
// printed (out) and what it logged as errors (err), whether or not the process itself ended in an error
function runFresh(code: string, env: Record<string, string> = {}): { out: string; err: string } {
  const run = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code], {
    env: { ...process.env, ...env }, encoding: "utf8",
  });
  return { out: run.stdout ?? "", err: run.stderr ?? "" };
}
const libFile = (name: string) => JSON.stringify(path.resolve("lib", name));
// The last line of a fresh process's output that is JSON (anything logged before it is skipped)
const lastJson = (output: string): Record<string, unknown> => {
  const line = output.trim().split("\n").reverse().find((l) => l.startsWith("{"));
  try {
    return line ? JSON.parse(line) : {};
  } catch {
    return {};
  }
};
// Whether this process has the website's pool open (it should not: scripts use single connections)
const poolOpen = () => {
  try {
    oracledb.getPool("foodie");
    return true;
  } catch {
    return false;
  }
};

type Store = Map<string, { timestamps: number[]; windowMs: number }>;

async function main() {
  const db = await oracledb.getConnection({
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    connectString: process.env.DB_CONNECT_STRING,
  });

  // Deletes test sessions and users (IDs starting with TST), sessions first
  const cleanup = async () => {
    await db.execute("DELETE FROM notification_queue WHERE user_id LIKE 'TST%'"); // FR4: signup and login confirmations
    await db.execute("DELETE FROM sessions WHERE user_id LIKE 'TST%'");
    await db.execute("DELETE FROM users WHERE id LIKE 'TST%'");
    await db.commit();
  };
  await cleanup();

  try {
    // Setup: one registered account for paths 12 and 13 to collide with
    const existing = validBody();
    await post(existing);

    console.log("\nBasis paths (V(G) = 17)");

    // Path 1: thirty attempts fill the limit, and the 31st takes the rate-limit exit
    const ip = nextIp();
    for (let i = 0; i < 30; i++) await post({}, { ip });
    check("CP-CB-01", "D1(T) -> R1", await post({}, { ip }), 429, MSG.R1);

    check("CP-CB-02", "D1(F) D2(T) -> R2", await post(null, { raw: '{"id":' }), 400, MSG.R2);
    check("CP-CB-03", "D1-D2(F) D3(T) -> R3", await post([]), 400, MSG.R3);
    check("CP-CB-04", "D1-D3(F) D4(T) -> R4", await post(validBody({ name: "" })), 400, MSG.R4);
    check("CP-CB-05", "D1-D4(F) D5(T) -> R5", await post(validBody({ name: "A".repeat(121) })), 400, MSG.R5);
    check("CP-CB-06", "D1-D5(F) D6(T) -> R6", await post(validBody({ email: "bad" })), 400, MSG.R6);
    check("CP-CB-07", "D1-D6(F) D7(T) -> R7", await post(validBody({ phone: "12ab" })), 400, MSG.R7);
    check("CP-CB-08", "D1-D7(F) D8(T) -> R8", await post(validBody({ password: "short1" })), 400, MSG.R8);
    check("CP-CB-09", "D1-D8(F) D9(T) -> R9", await post(validBody({ notifyOptIn: "false" })), 400, MSG.R9);
    // Path 10 (schema change 006): the address arrives without its pin on the map
    check("CP-CB-10", "D1-D9(F) D10(T) -> R10", await post(validBody({ addressLat: undefined, addressLng: undefined })), 400, MSG.R10);
    // Path 11 (service area): a valid pin, but 20 km from Plaza de Bolívar
    check("CP-CB-11", "D1-D10(F) D11(T) -> R11", await post(validBody(OUTSIDE_AREA)), 400, MSG.R11);
    // Path 12: 120 "ñ" pass the length check but are 240 bytes, so Oracle rejects the insert (accepted limitation)
    check("CP-CB-12", "D1-D11(F) D12(T) -> R12", await post(validBody({ name: "ñ".repeat(120) })), 500, MSG.R12);
    check("CP-CB-13", "D1-D12(F) D13(T) -> R13", await post(validBody({ email: existing.email })), 409, MSG.R13);
    check("CP-CB-14", "D1-D13(F) D14(T) -> R14", await post(validBody({ id: existing.id })), 409, MSG.R14);

    // Path 15: two signups race past D13 and D14 with the same email or ID. The route runs here, in this process,
    // and bcrypt.hash (which runs after both checks) first saves the "other" signup's account, so the checks have
    // passed and only the database's uniqueness rule can stop this one
    const realHash = bcrypt.hash;
    const race = async (winnerOf: (loser: Record<string, unknown>) => { id: unknown; email: unknown }) => {
      const loser = validBody();
      let raced = false;
      (bcrypt as { hash: unknown }).hash = async (...args: unknown[]) => {
        await db.execute(
          `INSERT INTO users (id, name, email, password_hash, phone, address_lat, address_lng, notify_opt_in)
           VALUES (:id, 'Race Winner', :email, 'x', '+573001234567', 4.8133, -75.6961, 0)`,
          winnerOf(loser) as { id: string; email: string },
          { autoCommit: true }
        );
        raced = true;
        return (realHash as (...a: unknown[]) => unknown)(...args);
      };
      try {
        const res = await signupRoute(new NextRequest("http://localhost/api/signup", {
          method: "POST", headers: { "Content-Type": "application/json", "x-forwarded-for": nextIp() }, body: JSON.stringify(loser),
        }));
        const data = (await res.json()) as { error?: string; message?: string };
        return { raced, reply: { status: res.status, message: data.error ?? data.message ?? "" } };
      } finally {
        (bcrypt as { hash: unknown }).hash = realHash;
      }
    };
    const emailRace = await race((loser) => ({ id: "TST" + rand(), email: loser.email }));
    check("CP-CB-15", "D1-D14(F) D15(T) -> R15: the same email got in first -> 409, the email message",
      emailRace.reply, 409, emailRace.raced ? MSG.R13 : "(the checks did not pass first)");
    const idRace = await race((loser) => ({ id: loser.id, email: `tst${rand().toLowerCase()}@whitebox.test` }));
    check("CP-CB-15b", "D1-D14(F) D15(T) -> R15: the same ID got in first -> 409, the ID message",
      idRace.reply, 409, idRace.raced ? MSG.R14 : "(the checks did not pass first)");

    check("CP-CB-16", "D1-D15(F) D16(F) -> R16", await post(validBody()), 201, MSG.R16);
    note("CP-CB-17", "D16(T) -> R16",
      "only if the database fails between creating the account and queueing its welcome message; logged, signup still succeeds");

    console.log("\nMC/DC for D3: typeof body !== 'object' || body === null || Array.isArray(body)");
    check("MC-D3-1", "F F F (object) -> continues to D4", await post({}), 400, MSG.R4);
    check("MC-D3-2", "T F F (text)", await post(null, { raw: '"hola"' }), 400, MSG.R3);
    check("MC-D3-3", "F T F (null)", await post(null, { raw: "null" }), 400, MSG.R3);
    check("MC-D3-4", "F F T (array)", await post([]), 400, MSG.R3);

    // D4's blank condition (Account module): it alone decides the outcome; the all-false case is CP-CB-14.
    // The five "missing" conditions are uniform and covered by CP-CB-04.
    console.log("\nMC/DC for D4's blank condition: ... || isBlank(name)");
    check("MC-D4-1", "isBlank(name) T, the rest F", await post(validBody({ name: "   " })), 400, MSG.R4);

    console.log("\nMC/DC for D9: notifyOptIn !== undefined && typeof notifyOptIn !== 'boolean'");
    const absent = validBody();
    delete absent.notifyOptIn;
    check("MC-D9-1", "F T (absent) -> accepted", await post(absent), 201, MSG.R16);
    check("MC-D9-2", "T F (false) -> accepted", await post(validBody({ notifyOptIn: false })), 201, MSG.R16);
    check("MC-D9-3", 'T T (text "false") -> rejected', await post(validBody({ notifyOptIn: "false" })), 400, MSG.R9);

    // FR1, FR28 (schema change 006): each coordinate alone decides the outcome
    console.log("\nMC/DC for D10: !isLatitude(addressLat) || !isLongitude(addressLng)");
    check("MC-D10-1", "F F (a point in Pereira) -> accepted", await post(validBody()), 201, MSG.R16);
    check("MC-D10-2", "T F (latitude 91) -> rejected", await post(validBody({ addressLat: 91 })), 400, MSG.R10);
    check("MC-D10-3", 'F T (longitude "-75.69", text) -> rejected', await post(validBody({ addressLng: "-75.69" })), 400, MSG.R10);

    // ---------------------------------------------------------------- createUser
    console.log("\ncreateUser(user) (V(G) = 4)");
    const optInOf = async (id: string) =>
      Number(((await db.execute("SELECT notify_opt_in FROM users WHERE id = :id", { id })).rows as unknown[][])[0]?.[0]);
    const newUser = (overrides: Record<string, unknown> = {}) => ({
      id: "TST" + rand(), name: "Create User", email: `tst${rand().toLowerCase()}@whitebox.test`,
      passwordHash: "not-a-real-hash", phone: "+573001234567", addressPoint: { lat: 4.8133, lng: -75.6961 }, notifyOptIn: false,
      ...overrides,
    });
    const fresh = newUser();
    const created = await createUser(fresh);
    checkTrue("CP-CU-1", 'D1(F) -> R1: a new account -> "created"', created === "created" && (await optInOf(fresh.id)) === 0, String(created));
    const tooLong = await createUser(newUser({ name: "ñ".repeat(120) })).then(String, (err) => `error ${(err as { errorNum?: number }).errorNum}`);
    checkTrue("CP-CU-2", "D1(T) D2(T) -> R2: any other database error (ORA-12899) -> rethrown", tooLong === "error 12899", tooLong);
    const sameEmail = await createUser(newUser({ email: fresh.email }));
    checkTrue("CP-CU-3", 'D1(T) D2(F) T1(T) -> R3: email already registered -> "email-taken"', sameEmail === "email-taken", sameEmail);
    const sameId = await createUser(newUser({ id: fresh.id }));
    checkTrue("CP-CU-4", 'D1(T) D2(F) T1(F) -> R4: ID already registered -> "id-taken"', sameId === "id-taken", sameId);

    console.log("\ninsertUser(user), through createUser (V(G) = 2)");
    const optedIn = newUser({ notifyOptIn: true });
    await createUser(optedIn);
    checkTrue("CP-IU-1", "T1(T) -> N1: opted in -> notify_opt_in = 1", (await optInOf(optedIn.id)) === 1);
    const optedOut = newUser({ notifyOptIn: false });
    await createUser(optedOut);
    checkTrue("CP-IU-2", "T1(F) -> N2: not opted in -> notify_opt_in = 0", (await optInOf(optedOut.id)) === 0);

    // ---------------------------------------------------------------- the rate limiter (NFR4)
    // Both runs use a fresh process: this one has already loaded the limiter (path 15 ran the signup route here)
    console.log("\nrate limit store, module load (V(G) = 2)");
    const g = globalThis as unknown as { rateLimitStore?: Store };
    const { checkRateLimit, getClientIp } = await import("../lib/rateLimit");
    const made = runFresh(`console.log(globalThis.rateLimitStore === undefined);
      await import(${libFile("rateLimit.ts")});
      console.log(globalThis.rateLimitStore instanceof Map && globalThis.rateLimitStore.size === 0);`).out.trim();
    checkTrue("CP-RS-1", "D1(T) -> N1: no store yet -> an empty one is created", made === "true\ntrue", made);
    // D1(F) is what hot reloading does in development: a fresh copy of the module finds the store already there
    const kept = runFresh(`globalThis.rateLimitStore = new Map([["kept", { timestamps: [1], windowMs: 1 }]]);
      await import(${libFile("rateLimit.ts")}); console.log(globalThis.rateLimitStore.has("kept"));`).out.trim();
    checkTrue("CP-RS-2", "D1(F) -> R1: a store already there (hot reload) is kept", kept.endsWith("true"), kept);

    console.log("\ncheckRateLimit(key, limit, windowMs) (V(G) = 2)");
    const key = `test:${rand()}`;
    const first = checkRateLimit(key, 2, 60_000);
    checkTrue("CP-RL-1", "D1(F) -> R2: under the limit -> allowed", first.allowed && first.remaining === 1, JSON.stringify(first));
    checkRateLimit(key, 2, 60_000);
    const third = checkRateLimit(key, 2, 60_000);
    checkTrue("CP-RL-2", "D1(T) -> R1: limit reached -> not allowed, with a wait",
      !third.allowed && third.retryAfterSeconds > 0 && third.retryAfterSeconds <= 60, JSON.stringify(third));

    // sweepExpired runs inside checkRateLimit at most every 10 minutes; Date.now is moved forward to reach it
    console.log("\nsweepExpired(now), through checkRateLimit (V(G) = 4)");
    const store = g.rateLimitStore as Store;
    const realNow = Date.now;
    const t0 = realNow() + 11 * 60_000;
    try {
      store.clear();
      Date.now = () => t0;
      checkRateLimit(`test:${rand()}`, 5, 60_000);
      checkTrue("CP-SW-1", "D1(F) L1(F) -> R2: due, nothing stored -> nothing to forget", store.size === 1, `${store.size} keys`);
      store.set("stale", { timestamps: [t0 - 3_600_000], windowMs: 60_000 });
      Date.now = () => t0 + 60_000;
      checkRateLimit(`test:${rand()}`, 5, 60_000);
      checkTrue("CP-SW-2", "D1(T) -> R1: under 10 min since the last sweep -> a stale key stays", store.has("stale"));
      const t1 = t0 + 12 * 60_000;
      store.set("fresh", { timestamps: [t1 - 1_000], windowMs: 60_000 });
      Date.now = () => t1;
      checkRateLimit("empty", 0, 60_000); // a limit of 0 stores an empty list: the "newest === undefined" case
      Date.now = () => t1 + 11 * 60_000;
      store.set("fresh", { timestamps: [t1 + 11 * 60_000 - 1_000], windowMs: 60_000 });
      checkRateLimit(`test:${rand()}`, 5, 60_000);
      checkTrue("CP-SW-3", "D1(F) L1(T) D2(T) -> N2: an expired key is forgotten", !store.has("stale"));
      checkTrue("CP-SW-4", "D1(F) L1(T) D2(F) -> L1: a key with recent attempts stays", store.has("fresh"));
      console.log("\nMC/DC for D2: newest === undefined || now - newest >= windowMs");
      checkTrue("MC-SW-1", "T - (no attempts stored) -> forgotten", !store.has("empty"));
      checkTrue("MC-SW-2", "F T (newest outside its window) -> forgotten", !store.has("stale"));
      checkTrue("MC-SW-3", "F F (newest inside its window) -> kept", store.has("fresh"));
    } finally {
      Date.now = realNow;
    }

    console.log("\ngetClientIp(request) (V(G) = 2)");
    const req = (headers: Record<string, string>) => new Request("http://localhost/", { headers });
    // The last address is the one the tunnel (or Next.js) added; earlier ones come from the visitor and could be made up
    checkTrue("CP-IP-1", "D1(T) -> R1: x-forwarded-for -> its last address",
      getClientIp(req({ "x-forwarded-for": "203.0.113.7, 10.0.0.1", "x-real-ip": "198.51.100.2" })) === "10.0.0.1" &&
        getClientIp(req({ "x-forwarded-for": "203.0.113.7" })) === "203.0.113.7");
    checkTrue("CP-IP-2", 'D1(F) -> R2: x-real-ip, or "unknown" without it',
      getClientIp(req({ "x-real-ip": "198.51.100.2" })) === "198.51.100.2" && getClientIp(req({})) === "unknown");

    // ---------------------------------------------------------------- the database connection
    // The website and the timer use a pool; these runs turn it on in a fresh process and always close it, so
    // the process can exit. The code each run shares:
    const dbRun = (code: string, env: Record<string, string> = {}) => lastJson(runFresh(
      `const { closePool, enablePool, getConnection, withConnection } = await import(${libFile("db.ts")});
       const oracledb = (await import("oracledb")).default;
       const poolOpen = () => { try { oracledb.getPool("foodie"); return true; } catch { return false; } };
       const out = {};
       ${code}
       await closePool();
       console.log(JSON.stringify(out));`, env).out);

    console.log("\ngetConnection() (V(G) = 3)");
    const failedConnect = runFresh(`const { getConnection } = await import(${libFile("db.ts")});
      try { await getConnection(); console.log("OPENED"); } catch { console.log("RETHROWN"); }`,
      { DB_CONNECT_STRING: "127.0.0.1:1/nothing_here" });
    checkTrue("CP-GC-1", "T1(F) D1(T) -> R1: connecting fails -> logged and rethrown",
      failedConnect.err.includes("Could not connect to Oracle") && failedConnect.out.includes("RETHROWN"),
      `${failedConnect.out}${failedConnect.err}`.slice(0, 200));
    const opened = await getConnection();
    checkTrue("CP-GC-2", "T1(F) D1(F) -> R2: a one-off script -> a connection of its own, no pool",
      typeof opened.execute === "function" && !poolOpen());
    await opened.close();
    const pooled = dbRun(`enablePool();
      const c = await getConnection();
      out.inUse = oracledb.getPool("foodie").connectionsInUse;
      await c.close();
      out.after = oracledb.getPool("foodie").connectionsInUse;
      out.open = oracledb.getPool("foodie").connectionsOpen;`);
    checkTrue("CP-GC-3", "T1(T) D1(F) -> R2: the timer (pool turned on) -> a pooled connection, kept open for reuse once closed",
      pooled.inUse === 1 && pooled.after === 0 && pooled.open === 1, JSON.stringify(pooled));

    console.log("\nMC/DC for T1: poolEnabled || process.env.NEXT_RUNTIME !== undefined");
    checkTrue("MC-GC-1", "F F (a script) -> its own connection", !poolOpen());
    checkTrue("MC-GC-2", "T F (the timer) -> the pool", pooled.inUse === 1, JSON.stringify(pooled));
    const website = dbRun(`const c = await getConnection(); out.pooled = poolOpen(); await c.close();`, { NEXT_RUNTIME: "nodejs" });
    checkTrue("MC-GC-3", "F T (inside the website) -> the pool", website.pooled === true, JSON.stringify(website));

    console.log("\ngetPool(), through getConnection with the pool on (V(G) = 3)");
    const pools = dbRun(`enablePool();
      const realCreate = oracledb.createPool;
      oracledb.createPool = async () => { throw new Error("pool refused"); };
      try { await getConnection(); out.failed = "no"; } catch (err) { out.failed = err.message; }
      out.keptAfterFailure = poolOpen();
      let creates = 0;
      oracledb.createPool = (...args) => { creates++; return realCreate.apply(oracledb, args); };
      const c1 = await getConnection(); await c1.close();
      const first = oracledb.getPool("foodie");
      const c2 = await getConnection(); await c2.close();
      out.creates = creates;
      out.same = oracledb.getPool("foodie") === first;
      out.open = first.connectionsOpen;`);
    checkTrue("CP-GP-1", "D1(T) D2(T) -> R1: the pool cannot be created -> the error reaches the request, nothing is kept",
      pools.failed === "pool refused" && pools.keptAfterFailure === false, JSON.stringify(pools));
    checkTrue("CP-GP-2", "D1(T) D2(F) -> R1: the next request tries again -> the pool is created", pools.creates === 1, JSON.stringify(pools));
    checkTrue("CP-GP-3", "D1(F) -> R1: later requests share it -> one pool, one open connection",
      pools.creates === 1 && pools.same === true && pools.open === 1, JSON.stringify(pools));

    console.log("\nclosePool() (V(G) = 3)");
    const closing = dbRun(`await closePool(); out.noPool = "nothing to do";
      enablePool();
      const c = await getConnection(); await c.close();
      await closePool();
      out.closed = !poolOpen();
      const realCreate = oracledb.createPool;
      oracledb.createPool = () => new Promise((_, reject) => setTimeout(() => reject(new Error("late")), 100));
      const pending = getConnection().catch(() => "rejected");
      await closePool();
      out.failedPool = await pending;
      oracledb.createPool = realCreate;`);
    checkTrue("CP-CP-1", "D1(T) -> R1: no pool -> nothing to do", closing.noPool === "nothing to do", JSON.stringify(closing));
    checkTrue("CP-CP-2", "D1(F) D2(F) -> R3: an open pool -> closed (and the process can exit)", closing.closed === true, JSON.stringify(closing));
    checkTrue("CP-CP-3", "D1(F) D2(T) -> R2: a pool that failed to open -> nothing to close", closing.failedPool === "rejected", JSON.stringify(closing));

    // NFR1: not a basis path; shows the pool keeps its limits when many requests arrive at once
    console.log("\nThe pool under load (NFR1)");
    const load = dbRun(`enablePool();
      let peak = 0;
      const counts = await Promise.all(Array.from({ length: 25 }, () => withConnection(async (c) => {
        peak = Math.max(peak, oracledb.getPool("foodie").connectionsOpen);
        const r = await c.execute("SELECT COUNT(*) FROM restaurant");
        return r.rows[0][0];
      })));
      out.answered = counts.filter((n) => n > 0).length;
      out.peak = peak;
      try { await withConnection(async () => { throw new Error("work fails"); }); } catch { out.workFailed = true; }
      out.inUse = oracledb.getPool("foodie").connectionsInUse;`);
    checkTrue("PL-1", "25 requests at once -> all answered, never more than 10 connections open",
      load.answered === 25 && Number(load.peak) >= 1 && Number(load.peak) <= 10, JSON.stringify(load));
    checkTrue("PL-2", "afterwards, even after a request whose work failed -> every connection back in the pool",
      load.workFailed === true && load.inUse === 0, JSON.stringify(load));
  } finally {
    await cleanup();
    await db.close();
  }

  console.log(`\n${passed} passed, ${failed} failed, ${noted} noted, ${passed + failed + noted} total`);
}

main().catch((err) => {
  console.error("Test run failed:", err);
  process.exit(1);
});
