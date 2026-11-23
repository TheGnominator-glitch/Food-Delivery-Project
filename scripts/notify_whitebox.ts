// FR4, FR24, FR27, FR34: white-box tests for the Notifications module, one test per basis path of each of its
// 10 graphs, plus MC/DC for its compound decisions. Graphs: diagrams/cfg/notify_link_cfg.png,
// diagrams/cfg/notify_discord_cfg.png and diagrams/cfg/notify_sender_cfg.png
// Discord is replaced by a fake server (scripts/fakeDiscord.ts); the Connect and Callback routes are called
// inside this process so they reach the fake too. Paths that need the database down are in outage_check.ts.
// Needs the dev server running and the timer stopped. Run: npx tsx scripts/notify_whitebox.ts

import "./env";
import http from "http";
import type { AddressInfo } from "net";
import oracledb from "oracledb";
import { NextRequest } from "next/server";
import { startFakeDiscord, pointAtFakeDiscord } from "./fakeDiscord";
import { DiscordError, discordConfig, exchangeCode, fetchDiscordUser, request, sendDirectMessage, type DiscordConfig } from "../lib/discord";
import { deliverMessage } from "../lib/notificationRepository";
import { messageText, runNotifications } from "../lib/notifier";
import { GET as connectRoute } from "../app/api/discord/connect/route";
import { GET as callbackRoute } from "../app/api/discord/callback/route";

const BASE = "http://localhost:3000";

let passed = 0;
let failed = 0;
let noted = 0;

