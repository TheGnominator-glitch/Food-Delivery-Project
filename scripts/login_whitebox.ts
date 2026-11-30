// FR3: white-box tests for login, one test per basis path of each graph in "diagrams/cfg/login.png":
// POST /api/login (V(G) = 11), getDummyHash (2) and findUserForLogin (2); plus MC/DC for D8, the decision
// that grants access. Path 7 needs the database to fail, so it is checked by scripts/outage_check.ts.
// Needs the dev server running. Run: npx tsx scripts/login_whitebox.ts

import "./env";
import bcrypt from "bcrypt";
import oracledb from "oracledb";
import { NextRequest } from "next/server";
import { POST as loginRoute } from "../app/api/login/route";
import { findUserForLogin } from "../lib/userRepository";

const BASE = "http://localhost:3000";

let passed = 0;
let failed = 0;
let noted = 0;

// A fake client IP per request, so the rate limiter does not interfere; random per run
const ipPrefix = `10.${1 + Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;
let ipCounter = 0;
const nextIp = () => `${ipPrefix}.${++ipCounter}`;

const rand = () => Math.random().toString(36).slice(2, 10).toUpperCase();

// The exact message each return node of the route answers with
const MSG = {
  R1: "Too many login attempts. Please try again later.",
  R2: "Request body is not valid JSON",
  R3: "Request body must be a JSON object",
  R4: "Email and password are required",
  R5: "Too many login attempts for this email. Please try again later.",
  R6: "Invalid email or password",
  R7: "Something went wrong logging in",
  R8: "Invalid email or password",
  R9: "Logged in",
};

interface Reply {
  status: number;
  message: string;
  cookie: string;
}

// Sends a POST and returns the status, the message and the session cookie (if any)
async function post(path: string, body: unknown, opts: { ip?: string; raw?: string } = {}): Promise<Reply> {
  const res = await fetch(BASE + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-forwarded-for": opts.ip ?? nextIp() },
    body: opts.raw !== undefined ? opts.raw : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
  const cookie = res.headers.getSetCookie().find((c) => c.startsWith("foodie_session=")) ?? "";
  return { status: res.status, message: data.error ?? data.message ?? "", cookie };
}

// A path is confirmed by status and message, plus any extra condition the path guarantees
function check(id: string, path: string, reply: Reply, status: number, message: string, extra = true) {
  const ok = reply.status === status && reply.message === message && extra;
  if (ok) passed++;
  else failed++;
  const tag = ok ? "\x1b[32mPASS\x1b[0m" : "\x1b[31mFAIL\x1b[0m";
  const detail = ok ? "" : `  [expected ${status} "${message}", got ${reply.status} "${reply.message}"]`;
  console.log(`${tag}  ${id.padEnd(11)} ${path}${detail}`);
}

// A check on a value rather than on an HTTP reply
function checkTrue(id: string, path: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  const tag = ok ? "\x1b[32mPASS\x1b[0m" : "\x1b[31mFAIL\x1b[0m";
  console.log(`${tag}  ${id.padEnd(11)} ${path}${ok ? "" : `  [${detail}]`}`);
}

// A path that cannot be run from here, with the reason and where it is verified instead
function note(id: string, path: string, reason: string) {
  noted++;
  console.log(`\x1b[33mNOTE\x1b[0m  ${id.padEnd(11)} ${path}  [${reason}]`);
}

// Creates a test account through the real signup endpoint
async function register(password: string) {
  const account = {
    id: "TST" + rand(),
    name: "Login Whitebox",
    email: `tst${rand().toLowerCase()}@whitebox.test`,
    password,
    phone: "+573001234567",
    addressLat: 4.8133, addressLng: -75.6961,
    notifyOptIn: false,
  };
  const res = await post("/api/signup", account);
  if (res.status !== 201) throw new Error(`Setup failed: signup returned ${res.status}`);
  return account;
}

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
    // Setup: one normal account, and one whose password is exactly 72 bytes
    const user = await register("Passw0rd!x");
    const longUser = await register("a".repeat(72));
    const unknownEmail = `tst${rand().toLowerCase()}@whitebox.test`;

    console.log("\nBasis paths (V(G) = 11)");

    // Path 1: sixty attempts from one address fill its limit, and the 61st takes the rate-limit exit
    // (empty bodies, so no email's own limit is touched)
    const ip = nextIp();
    for (let i = 0; i < 60; i++) await post("/api/login", {}, { ip });
    check("CP-L-01", "D1(T) -> R1", await post("/api/login", { email: user.email, password: user.password }, { ip }), 429, MSG.R1);

    check("CP-L-02", "D1(F) D2(T) -> R2", await post("/api/login", null, { raw: '{"email":' }), 400, MSG.R2);
    check("CP-L-03", "D1-D2(F) D3(T) -> R3", await post("/api/login", []), 400, MSG.R3);
    check("CP-L-04", "D1-D3(F) D4(T) -> R4", await post("/api/login", { email: user.email }), 400, MSG.R4);

    // Path 5: ten attempts for one email, each from a different address, fill the email's own limit;
    // the 11th, from yet another address, takes its exit
    const guessed = `tst${rand().toLowerCase()}@whitebox.test`;
    for (let i = 0; i < 10; i++) await post("/api/login", { email: guessed, password: "WrongPass1!" });
    check("CP-L-05", "D1-D4(F) D5(T) -> R5",
      await post("/api/login", { email: guessed.toUpperCase(), password: "WrongPass1!" }), 429, MSG.R5);

    // Path 6: the real password plus one byte. bcrypt alone would accept it (it ignores bytes past 72),
    // so a 401 here proves D6 took its exit
    check("CP-L-06", "D1-D5(F) D6(T) -> R6",
      await post("/api/login", { email: longUser.email, password: "a".repeat(73) }), 401, MSG.R6);

    // Path 7: only a database failure reaches the outer catch; no input can
    note("CP-L-07", "D1-D6(F) D7(T) -> R7", "needs the database down: verified by outage_check.ts");

    // Path 8: unknown email -> dummy hash -> rejected
    check("CP-L-08", "D7(F) T1(F) D8(T) -> R8",
      await post("/api/login", { email: unknownEmail, password: "Passw0rd!x" }), 401, MSG.R8);

    // Path 9: known email -> the user's hash -> wrong password -> rejected
    check("CP-L-09", "D7(F) T1(T) D8(T) -> R8",
      await post("/api/login", { email: user.email, password: "WrongPass1!" }), 401, MSG.R8);

    // Path 10: known email, right password -> session cookie
    const ok = await post("/api/login", { email: user.email, password: user.password });
    check("CP-L-10", "D7(F) T1(T) D8(F) D9(F) -> R9", ok, 200, MSG.R9, ok.cookie !== "");
    note("CP-L-11", "D9(T) -> R9",
      "only if the database fails between creating the session and queueing the login message; logged, login still succeeds");

    console.log("\nMC/DC for D8: !user || !passwordMatches");
    const mc1 = await post("/api/login", { email: user.email, password: user.password });
    check("MC-L-D8-1", "F F (user found, password right) -> logged in", mc1, 200, MSG.R9, mc1.cookie !== "");
    // The dummy password matches the dummy hash, so only "no user" stops this login
    check("MC-L-D8-2", "T F (no user, dummy password matches) -> rejected",
      await post("/api/login", { email: unknownEmail, password: "dummy-password-for-timing" }), 401, MSG.R8);
    check("MC-L-D8-3", "F T (user found, password wrong) -> rejected",
      await post("/api/login", { email: user.email, password: "WrongPass1!" }), 401, MSG.R8);

    // getDummyHash is private to the route, so the route runs here, in this process, with bcrypt.hash counted
    console.log("\ngetDummyHash() (V(G) = 2), through POST /api/login in this process");
    const realHash = bcrypt.hash;
    let hashes = 0;
    (bcrypt as { hash: unknown }).hash = (...args: unknown[]) => {
      hashes++;
      return (realHash as (...a: unknown[]) => unknown)(...args);
    };
    try {
      const login = (email: string) => loginRoute(new NextRequest("http://localhost/api/login", {
        method: "POST", headers: { "Content-Type": "application/json", "x-forwarded-for": nextIp() },
        body: JSON.stringify({ email, password: "Passw0rd!x" }),
      }));
      const firstTry = await login(unknownEmail);
      checkTrue("CP-DH-1", "D1(T) -> N1 -> R1: no dummy hash yet -> made once", firstTry.status === 401 && hashes === 1, `${firstTry.status}, ${hashes} hashes`);
      const secondTry = await login(`tst${rand().toLowerCase()}@whitebox.test`);
      checkTrue("CP-DH-2", "D1(F) -> R1: the dummy hash is reused", secondTry.status === 401 && hashes === 1, `${secondTry.status}, ${hashes} hashes`);
    } finally {
      (bcrypt as { hash: unknown }).hash = realHash;
    }

    console.log("\nfindUserForLogin(email) (V(G) = 2)");
    checkTrue("CP-FU-1", "D1(T) -> R1: unknown email -> null", (await findUserForLogin(unknownEmail)) === null);
    const found = await findUserForLogin(user.email.toUpperCase());
    checkTrue("CP-FU-2", "D1(F) -> R2: known email, any case -> its id and hash",
      found?.id === user.id && found.passwordHash.startsWith("$2"), JSON.stringify(found));
  } finally {
    await cleanup();
    await db.close();
  }

  console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total (${noted} verified separately)`);
}

main().catch((err) => {
  console.error("Test run failed:", err);
  process.exit(1);
});
