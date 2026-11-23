// FR26-FR31, NFR6, NFR7: black-box tests for order tracking, using the five techniques. About half of roughly
// 42 candidate cases. Orders are aged by moving their placing time back, at the website's SIMULATION_SPEED,
// so nothing waits on the clock; a fake OSRM server inside this script stands in for the real one.
// Needs the dev server running and the seed loaded. STOP THE ORDER TIMER FIRST, and let any of your own
// orders finish: this suite runs the timer's tick, which moves every unfinished order.
// Run: npx tsx scripts/tracking_blackbox.ts

import "./env";
import http from "http";
import type { AddressInfo } from "net";
import oracledb from "oracledb";
import { getCheckoutQuote, placeOrder } from "../lib/checkoutRepository";
import { runTick, simulationSpeed } from "../lib/orderTimer";
import type { Point } from "../lib/geo";

const BASE = "http://localhost:3000";
const NORI = { lat: 4.809243, lng: -75.760298 }; // Nori Sushi Bar
const HORNO = { lat: 4.808922, lng: -75.742761 }; // Horno Matecaña
const PIN_3KM = { lat: 4.836223, lng: -75.760298 }; // 3 km due north of Nori: On the way from 15 to 24 min

let passed = 0;
let failed = 0;

const ipPrefix = `10.${1 + Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;
let ipCounter = 0;
const nextIp = () => `${ipPrefix}.${++ipCounter}`;
const rand = () => Math.random().toString(36).slice(2, 10).toUpperCase();
const near = (a: Point | null | undefined, b: Point) => !!a && Math.abs(a.lat - b.lat) < 1e-6 && Math.abs(a.lng - b.lng) < 1e-6;

function check(id: string, description: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  const tag = ok ? "\x1b[32mPASS\x1b[0m" : "\x1b[31mFAIL\x1b[0m";
  console.log(`${tag}  ${id.padEnd(17)} ${description}${ok ? "" : `  [${detail}]`}`);
}

// The fake OSRM server: echoes the waypoints with a midpoint between each pair, a stand-in road route
let osrmHits = 0;
const osrm = http.createServer((req, res) => {
  osrmHits++;
  const coords = decodeURIComponent((req.url ?? "").split("/driving/")[1]?.split("?")[0] ?? "")
    .split(";").map((c) => c.split(",").map(Number));
  const line: number[][] = [];
  coords.forEach((c, i) => {
    if (i > 0) line.push([(coords[i - 1][0] + c[0]) / 2, (coords[i - 1][1] + c[1]) / 2]);
    line.push(c);
  });
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ code: "Ok", routes: [{ geometry: { coordinates: line } }] }));
});

async function call(method: string, path: string, opts: { body?: unknown; token?: string } = {}) {
  const headers: Record<string, string> = { "x-forwarded-for": nextIp() };
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  if (opts.token) headers["Cookie"] = `foodie_session=${opts.token}`;
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  const cookie = res.headers.getSetCookie().find((c) => c.startsWith("foodie_session=")) ?? "";
  return { status: res.status, data, cookie };
}

interface Tracked {
  id: number;
  status: string;
  driver: Point | null;
  deliveryPoint: Point;
  etaMinutes: number | null;
  hasRoute: boolean;
  route: { source: string } | null;
  restaurants: { name: string }[];
  items: { name: string }[];
}

async function main() {
  await new Promise<void>((resolve) => osrm.listen(0, "127.0.0.1", resolve));
  const OSRM_FAKE = `http://127.0.0.1:${(osrm.address() as AddressInfo).port}`;
  process.env.OSRM_URL = OSRM_FAKE;
  // The same speed as the website, so the ages set here match the ETAs it reports
  const speed = simulationSpeed();

  const db = await oracledb.getConnection({
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    connectString: process.env.DB_CONNECT_STRING,
  });
  const count = async (sql: string, binds: oracledb.BindParameters = {}) =>
    Number(((await db.execute(sql, binds)).rows as unknown[][])[0][0]);

  // Deletes everything test accounts (IDs starting with TST) own, in foreign-key order
  const cleanup = async () => {
    const tst = "SELECT id FROM orders WHERE user_id LIKE 'TST%'";
    await db.execute("DELETE FROM notification_queue WHERE user_id LIKE 'TST%'");
    await db.execute("DELETE FROM credit_transaction WHERE user_id LIKE 'TST%'");
    await db.execute(`DELETE FROM order_item_customization WHERE order_item_id IN (SELECT id FROM order_item WHERE order_id IN (${tst}))`);
    await db.execute(`DELETE FROM order_item_extra WHERE order_item_id IN (SELECT id FROM order_item WHERE order_id IN (${tst}))`);
    await db.execute(`DELETE FROM order_item WHERE order_id IN (${tst})`);
    await db.execute("DELETE FROM orders WHERE user_id LIKE 'TST%'");
    await db.execute("DELETE FROM cart_item_customization WHERE cart_item_id IN (SELECT id FROM cart_item WHERE user_id LIKE 'TST%')");
    await db.execute("DELETE FROM cart_item_extra WHERE cart_item_id IN (SELECT id FROM cart_item WHERE user_id LIKE 'TST%')");
    await db.execute("DELETE FROM cart_item WHERE user_id LIKE 'TST%'");
    await db.execute("DELETE FROM sessions WHERE user_id LIKE 'TST%'");
    await db.execute("DELETE FROM users WHERE id LIKE 'TST%'");
    await db.commit();
  };
  await cleanup();

  try {
    const open = await count("SELECT COUNT(*) FROM orders WHERE status <> 'Delivered' AND user_id NOT LIKE 'TST%'");
    if (open > 0) {
      throw new Error(`Setup stopped: ${open} of your own orders are still in progress, and this suite would move them. ` +
        "Let them finish (run the timer) or mark them Delivered, then run it again.");
    }

    async function firstItemOf(name: string) {
      const list = await call("GET", `/api/restaurants?search=${encodeURIComponent(name)}`);
      const found = (list.data.restaurants as { id: number; name: string }[]).find((r) => r.name === name);
      if (!found) throw new Error(`Setup failed: "${name}" not found. Is the seed loaded?`);
      const menu = await call("GET", `/api/restaurants/${found.id}`);
      return (menu.data.restaurant as { items: { id: number }[] }).items[0].id;
    }
    const noriItem = await firstItemOf("Nori Sushi Bar");
    const hornoItem = await firstItemOf("Horno Matecaña");

    async function register(notifyOptIn = false) {
      const account = {
        id: "TST" + rand(),
        name: "Tracking Blackbox",
        email: `tst${rand().toLowerCase()}@blackbox.test`,
        password: "Passw0rd!x",
        phone: "+573001234567",
        addressLat: 4.8133, addressLng: -75.6961,
        notifyOptIn,
      };
      const res = await call("POST", "/api/signup", { body: account });
      const token = res.cookie.split(";")[0].split("=")[1];
      if (res.status !== 201 || !token) throw new Error(`Setup failed: signup returned ${res.status}`);
      return { id: account.id, token };
    }
    // Places an order, then runs one tick so its route exists before anything is aged
    async function newOrder(opts: { optIn?: boolean; items?: number[]; pin?: Point } = {}) {
      const user = await register(opts.optIn ?? false);
      for (const menuItemId of opts.items ?? [noriItem]) {
        await call("POST", "/api/cart", { body: { menuItemId, quantity: 1 }, token: user.token });
      }
      await db.execute("UPDATE users SET credit_balance = 500 WHERE id = :id", { id: user.id });
      await db.commit();
      const pin = opts.pin ?? PIN_3KM;
      const placed = await placeOrder(user.id, pin, (await getCheckoutQuote(user.id, pin)).total);
      if (placed.outcome !== "placed") throw new Error(`Setup failed: order not placed (${placed.outcome})`);
      await tick();
      return { ...user, orderId: placed.orderId };
    }
    // Makes an order this many simulated minutes old
    const age = async (orderId: number, simMinutes: number) => {
      await db.execute("UPDATE orders SET created_at = SYSDATE - :m / 1440 WHERE id = :id", { m: simMinutes / speed, id: orderId });
      await db.commit();
    };
    const quietly = async <T,>(fn: () => Promise<T>) => {
      const warn = console.warn;
      console.warn = () => {};
      try {
        return await fn();
      } finally {
        console.warn = warn;
      }
    };
    const tick = () => quietly(() => runTick(speed));
    // Ticks until a tick brings this order no change; returns each tick's changes for it
    async function tickUntilStable(orderId: number, max = 6) {
      const steps: string[] = [];
      for (let i = 0; i < max; i++) {
        const mine = (await tick()).changes.filter((c) => c.orderId === orderId);
        if (mine.length === 0) break;
        steps.push(...mine.map((c) => `${c.from} -> ${c.to}`));
      }
      return steps;
    }
    const track = async (token: string, query = "") =>
      (await call("GET", `/api/orders/tracking${query}`, { token })).data.order as Tracked | null;
    const notes = (orderId: number, type?: string) => count(
      `SELECT COUNT(*) FROM notification_queue WHERE order_id = :id${type ? " AND message_type = :t" : ""}`,
      type ? { id: orderId, t: type } : { id: orderId });
    const activeOf = async (token: string) => (await call("GET", "/api/orders/active", { token })).data.order;
    const inProgress = async (token: string) =>
      (await call("GET", `/api/checkout?lat=${NORI.lat}&lng=${NORI.lng}`, { token })).data.hasActiveOrder;

    // ---- 1. Equivalence partitioning ----
    console.log("\n1. Equivalence partitioning (FR30, FR31)");
    const anonymous = [await call("GET", "/api/orders/active"), await call("GET", "/api/orders/tracking")];
    check("EP-TR-3", "not logged in -> 401 from the banner and the Tracking page", anonymous.every((r) => r.status === 401));
    const a = await register();
    check("EP-TR-1", "no order -> no banner, and the Tracking page has nothing to show",
      (await activeOf(a.token)) === null && (await track(a.token)) === null);
    const b = await newOrder();
    const bView = await track(b.token);
    check("EP-TR-2", "an order in progress -> banner shows Placed; the page has its item, restaurant, pin and an ETA of about 24 min",
      ((await activeOf(b.token)) as { status: string })?.status === "Placed" && bView?.items.length === 1 &&
        bView.restaurants.map((r) => r.name).join() === "Nori Sushi Bar" && near(bView.deliveryPoint, PIN_3KM) &&
        bView.etaMinutes !== null && bView.etaMinutes >= 22 && bView.etaMinutes <= 24, JSON.stringify(bView).slice(0, 200));
    const stranger = await call("GET", `/api/orders/tracking?orderId=${b.orderId}`, { token: a.token });
    check("EP-TR-4", "someone else's order -> 404, never shown", stranger.status === 404, `${stranger.status}`);
    const text = await call("GET", "/api/orders/tracking?orderId=abc", { token: b.token });
    check("EP-TR-5", "an order id that is not a number -> 400", text.status === 400, `${text.status}`);

    // ---- 2. Boundary value analysis: the timeline (exact minutes are white-box: aging here takes seconds) ----
    console.log("\n2. Boundary value analysis (FR26, FR29)");
    const bv = async (minutes: number) => {
      const o = await newOrder();
      await age(o.orderId, minutes);
      await tickUntilStable(o.orderId);
      return track(o.token);
    };
    const at3 = await bv(3);
    check("BV-TR-1", "3 min after placing -> still Placed, no driver", at3?.status === "Placed" && at3.driver === null, JSON.stringify(at3?.status));
    const at7 = await bv(7);
    check("BV-TR-2", "7 min -> Driver Assigned, the driver waiting at the restaurant",
      at7?.status === "Driver Assigned" && near(at7.driver, NORI), JSON.stringify(at7?.driver));
    const at13 = await bv(13);
    check("BV-TR-3", "13 min -> still Driver Assigned", at13?.status === "Driver Assigned", `${at13?.status}`);
    const at17 = await bv(17);
    check("BV-TR-4", "17 min -> On the way, the driver between the restaurant and the pin",
      at17?.status === "On the way" && !!at17.driver && at17.driver.lat > NORI.lat && at17.driver.lat < PIN_3KM.lat,
      JSON.stringify(at17?.driver));

    // ---- 3. Decision table: when is a notification queued? ----
    // Conditions: the status changed / the user opted in
    //   DT-TR-1: changed, opted in       -> one notification per change
    //   DT-TR-2: changed, not opted in   -> none
    //   DT-TR-3: not changed (the driver only moves), opted in -> none
    console.log("\n3. Decision table (FR27, FR34, NFR9) and the ETA (FR30)");
    const e = await newOrder({ optIn: true });
    await age(e.orderId, 17);
    await tickUntilStable(e.orderId);
    const eta1 = (await track(e.token))?.etaMinutes ?? -1;
    const eNotes = await notes(e.orderId);
    await age(e.orderId, 18);
    await tick();
    check("DT-TR-3", "the driver moves but the status stays -> no new notification",
      (await track(e.token))?.status === "On the way" && (await notes(e.orderId)) === eNotes);
    await age(e.orderId, 19);
    await tick();
    const eta2 = (await track(e.token))?.etaMinutes ?? -1;
    check("EP-TR-7", "the ETA is recalculated from the remaining distance: about 7 min at 17 min, about 5 at 19",
      eta1 >= 6 && eta1 <= 8 && eta2 >= 4 && eta2 <= 6 && eta2 < eta1, `${eta1} -> ${eta2}`);

    const f = await newOrder({ optIn: true });
    const wasInProgress = await inProgress(f.token);
    await age(f.orderId, 60);
    const perTick: string[][] = [];
    for (let i = 0; i < 3; i++) {
      perTick.push((await tick()).changes.filter((c) => c.orderId === f.orderId).map((c) => `${c.from} -> ${c.to}`));
    }
    check("ST-TR-1", "an overdue order -> one status per tick, in order: Placed, Driver Assigned, On the way, Delivered",
      JSON.stringify(perTick) === JSON.stringify([["Placed -> Driver Assigned"], ["Driver Assigned -> On the way"], ["On the way -> Delivered"]]),
      JSON.stringify(perTick));
    const types = ["order_placed", "driver_assigned", "on_the_way", "delivered"];
    const each = await Promise.all(types.map((t) => notes(f.orderId, t)));
    check("DT-TR-1", "opted in -> exactly one notification for placing and for each change", each.every((n) => n === 1), each.join(","));
    const fDone = await track(f.token, `?orderId=${f.orderId}`);
    check("EP-TR-6", "a delivered order -> Delivered, ETA 0, the driver at the pin; the banner is gone",
      fDone?.status === "Delivered" && fDone.etaMinutes === 0 && near(fDone.driver, PIN_3KM) && (await activeOf(f.token)) === null,
      JSON.stringify(fDone).slice(0, 160));
    const g = await newOrder({ optIn: false });
    await age(g.orderId, 60);
    await tickUntilStable(g.orderId);
    check("DT-TR-2", "not opted in -> delivered with no notification at all",
      (await track(g.token, `?orderId=${g.orderId}`))?.status === "Delivered" && (await notes(g.orderId)) === 0);

    // ---- 4. State transition ----
    console.log("\n4. State transition (FR26, FR31)");
    await tick();
    await tick();
    check("ST-TR-2", "Delivered is final: more ticks change nothing",
      (await track(f.token, `?orderId=${f.orderId}`))?.status === "Delivered" && (await notes(f.orderId)) === 4);
    check("ST-TR-3", "in progress -> Delivered: the user can check out again", wasInProgress === true && (await inProgress(f.token)) === false,
      `${wasInProgress}`);

    // ---- 5. Error guessing ----
    console.log("\n5. Error guessing (FR26, FR28, NFR6, NFR7)");
    const h = await newOrder({ optIn: true });
    await age(h.orderId, 60);
    await Promise.all([tick(), tick()]);
    await tickUntilStable(h.orderId);
    const hEach = await Promise.all(types.map((t) => notes(h.orderId, t)));
    check("EG-TR-1", "two timers running at once -> delivered, and every notification queued exactly once",
      (await track(h.token, `?orderId=${h.orderId}`))?.status === "Delivered" && hEach.every((n) => n === 1), hEach.join(","));

    process.env.OSRM_URL = "http://127.0.0.1:9"; // nothing listens there
    const i = await newOrder();
    process.env.OSRM_URL = OSRM_FAKE;
    const iRoute = (await track(i.token, "?route=1"))?.route?.source;
    await age(i.orderId, 60);
    await tickUntilStable(i.orderId);
    check("EG-TR-2", "OSRM unreachable -> a straight-line route, and the order is still delivered",
      iRoute === "straight" && (await track(i.token, `?orderId=${i.orderId}`))?.status === "Delivered", `${iRoute}`);

    const j = await newOrder();
    await db.execute("UPDATE orders SET route = 'not json' WHERE id = :id", { id: j.orderId });
    await db.commit();
    await age(j.orderId, 7);
    const hits = osrmHits;
    await tickUntilStable(j.orderId);
    const jView = await track(j.token, "?route=1");
    check("EG-TR-3", "a stored route that cannot be read -> the order still moves on, and OSRM is not asked again",
      jView?.status === "Driver Assigned" && near(jView.driver, NORI) && osrmHits === hits && jView.hasRoute === false,
      JSON.stringify(jView).slice(0, 160));

    const k = await newOrder({ items: [noriItem, hornoItem], pin: NORI });
    await age(k.orderId, 7);
    await tickUntilStable(k.orderId);
    const kView = await track(k.token);
    check("EG-TR-4", "two restaurants -> both listed; the driver waits at the farthest (Horno Matecaña) first",
      kView?.restaurants.map((r) => r.name).sort().join() === "Horno Matecaña,Nori Sushi Bar" && near(kView.driver, HORNO),
      JSON.stringify(kView?.driver));
  } finally {
    await cleanup();
    await db.close();
    osrm.close();
  }

  console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total`);
}

main().catch((err) => {
  console.error("Test run failed:", err);
  osrm.close();
  process.exit(1);
});
