// FR4, FR24, FR27, FR34, FR35: black-box tests for the Notifications module, using the five techniques
// (about half of roughly 60 candidate cases). Queueing is checked through the real endpoints; sending runs one
// round of the timer's sender in this process, against a fake Discord (scripts/fakeDiscord.ts).
// Needs the dev server running and the timer stopped. Run: npx tsx scripts/notify_blackbox.ts

import "./env";
import oracledb from "oracledb";
import { NextRequest } from "next/server";
import { startFakeDiscord, pointAtFakeDiscord } from "./fakeDiscord";
import { discordConfig } from "../lib/discord";
import { runNotifications } from "../lib/notifier";
import { GET as callbackRoute } from "../app/api/discord/callback/route";
import { GET as connectRoute } from "../app/api/discord/connect/route";

const BASE = "http://localhost:3000";

let passed = 0;
let failed = 0;

const ipPrefix = `10.${1 + Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;
let ipCounter = 0;
const nextIp = () => `${ipPrefix}.${++ipCounter}`;
const rand = () => Math.random().toString(36).slice(2, 10).toUpperCase();
const discordId = (ending = "") => {
  const digits = "9" + Array.from({ length: 17 }, () => Math.floor(Math.random() * 10)).join("");
  return digits.slice(0, 18 - ending.length) + ending;
};

function check(id: string, description: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  const tag = ok ? "\x1b[32mPASS\x1b[0m" : "\x1b[31mFAIL\x1b[0m";
  console.log(`${tag}  ${id.padEnd(9)} ${description}${ok ? "" : `  [${detail}]`}`);
}

async function call(method: string, path: string, opts: { body?: unknown; token?: string } = {}) {
  const headers: Record<string, string> = { "x-forwarded-for": nextIp() };
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  if (opts.token) headers["Cookie"] = `foodie_session=${opts.token}`;
  const res = await fetch(BASE + path, {
    method, headers, redirect: "manual", body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  const setCookies = res.headers.getSetCookie();
  const cookie = setCookies.find((c) => c.startsWith("foodie_session=")) ?? "";
  return { status: res.status, data, cookie, setCookies, location: res.headers.get("location") ?? "" };
}

async function route(handler: (r: NextRequest) => Promise<Response>, path: string, cookies: Record<string, string>) {
  const cookie = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join("; ");
  const res = await handler(new NextRequest(`http://localhost:3000${path}`, { headers: { cookie } }));
  const setCookies = res.headers.getSetCookie();
  const value = (name: string) => {
    const c = setCookies.find((x) => x.startsWith(`${name}=`));
    return c === undefined ? undefined : decodeURIComponent(c.split(";")[0].slice(name.length + 1));
  };
  return { location: res.headers.get("location") ?? "", value };
}
const discordParam = (location: string) => new URL(location, BASE).searchParams.get("discord");