const ipPrefix = `10.${1 + Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;
let ipCounter = 0;
const nextIp = () => `${ipPrefix}.${++ipCounter}`;
const rand = () => Math.random().toString(36).slice(2, 10).toUpperCase();
// An 18-digit Discord id with the chosen ending (the fake server reacts to 403, 500, 777 and 204)
const discordId = (ending = "") => {
  const digits = "9" + Array.from({ length: 17 }, () => Math.floor(Math.random() * 10)).join("");
  return digits.slice(0, 18 - ending.length) + ending;
};

function check(id: string, path: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  const tag = ok ? "\x1b[32mPASS\x1b[0m" : "\x1b[31mFAIL\x1b[0m";
  console.log(`${tag}  ${id.padEnd(11)} ${path}${ok ? "" : `  [${detail}]`}`);
}

function note(id: string, path: string, reason: string) {
  noted++;
  console.log(`\x1b[33mNOTE\x1b[0m  ${id.padEnd(11)} ${path}  [${reason}]`);
}

async function call(method: string, path: string, opts: { body?: unknown; token?: string } = {}) {
  const headers: Record<string, string> = { "x-forwarded-for": nextIp() };
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  if (opts.token) headers["Cookie"] = `foodie_session=${opts.token}`;
  const res = await fetch(BASE + path, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  const cookie = res.headers.getSetCookie().find((c) => c.startsWith("foodie_session=")) ?? "";
  return { status: res.status, data, cookie };
}

// Calls a route handler in this process, with the given cookies; returns where it redirects and what it sets
async function route(handler: (r: NextRequest) => Promise<Response>, path: string, cookies: Record<string, string> = {}) {
  const cookie = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join("; ");
  const res = await handler(new NextRequest(`http://localhost:3000${path}`, { headers: cookie ? { cookie } : {} }));
  const location = res.headers.get("location") ?? "";
  const setCookies = res.headers.getSetCookie();
  const cookieValue = (name: string) => {
    const c = setCookies.find((x) => x.startsWith(`${name}=`));
    return c === undefined ? undefined : decodeURIComponent(c.split(";")[0].slice(name.length + 1));
  };
  return { status: res.status, location, cookieValue, setCookies };
}
const discordParam = (location: string) => new URL(location, "http://localhost:3000").searchParams.get("discord");

async function main() {
  const db = await oracledb.getConnection({
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    connectString: process.env.DB_CONNECT_STRING,
  });

  // The sender works on every pending message, not only test ones; refuse to run while a real user has a
  // message it would send (it would go to the fake server and be marked sent)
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

  const fake = await startFakeDiscord();
  pointAtFakeDiscord(fake);
  const config = discordConfig() as DiscordConfig;

  // A second small server for the answers the fake Discord never gives (bad bodies), one per path prefix
  const odd = http.createServer((req, res) => {
    const send = (status: number, body: string) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(body);
    };
    const url = req.url ?? "";
    if (url === "/empty") return send(204, "");
    if (url === "/json") return send(200, '{"ok":true}');
    if (url === "/text") return send(200, "<html>not json</html>");
    if (url === "/err-code") return send(403, '{"code":50007,"message":"Cannot send messages to this user"}');
    if (url === "/err-nocode") return send(500, '{"message":"oops"}');
    if (url === "/err-code0") return send(400, '{"code":0,"message":"General error"}');
    if (url === "/notoken/oauth2/token") return send(200, '{"token_type":"Bearer"}');
    if (url === "/badid/users/@me") return send(200, '{"id":"abc","username":"x"}');
    if (url === "/numid/users/@me") return send(200, '{"id":123456,"username":"x"}');
    if (url === "/nouser/users/@me") return send(200, '{"id":"123456789012345678"}');
    if (url === "/nochan/users/@me/channels") return send(200, "{}");
    if (url === "/badchan/users/@me/channels") return send(200, '{"id":"../1"}');
    send(404, "{}");
  });
  await new Promise<void>((r) => odd.listen(0, "127.0.0.1", r));
  const oddUrl = `http://127.0.0.1:${(odd.address() as AddressInfo).port}`;
  const at = (prefix: string): DiscordConfig => ({ ...config, apiUrl: oddUrl + prefix });

  const signup = async (label: string, notifyOptIn: boolean) => {
    const account = {
      id: "TST" + rand(), name: `Notify Whitebox ${label}`, email: `tst${rand().toLowerCase()}@whitebox.test`,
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
  const optIn = async (userId: string, on: boolean) => {
    await db.execute("UPDATE users SET notify_opt_in = :v WHERE id = :userId", { v: on ? 1 : 0, userId });
    await db.commit();
  };
  // Clears every test message, then queues one for the user (with a chosen retry count) and returns its id
  const queueOne = async (userId: string, type = "signup", retries = 0) => {
    await db.execute("DELETE FROM notification_queue WHERE user_id LIKE 'TST%'");
    const out = await db.execute(
      `INSERT INTO notification_queue (user_id, message_type, retry_count) VALUES (:userId, :messageType, :retries)
       RETURNING id INTO :id`,
      { userId, messageType: type, retries, id: { dir: oracledb.BIND_OUT, type: oracledb.NUMBER } }
    );
    await db.commit();
    return Number((out.outBinds as { id: number[] }).id[0]);
  };
  const row = async (id: number) => {
    const r = await db.execute(
      "SELECT status, retry_count, last_error, sent_at, last_attempt_at FROM notification_queue WHERE id = :id", { id });
    const [status, retries, lastError, sentAt, lastAttempt] = (r.rows as unknown[][])[0];
    return { status: String(status), retries: Number(retries), lastError: lastError === null ? null : String(lastError),
      sent: sentAt !== null, attempted: lastAttempt !== null };
  };
  const linkedTo = async (userId: string) => {
    const r = await db.execute("SELECT discord_user_id, discord_username FROM users WHERE id = :userId", { userId });
    const [id, name] = (r.rows as unknown[][])[0];
    return { id: id === null ? null : String(id), name: name === null ? null : String(name) };
  };
  // Runs fn with one Discord setting removed, then puts it back
  const without = async <T>(name: string, fn: () => Promise<T>) => {
    const saved = process.env[name];
    delete process.env[name];
    try {
      return await fn();
    } finally {
      process.env[name] = saved;
    }
  };

  try {
    const A = await signup("A", true); // opted in, linked during the tests
    const B = await signup("B", false); // opted out

    // ---------------------------------------------------------------- GET /api/discord/connect
    console.log("\nGET /api/discord/connect (V(G) = 4)");
    note("CP-CN-1", "D1(T) -> R1", "needs the database down: verified by outage_check.ts");
    const cn2 = await route(connectRoute, "/api/discord/connect?returnTo=/account");
    check("CP-CN-2", "D2(T) -> R2: no session -> to /login", cn2.location.endsWith("/login"), cn2.location);
    const cn3 = await without("DISCORD_BOT_TOKEN", () =>
      route(connectRoute, "/api/discord/connect?returnTo=/account", { foodie_session: A.token }));
    check("CP-CN-3", "D3(T) -> R3: a Discord setting missing -> back with ?discord=unavailable",
      discordParam(cn3.location) === "unavailable" && new URL(cn3.location).pathname === "/account", cn3.location);
    const cn4 = await route(connectRoute, "/api/discord/connect?returnTo=/account", { foodie_session: A.token });
    const authorize = cn4.location ? new URL(cn4.location) : null;
    const state = cn4.cookieValue("foodie_discord_state") ?? "";
    check("CP-CN-4", "D1-D3(F) -> R4: to Discord's page, with the same random state in the link and in a cookie",
      authorize?.origin === "https://discord.com" && authorize.searchParams.get("scope") === "identify guilds.join" &&
        /^[0-9a-f]{32}$/.test(state) && authorize.searchParams.get("state") === state &&
        cn4.cookieValue("foodie_discord_return") === "/account",
      `${cn4.location} state=${state}`);

    // ---------------------------------------------------------------- GET /api/discord/callback
    console.log("\nGET /api/discord/callback (V(G) = 7)");
    const linkCookies = (s = state) => ({ foodie_session: A.token, foodie_discord_state: s, foodie_discord_return: "/account" });
    const dc1 = await route(callbackRoute, `/api/discord/callback?state=${state}&code=bogus`, linkCookies());
    check("CP-DC-1", "D1(T) -> R1: Discord refuses the code (the exchange throws) -> ?discord=error, nothing linked",
      discordParam(dc1.location) === "error" && (await linkedTo(A.id)).id === null, dc1.location);
    const dc2 = await route(callbackRoute, `/api/discord/callback?state=${state}&code=user-${discordId()}`,
      { foodie_discord_state: state });
    check("CP-DC-2", "D2(T) -> R2: no session -> to /login", dc2.location.endsWith("/login"), dc2.location);
    const dc3 = await route(callbackRoute, `/api/discord/callback?state=${"0".repeat(32)}&code=user-${discordId()}`, linkCookies());
    check("CP-DC-3", "D3(T) -> R3: state does not match the cookie -> ?discord=error",
      discordParam(dc3.location) === "error" && (await linkedTo(A.id)).id === null, dc3.location);
    const dc4 = await route(callbackRoute, `/api/discord/callback?state=${state}&error=access_denied`, linkCookies());
    check("CP-DC-4", "D4(T) -> R4: the user pressed Cancel on Discord -> ?discord=cancelled", discordParam(dc4.location) === "cancelled",
      dc4.location);
    const dc5 = await without("DISCORD_CLIENT_SECRET", () =>
      route(callbackRoute, `/api/discord/callback?state=${state}&code=user-${discordId()}`, linkCookies()));
    check("CP-DC-5", "D5(T) -> R5: a Discord setting missing -> ?discord=unavailable", discordParam(dc5.location) === "unavailable",
      dc5.location);
    const dc6 = await route(callbackRoute, `/api/discord/callback?state=${state}`, linkCookies());
    check("CP-DC-6", "D6(T) -> R6: no code -> ?discord=error", discordParam(dc6.location) === "error", dc6.location);
    const aDiscord = discordId();
    const before7 = fake.requests.length;
    const dc7 = await route(callbackRoute, `/api/discord/callback?state=${state}&code=user-${aDiscord}`, linkCookies());
    const joined = fake.requests.slice(before7).some((r) => r.method === "PUT" && r.path.endsWith(`/members/${aDiscord}`));
    const linked7 = await linkedTo(A.id);
    check("CP-DC-7", "D1-D6(F) -> R7: linked (id and username saved), added to the server, both cookies deleted",
      discordParam(dc7.location) === "connected" && new URL(dc7.location).pathname === "/account" &&
        linked7.id === aDiscord && linked7.name === `tst_${aDiscord.slice(-4)}` && joined &&
        dc7.cookieValue("foodie_discord_state") === "" && dc7.cookieValue("foodie_discord_return") === "",
      `${dc7.location} ${JSON.stringify(linked7)} joined=${joined}`);

    // ---------------------------------------------------------------- DELETE /api/discord
    console.log("\nDELETE /api/discord (V(G) = 3)");
    note("CP-DD-1", "D1(T) -> R1", "needs the database down: verified by outage_check.ts");
    const dd2 = await call("DELETE", "/api/discord");
    check("CP-DD-2", "D2(T) -> R2: no session -> 401", dd2.status === 401 && dd2.data.error === "Not logged in", `${dd2.status}`);
    const dd3 = await call("DELETE", "/api/discord", { token: A.token });
    check("CP-DD-3", "D1-D2(F) -> R3: 200, unlinked, the opt-in untouched",
      dd3.status === 200 && (dd3.data.user as { discordUsername?: unknown })?.discordUsername === null &&
        (dd3.data.user as { notifyOptIn?: unknown })?.notifyOptIn === true && (await linkedTo(A.id)).id === null,
      JSON.stringify(dd3.data));
    await link(A.id, aDiscord);

    // ---------------------------------------------------------------- request
    console.log("\nrequest, in lib/discord.ts (V(G) = 6)");
    check("CP-RQ-1", "D1(T) D2(F) -> R1: 204 with no body -> null", (await request(`${oddUrl}/empty`, {})) === null);
    check("CP-RQ-2", "D1(F) X(F) D2(F) -> R1: JSON body -> the parsed object",
      JSON.stringify(await request(`${oddUrl}/json`, {})) === '{"ok":true}');
    check("CP-RQ-3", "X(T) D2(F) -> R1: 200 with a body that is not JSON -> null", (await request(`${oddUrl}/text`, {})) === null);
    const fails = async (url: string) => {
      try {
        await request(url, {});
        return null;
      } catch (err) {
        return err as DiscordError;
      }
    };
    const rq4 = await fails(`${oddUrl}/err-code`);
    check("CP-RQ-4", "D2(T) D3(T) D4(T) -> R2: 403 with code 50007 -> DiscordError naming the code",
      rq4 instanceof DiscordError && rq4.status === 403 && rq4.code === 50007 && rq4.message === "Discord answered 403 (code 50007)",
      String(rq4?.message));
    const rq5 = await fails(`${oddUrl}/err-nocode`);
    check("CP-RQ-5", "D2(T) D3(F) D4(F) -> R2: 500 without a code -> DiscordError with code null",
      rq5 instanceof DiscordError && rq5.status === 500 && rq5.code === null && rq5.message === "Discord answered 500",
      String(rq5?.message));
    const rq6 = await fails(`${oddUrl}/err-code0`);
    check("CP-RQ-6", "D3(T) D4(F) -> R2: code 0 (Discord's 'general error') -> kept as 0, not named in the text",
      rq6 instanceof DiscordError && rq6.code === 0 && rq6.message === "Discord answered 400", String(rq6?.message));

    // ---------------------------------------------------------------- exchangeCode, fetchDiscordUser, sendDirectMessage
    console.log("\nexchangeCode (V(G) = 2)");
    check("CP-EX-1", "D1(F) -> R1: an access token -> returned", (await exchangeCode(config, `user-${aDiscord}`)) === `tok-${aDiscord}`);
    let ex2 = "";
    try {
      await exchangeCode(at("/notoken"), "x");
    } catch (err) {
      ex2 = (err as Error).message;
    }
    check("CP-EX-2", "D1(T) -> R2: an answer with no access token -> throws", ex2 === "Discord sent no access token", ex2);

    console.log("\nfetchDiscordUser (V(G) = 3)");
    const throwsWith = async (fn: () => Promise<unknown>) => {
      try {
        await fn();
        return "";
      } catch (err) {
        return (err as Error).message;
      }
    };
    check("CP-FU-1", 'D1(T) -> R1: id "abc" -> throws', (await throwsWith(() => fetchDiscordUser(at("/badid"), "t"))) === "Discord sent no user id");
    const fu2 = await fetchDiscordUser(at("/nouser"), "t");
    check("CP-FU-2", "D1(F) D2(F) -> R2: no username -> empty username", fu2.id === "123456789012345678" && fu2.username === "",
      JSON.stringify(fu2));
    const fu3 = await fetchDiscordUser(config, `tok-${aDiscord}`);
    check("CP-FU-3", "D1(F) D2(T) -> R2: id and username", fu3.id === aDiscord && fu3.username === `tst_${aDiscord.slice(-4)}`,
      JSON.stringify(fu3));

    console.log("\nsendDirectMessage (V(G) = 3)");
    const sd1Before = fake.requests.length;
    check("CP-SD-1", 'D1(T) -> R1: Discord id "12/../3" -> throws before any request',
      (await throwsWith(() => sendDirectMessage(config, "12/../3", "x"))) === "Not a Discord user id" &&
        fake.requests.length === sd1Before);
    check("CP-SD-2", 'D2(T) -> R2: channel id "../1" -> throws',
      (await throwsWith(() => sendDirectMessage(at("/badchan"), aDiscord, "x"))) === "Discord sent no channel id");
    await sendDirectMessage(config, aDiscord, "Hi @everyone");
    const sd3 = fake.messages.at(-1);
    check("CP-SD-3", "D1-D2(F) -> R3: delivered, with mentions switched off",
      sd3?.to === aDiscord && sd3.body.content === "Hi @everyone" && JSON.stringify(sd3.body.allowed_mentions) === '{"parse":[]}',
      JSON.stringify(sd3));

    // ---------------------------------------------------------------- deliverMessage
    console.log("\ndeliverMessage (V(G) = 5)");
    const send = (m: Parameters<typeof messageText>[0]) => sendDirectMessage(config, m.discordUserId, messageText(m));
    const sentId = await queueOne(A.id);
    await db.execute("UPDATE notification_queue SET status = 'sent' WHERE id = :id", { id: sentId });
    await db.commit();
    const dm1a = await deliverMessage(sentId, send);
    const lockedId = await queueOne(A.id);
    const other = await oracledb.getConnection({
      user: process.env.DB_USER, password: process.env.DB_PASSWORD, connectString: process.env.DB_CONNECT_STRING });
    await other.execute("SELECT id FROM notification_queue WHERE id = :id FOR UPDATE", { id: lockedId });
    const dm1b = await deliverMessage(lockedId, send);
    await other.rollback();
    await other.close();
    check("CP-DM-1", "D1(T) -> R1: already sent, or locked by a second timer -> skipped, untouched",
      dm1a === "skipped" && dm1b === "skipped" && (await row(lockedId)).status === "pending" && !(await row(lockedId)).attempted,
      `${dm1a} ${dm1b}`);
    const bId = await queueOne(B.id);
    await link(B.id, discordId());
    const dm2 = await deliverMessage(bId, send);
    check("CP-DM-2", "D2(T) -> R1: the user opted out -> skipped, untouched",
      dm2 === "skipped" && (await row(bId)).status === "pending" && !(await row(bId)).attempted, dm2);
    const okId = await queueOne(A.id);
    const dm3 = await deliverMessage(okId, send);
    const r3 = await row(okId);
    check("CP-DM-3", "X(F) -> R2: sent -> status sent, sent_at set, the welcome text delivered",
      dm3 === "sent" && r3.status === "sent" && r3.sent && fake.messages.at(-1)?.body.content === messageText({
        id: okId, type: "signup", orderId: null, orderTotal: null, createdAt: "", firstName: "Notify", discordUserId: aDiscord }),
      `${dm3} ${JSON.stringify(r3)} ${fake.messages.at(-1)?.body.content}`);
    await link(A.id, discordId("403"));
    const failId = await queueOne(A.id);
    const dm4 = await deliverMessage(failId, send);
    const r4 = await row(failId);
    check("CP-DM-4", "X(T) D3(T) -> R3: Discord refuses, retries left -> pending, retry_count 0 -> 1, error kept",
      dm4 === "retry" && r4.status === "pending" && r4.retries === 1 && r4.lastError === "Discord answered 403 (code 50007)",
      `${dm4} ${JSON.stringify(r4)}`);
    const lastId = await queueOne(A.id, "signup", 3);
    const dm5 = await deliverMessage(lastId, send);
    const r5 = await row(lastId);
    check("CP-DM-5", "X(T) D3(F) -> R4: refused after the 3rd retry -> failed, retry_count stays 3",
      dm5 === "failed" && r5.status === "failed" && r5.retries === 3, `${dm5} ${JSON.stringify(r5)}`);

    // ---------------------------------------------------------------- runNotifications
    console.log("\nrunNotifications (V(G) = 6)");
    await link(A.id, aDiscord);
    const idle = await queueOne(A.id);
    const rn1 = await without("DISCORD_GUILD_ID", () => runNotifications());
    check("CP-RN-1", "D1(T) -> R1: a Discord setting missing -> nothing done, the message untouched",
      rn1.configured === false && (await row(idle)).status === "pending" && !(await row(idle)).attempted, JSON.stringify(rn1));
    await db.execute("DELETE FROM notification_queue WHERE user_id LIKE 'TST%'");
    await db.commit();
    const rn2 = await runNotifications();
    check("CP-RN-2", "L1(F) -> R2: nothing due -> all counts 0",
      rn2.configured && rn2.sent + rn2.retried + rn2.failed === 0, JSON.stringify(rn2));
    await queueOne(A.id);
    const rn3 = await runNotifications();
    check("CP-RN-3", "L1(T) D2(T): one due message -> 1 sent", rn3.sent === 1 && rn3.retried === 0 && rn3.failed === 0, JSON.stringify(rn3));
    await link(A.id, discordId("500"));
    await queueOne(A.id);
    const rn4 = await runNotifications();
    check("CP-RN-4", "D2(F) D3(T): one failing message -> 1 to retry", rn4.retried === 1 && rn4.sent === 0, JSON.stringify(rn4));
    await queueOne(A.id, "signup", 3);
    const rn5 = await runNotifications();
    check("CP-RN-5", "D3(F) D4(T): failing after 3 retries -> 1 failed", rn5.failed === 1 && rn5.retried === 0, JSON.stringify(rn5));
    await link(A.id, aDiscord);
    const skipId = await queueOne(A.id);
    const holder = await oracledb.getConnection({
      user: process.env.DB_USER, password: process.env.DB_PASSWORD, connectString: process.env.DB_CONNECT_STRING });
    await holder.execute("SELECT id FROM notification_queue WHERE id = :id FOR UPDATE", { id: skipId });
    const rn6 = await runNotifications();
    await holder.rollback();
    await holder.close();
    check("CP-RN-6", "D4(F): a listed message is skipped (another timer holds it) -> counted nowhere, untouched",
      rn6.sent + rn6.retried + rn6.failed === 0 && (await row(skipId)).status === "pending", JSON.stringify(rn6));

    // ---------------------------------------------------------------- messageText
    console.log("\nmessageText (V(G) = 8)");
    const m = { id: 1, orderId: 42, orderTotal: 31, createdAt: "2026-11-21 15:30", firstName: "Ana", discordUserId: "1" };
    check("CP-MT-1", "signup", messageText({ ...m, type: "signup" }) ===
      "Welcome to Foodie, Ana! Your account is ready, and your order updates will arrive here.");
    check("CP-MT-2", "login", messageText({ ...m, type: "login" }) === "New login to your Foodie account on 2026-11-21 15:30.");
    check("CP-MT-3", "order_placed, total known", messageText({ ...m, type: "order_placed" }) ===
      "Order #42 placed: 31 credits. We'll message you as it moves along.");
    check("CP-MT-4", "order_placed, no total", messageText({ ...m, type: "order_placed", orderTotal: null }) ===
      "Order #42 placed: We'll message you as it moves along.");
    check("CP-MT-5", "driver_assigned", messageText({ ...m, type: "driver_assigned" }) === "Order #42: a driver has been assigned.");
    check("CP-MT-6", "on_the_way", messageText({ ...m, type: "on_the_way" }) === "Order #42 is on the way!");
    check("CP-MT-7", "delivered", messageText({ ...m, type: "delivered" }) === "Order #42 has been delivered. Enjoy your meal!");
    let mt8 = "";
    try {
      messageText({ ...m, type: "weird" });
    } catch (err) {
      mt8 = (err as Error).message;
    }
    check("CP-MT-8", "default: an unknown type -> throws (counts as a failed attempt)", mt8 === 'Unknown message type "weird"', mt8);

    // ---------------------------------------------------------------- MC/DC
    console.log("\nMC/DC for discordConfig: clientId && clientSecret && botToken && guildId && redirectUri");
    check("MC-NT-CF-1", "all five set -> settings", discordConfig() !== null);
    for (const [i, name] of ["DISCORD_CLIENT_ID", "DISCORD_CLIENT_SECRET", "DISCORD_BOT_TOKEN", "DISCORD_GUILD_ID", "DISCORD_REDIRECT_URI"].entries()) {
      check(`MC-NT-CF-${i + 2}`, `${name} alone missing -> null`, (await without(name, async () => discordConfig())) === null);
    }

    console.log("\nMC/DC for sameState: !expected || !received || lengths differ, then the bytes compared");
    const fresh = await route(connectRoute, "/api/discord/connect?returnTo=/account", { foodie_session: A.token });
    const s2 = fresh.cookieValue("foodie_discord_state") ?? "";
    const tryState = async (cookieState: string | null, paramState: string | null) => {
      const cookies: Record<string, string> = { foodie_session: A.token, foodie_discord_return: "/account" };
      if (cookieState !== null) cookies.foodie_discord_state = cookieState;
      const query = paramState === null ? "error=access_denied" : `state=${paramState}&error=access_denied`;
      return discordParam((await route(callbackRoute, `/api/discord/callback?${query}`, cookies)).location);
    };
    check("MC-NT-ST-1", "no state cookie -> error", (await tryState(null, s2)) === "error");
    check("MC-NT-ST-2", "no state in the link -> error", (await tryState(s2, null)) === "error");
    check("MC-NT-ST-3", "different length -> error", (await tryState(s2, s2 + "0")) === "error");
    check("MC-NT-ST-4", "same length, one character different -> error",
      (await tryState(s2, s2.slice(0, -1) + (s2.endsWith("0") ? "1" : "0"))) === "error");
    check("MC-NT-ST-5", "identical -> accepted (goes on to read Cancel)", (await tryState(s2, s2)) === "cancelled");

    console.log("\nMC/DC for fetchDiscordUser D1: typeof id !== 'string' || !/^\\d{1,20}$/.test(id)");
    check("MC-NT-FU-1", "F F: a digit string -> accepted", (await fetchDiscordUser(config, `tok-${aDiscord}`)).id === aDiscord);
    check("MC-NT-FU-2", "T -: a number -> rejected", (await throwsWith(() => fetchDiscordUser(at("/numid"), "t"))) === "Discord sent no user id");
    check("MC-NT-FU-3", 'F T: "abc" -> rejected', (await throwsWith(() => fetchDiscordUser(at("/badid"), "t"))) === "Discord sent no user id");

    console.log("\nMC/DC for sendDirectMessage D2: typeof channel.id !== 'string' || !/^\\d{1,20}$/.test(channel.id)");
    check("MC-NT-SD-1", "F F: a digit string -> delivered", (await throwsWith(() => sendDirectMessage(config, aDiscord, "x"))) === "");
    check("MC-NT-SD-2", "T -: no id -> rejected", (await throwsWith(() => sendDirectMessage(at("/nochan"), aDiscord, "x"))) === "Discord sent no channel id");
    check("MC-NT-SD-3", 'F T: "../1" -> rejected', (await throwsWith(() => sendDirectMessage(at("/badchan"), aDiscord, "x"))) === "Discord sent no channel id");

    console.log("\nMC/DC for deliverMessage D2: notify_opt_in !== 1 || discord_user_id === null");
    const mc1 = await queueOne(A.id);
    check("MC-NT-DM-1", "F F: opted in and linked -> sent", (await deliverMessage(mc1, send)) === "sent");
    await optIn(A.id, false);
    const mc2 = await queueOne(A.id);
    check("MC-NT-DM-2", "T -: opted out (linked) -> skipped", (await deliverMessage(mc2, send)) === "skipped");
    await optIn(A.id, true);
    await link(A.id, null);
    const mc3 = await queueOne(A.id);
    check("MC-NT-DM-3", "F T: opted in, not linked -> skipped", (await deliverMessage(mc3, send)) === "skipped");
  } finally {
    await cleanup();
    await db.close();
    await fake.close();
    await new Promise<void>((r) => odd.close(() => r()));
  }

  console.log(`\n${passed} passed, ${failed} failed, ${noted} noted, ${passed + failed + noted} total`);
}

main().catch((err) => {
  console.error("Test run failed:", err);
  process.exit(1);
});