async function main() {
  const db = await oracledb.getConnection({
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    connectString: process.env.DB_CONNECT_STRING,
  });

  // The sender works on every pending message; refuse to run while a real user has one it would send
  const realDue = ((await db.execute(
    `SELECT COUNT(*) FROM notification_queue q JOIN users u ON u.id = q.user_id
     WHERE q.status = 'pending' AND q.user_id NOT LIKE 'TST%' AND u.notify_opt_in = 1 AND u.discord_user_id IS NOT NULL`
  )).rows as number[][])[0][0];
  if (realDue > 0) {
    console.log(`${realDue} real notification(s) are waiting to be sent. Start the timer for a few seconds so it sends ` +
      "them, stop it, then run this suite again.");
    await db.close();
    process.exit(1);
  }

  const cleanup = async () => {
    await db.execute("DELETE FROM notification_queue WHERE user_id LIKE 'TST%'");
    await db.execute("DELETE FROM sessions WHERE user_id LIKE 'TST%'");
    await db.execute("DELETE FROM users WHERE id LIKE 'TST%'");
    await db.commit();
  };
  await cleanup();

  // Whether the dev server has real Discord settings (it reads the same .env.local), before this process
  // switches to the fake
  const serverConfigured = discordConfig() !== null;
  const fake = await startFakeDiscord();
  pointAtFakeDiscord(fake);

  const signup = async (label: string, notifyOptIn: boolean, name = `Notify Blackbox ${label}`) => {
    const account = {
      id: "TST" + rand(), name, email: `tst${rand().toLowerCase()}@blackbox.test`,
      password: "Passw0rd!x", phone: "+573001234567", addressLat: 4.8133, addressLng: -75.6961, notifyOptIn,
    };
    const r = await call("POST", "/api/signup", { body: account });
    const token = r.cookie.split(";")[0].split("=")[1];
    if (r.status !== 201 || !token) throw new Error(`Setup failed: signup returned ${r.status}`);
    return { ...account, token };
  };
  const link = async (userId: string, id: string | null) => {
    await db.execute("UPDATE users SET discord_user_id = :id, discord_username = :name WHERE id = :userId",
      { id, name: id ? "tst_user" : null, userId });
    await db.commit();
  };
  const queued = async (userId: string) => {
    const r = await db.execute(
      "SELECT id, message_type, status, retry_count, last_error FROM notification_queue WHERE user_id = :userId ORDER BY id",
      { userId });
    return (r.rows as unknown[][]).map(([id, type, status, retries, lastError]) => ({
      id: Number(id), type: String(type), status: String(status), retries: Number(retries),
      lastError: lastError === null ? null : String(lastError),
    }));
  };
  const statusOf = async (id: number) =>
    String(((await db.execute("SELECT status FROM notification_queue WHERE id = :id", { id })).rows as unknown[][])[0][0]);
  // Leaves the user with exactly one pending message of the given age (minutes) and returns its id
  const onlyMessage = async (userId: string, ageMinutes = 0, retries = 0, lastAttemptSecondsAgo: number | null = null) => {
    await db.execute("DELETE FROM notification_queue WHERE user_id LIKE 'TST%'");
    const out = await db.execute(
      `INSERT INTO notification_queue (user_id, message_type, retry_count, created_at, last_attempt_at)
       VALUES (:userId, 'signup', :retries, SYSDATE - :age / 1440,
               CASE WHEN :ago IS NULL THEN NULL ELSE SYSDATE - :ago / 86400 END)
       RETURNING id INTO :id`,
      { userId, retries, age: ageMinutes, ago: lastAttemptSecondsAgo, id: { dir: oracledb.BIND_OUT, type: oracledb.NUMBER } }
    );
    await db.commit();
    return Number((out.outBinds as { id: number[] }).id[0]);
  };
  const dmsTo = (id: string) => fake.messages.filter((m) => m.to === id).length;

  try {
    // ------------------------------------------------------------------------------------------------
    console.log("\n1. Equivalence partitioning (FR4, FR34, FR35)");
    const A = await signup("A", true);
    const q1 = await queued(A.id);
    check("EP-NT-1", "signing up opted in -> one welcome message queued", q1.length === 1 && q1[0].type === "signup" && q1[0].status === "pending",
      JSON.stringify(q1));
    const B = await signup("B", false);
    check("EP-NT-2", "signing up without opting in -> nothing queued, account works", (await queued(B.id)).length === 0 &&
      (await call("GET", "/api/me", { token: B.token })).status === 200);
    const login = await call("POST", "/api/login", { body: { email: A.email, password: A.password } });
    const q3 = await queued(A.id);
    check("EP-NT-3", "logging in opted in -> a login message queued",
      login.status === 200 && q3.length === 2 && q3[1].type === "login", `${login.status} ${JSON.stringify(q3)}`);
    const aDiscord = discordId();
    await link(A.id, aDiscord);
    const round4 = await runNotifications();
    const texts = fake.messages.filter((m) => m.to === aDiscord).map((m) => m.body.content ?? "");
    check("EP-NT-4", "a linked, opted-in user -> both messages delivered to their Discord, marked sent",
      round4.sent === 2 && texts[0]?.startsWith("Welcome to Foodie, Notify!") && texts[1]?.startsWith("New login to your Foodie account on") &&
        (await queued(A.id)).every((m) => m.status === "sent"),
      `${JSON.stringify(round4)} ${JSON.stringify(texts)}`);
    const ep5 = await call("GET", "/api/discord/connect?returnTo=/account");
    check("EP-NT-5", "Connect Discord without logging in -> to the login page",
      ep5.status >= 300 && ep5.status < 400 && ep5.location.endsWith("/login"), `${ep5.status} ${ep5.location}`);
    const ep6 = await call("GET", "/api/discord/connect?returnTo=/account", { token: B.token });
    const ep6ok = serverConfigured
      ? ep6.location.startsWith("https://discord.com/oauth2/authorize") && ep6.setCookies.some((c) => c.startsWith("foodie_discord_state="))
      : discordParam(ep6.location) === "unavailable";
    check("EP-NT-6", serverConfigured
      ? "Connect Discord logged in -> to Discord's approval page, with a state cookie"
      : "Connect Discord logged in, no Discord settings on the server -> back with ?discord=unavailable", ep6ok, ep6.location);

    // ------------------------------------------------------------------------------------------------
    console.log("\n2. Boundary value analysis (NFR8 retries, 24-hour hold, 1-minute retry gap)");
    await link(A.id, discordId("500"));
    const b1 = await onlyMessage(A.id, 0, 2);
    await runNotifications();
    const after1 = (await queued(A.id))[0];
    check("BV-NT-1", "the 3rd failure (2 retries used) -> still pending, retry_count 3",
      after1.status === "pending" && after1.retries === 3, JSON.stringify(after1));
    await db.execute("UPDATE notification_queue SET last_attempt_at = NULL WHERE id = :id", { id: b1 });
    await db.commit();
    await runNotifications();
    const after2 = (await queued(A.id))[0];
    check("BV-NT-2", "the 4th failure (after the 3rd retry) -> failed", after2.status === "failed" && after2.retries === 3,
      JSON.stringify(after2));
    const C = await signup("C", true); // opted in, never linked
    const b3 = await onlyMessage(C.id, 24 * 60 - 1);
    await runNotifications();
    check("BV-NT-3", "not linked, queued 23 h 59 min ago -> still waiting", (await statusOf(b3)) === "pending");
    const b4 = await onlyMessage(C.id, 24 * 60 + 1);
    await runNotifications();
    check("BV-NT-4", "not linked, queued 24 h 1 min ago -> failed", (await statusOf(b4)) === "failed");
    await link(A.id, aDiscord);
    const b5 = await onlyMessage(A.id, 0, 1, 50);
    const sentBefore5 = dmsTo(aDiscord);
    await runNotifications();
    check("BV-NT-5", "last attempt 50 s ago -> not retried yet", (await statusOf(b5)) === "pending" && dmsTo(aDiscord) === sentBefore5);
    const b6 = await onlyMessage(A.id, 0, 1, 70);
    await runNotifications();
    check("BV-NT-6", "last attempt 70 s ago -> retried (and sent)", (await statusOf(b6)) === "sent");

    // ------------------------------------------------------------------------------------------------
    console.log("\n3. Decision table: opted in x Discord linked x waited 24 h");
    const dt1 = await onlyMessage(A.id);
    await runNotifications();
    check("DT-NT-1", "opted in, linked -> sent", (await statusOf(dt1)) === "sent");
    const dt2 = await onlyMessage(C.id, 60);
    await runNotifications();
    check("DT-NT-2", "opted in, not linked, under 24 h -> waits, nothing sent", (await statusOf(dt2)) === "pending");
    const dt3 = await onlyMessage(C.id, 25 * 60);
    await runNotifications();
    check("DT-NT-3", "opted in, not linked, over 24 h -> failed", (await statusOf(dt3)) === "failed");
    const bDiscord = discordId();
    await link(B.id, bDiscord);
    const dt4 = await onlyMessage(B.id);
    await runNotifications();
    check("DT-NT-4", "opted out, linked -> cancelled, nothing sent", (await statusOf(dt4)) === "cancelled" && dmsTo(bDiscord) === 0);
    await link(B.id, null);
    const dt5 = await onlyMessage(B.id, 25 * 60);
    await runNotifications();
    check("DT-NT-5", "opted out, not linked (even over 24 h) -> cancelled", (await statusOf(dt5)) === "cancelled");

    // ------------------------------------------------------------------------------------------------
    console.log("\n4. State transition (FR34, FR36, NFR8, NFR9)");
    await link(A.id, discordId("500"));
    const st1 = await onlyMessage(A.id);
    await runNotifications();
    const mid1 = await statusOf(st1);
    await link(A.id, aDiscord);
    await db.execute("UPDATE notification_queue SET last_attempt_at = SYSDATE - 2 / 1440 WHERE id = :id", { id: st1 });
    await db.commit();
    await runNotifications();
    check("ST-NT-1", "pending -> failed attempt (still pending) -> retried -> sent", mid1 === "pending" && (await statusOf(st1)) === "sent", mid1);
    const st2 = await onlyMessage(A.id);
    await call("PATCH", "/api/me", { body: { notifyOptIn: false }, token: A.token });
    await runNotifications();
    const cancelled = await statusOf(st2);
    await call("PATCH", "/api/me", { body: { notifyOptIn: true }, token: A.token });
    await runNotifications();
    check("ST-NT-2", "pending -> user opts out -> cancelled; opting back in does not revive it",
      cancelled === "cancelled" && (await statusOf(st2)) === "cancelled", cancelled);
    const st3 = await onlyMessage(C.id);
    await runNotifications();
    const waiting = await statusOf(st3);
    const cDiscord = discordId();
    await link(C.id, cDiscord);
    await runNotifications();
    check("ST-NT-3", "waiting while not linked -> links Discord -> sent on the next round",
      waiting === "pending" && (await statusOf(st3)) === "sent" && dmsTo(cDiscord) === 1, waiting);
    const st4 = await call("DELETE", "/api/discord", { token: C.token });
    const st4b = await onlyMessage(C.id);
    await runNotifications();
    check("ST-NT-4", "linked -> Disconnect -> profile shows no Discord; new messages wait instead of sending",
      st4.status === 200 && (st4.data.user as { discordUsername?: unknown })?.discordUsername === null &&
        (await statusOf(st4b)) === "pending" && dmsTo(cDiscord) === 1,
      `${st4.status} ${JSON.stringify(st4.data)}`);

    // ------------------------------------------------------------------------------------------------
    console.log("\n5. Error guessing (FR34, NFR8)");
    const eg1 = await call("GET", `/api/discord/callback?state=${"a".repeat(32)}&code=user-${discordId()}`, { token: B.token });
    check("EG-NT-1", "a forged callback (a state this browser never got) -> ?discord=error, nothing linked",
      discordParam(eg1.location) === "error" &&
        ((await db.execute("SELECT discord_user_id FROM users WHERE id = :id", { id: B.id })).rows as unknown[][])[0][0] === null,
      eg1.location);
    const start = await route(connectRoute, "/api/discord/connect?returnTo=/account", { foodie_session: B.token });
    const state = start.value("foodie_discord_state") ?? "";
    const firstUse = await route(callbackRoute, `/api/discord/callback?state=${state}&code=user-${discordId()}`,
      { foodie_session: B.token, foodie_discord_state: state, foodie_discord_return: "/account" });
    const replay = await route(callbackRoute, `/api/discord/callback?state=${state}&code=user-${discordId()}`,
      { foodie_session: B.token, foodie_discord_state: firstUse.value("foodie_discord_state") ?? "" });
    check("EG-NT-2", "replaying a finished callback -> the first deletes the state cookie, so the second fails",
      discordParam(firstUse.location) === "connected" && firstUse.value("foodie_discord_state") === "" &&
        discordParam(replay.location) === "error",
      `${firstUse.location} | ${replay.location}`);
    const refused = await route(callbackRoute, `/api/discord/callback?state=${state}&code=user-${discordId("777")}`,
      { foodie_session: C.token, foodie_discord_state: state, foodie_discord_return: "/account" });
    check("EG-NT-3", "the bot cannot add the user to the server -> ?discord=error and not linked (messages could never arrive)",
      discordParam(refused.location) === "error" &&
        ((await db.execute("SELECT discord_user_id FROM users WHERE id = :id", { id: C.id })).rows as unknown[][])[0][0] === null,
      refused.location);
    await link(A.id, discordId("403"));
    await onlyMessage(A.id);
    await runNotifications();
    const eg4 = (await queued(A.id))[0];
    check("EG-NT-4", "the user closed their DMs (Discord code 50007) -> kept for retry, reason recorded",
      eg4.status === "pending" && eg4.retries === 1 && eg4.lastError === "Discord answered 403 (code 50007)", JSON.stringify(eg4));
    const D = await signup("D", true, "@everyone Party");
    const dDiscord = discordId();
    await link(D.id, dDiscord);
    await runNotifications();
    const dm = fake.messages.find((m) => m.to === dDiscord);
    check("EG-NT-5", 'a name starting "@everyone" -> sent with mentions switched off, so nobody is pinged',
      dm?.body.content?.startsWith("Welcome to Foodie, @everyone!") === true && JSON.stringify(dm.body.allowed_mentions) === '{"parse":[]}',
      JSON.stringify(dm));
    await link(A.id, aDiscord);
    const eg6 = await onlyMessage(A.id);
    const savedUrl = process.env.DISCORD_API_URL;
    process.env.DISCORD_API_URL = "http://127.0.0.1:9"; // nothing listens there
    const down = await runNotifications();
    process.env.DISCORD_API_URL = savedUrl;
    check("EG-NT-6", "Discord unreachable -> the round finishes, the message is kept for retry",
      down.retried === 1 && (await statusOf(eg6)) === "pending", JSON.stringify(down));
    const eg7 = await onlyMessage(A.id);
    const savedToken = process.env.DISCORD_BOT_TOKEN;
    delete process.env.DISCORD_BOT_TOKEN;
    const off = await runNotifications();
    process.env.DISCORD_BOT_TOKEN = savedToken;
    check("EG-NT-7", "no Discord settings -> nothing sent, nothing changed (the app works without Discord)",
      off.configured === false && (await statusOf(eg7)) === "pending");
    await db.execute("DELETE FROM notification_queue WHERE user_id LIKE 'TST%'");
    for (let i = 0; i < 4; i++) {
      await db.execute("INSERT INTO notification_queue (user_id, message_type) VALUES (:u, 'login')", { u: A.id });
    }
    await db.commit();
    fake.delayMs = 300;
    const before8 = dmsTo(aDiscord);
    const [r1, r2] = await Promise.all([runNotifications(), runNotifications()]);
    fake.delayMs = 0;
    check("EG-NT-8", "two senders at the same moment (two timers) -> each message delivered exactly once",
      r1.sent + r2.sent === 4 && dmsTo(aDiscord) - before8 === 4 && (await queued(A.id)).every((m) => m.status === "sent"),
      `${r1.sent}+${r2.sent} sent, ${dmsTo(aDiscord) - before8} delivered`);
  } finally {
    await cleanup();
    await db.close();
    await fake.close();
  }

  console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total`);
}

main().catch((err) => {
  console.error("Test run failed:", err);
  process.exit(1);
});
