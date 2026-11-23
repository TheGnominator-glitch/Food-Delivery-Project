// FR26-FR31, NFR2, NFR7: white-box tests for order tracking, one test per basis path of each of its 18 graphs,
// plus MC/DC for its compound decisions. Graphs: diagrams/cfg/tracking_routes_cfg.png, tracking_timer_cfg.png,
// tracking_simulation_cfg.png and tracking_data_cfg.png
// A fake OSRM server runs inside this script, so the tests never call the real routing service.
// Paths that need the database to fail are checked by scripts/outage_check.ts.
// Needs the dev server running and the seed loaded. STOP THE ORDER TIMER FIRST, and let any of your own
// orders finish: this suite runs the timer's tick, which moves every unfinished order.
// Run: npx tsx scripts/tracking_whitebox.ts

import "./env";
import http from "http";
import type { AddressInfo } from "net";
import { spawn } from "child_process";
import oracledb from "oracledb";
import { getCheckoutQuote, placeOrder } from "../lib/checkoutRepository";
import { fetchRoute } from "../lib/osrm";
import { runTick, simulationSpeed } from "../lib/orderTimer";
import {
  driverPosition, etaMinutes, nextStatus, parseRoute, pointAlong, routeFromPoints, targetStatus,
} from "../lib/simulation";
import { getActiveOrderSummary, getTrackingOrder, listUnfinishedOrders, saveProgress } from "../lib/trackingRepository";
import type { Point } from "../lib/geo";

const BASE = "http://localhost:3000";
const NORI = { lat: 4.809243, lng: -75.760298 }; // Nori Sushi Bar
const HORNO = { lat: 4.808922, lng: -75.742761 }; // Horno Matecaña
const PIN_3KM = { lat: 4.836223, lng: -75.760298 }; // 3 km due north of Nori Sushi Bar

let passed = 0;
let failed = 0;
let noted = 0;

const ipPrefix = `10.${1 + Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;
let ipCounter = 0;
const nextIp = () => `${ipPrefix}.${++ipCounter}`;
const rand = () => Math.random().toString(36).slice(2, 10).toUpperCase();
const near = (a: Point | null | undefined, b: Point) => !!a && Math.abs(a.lat - b.lat) < 1e-6 && Math.abs(a.lng - b.lng) < 1e-6;

function check(id: string, path: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  const tag = ok ? "\x1b[32mPASS\x1b[0m" : "\x1b[31mFAIL\x1b[0m";
  console.log(`${tag}  ${id.padEnd(17)} ${path}${ok ? "" : `  [${detail}]`}`);
}

// A path that cannot be run from here, with the reason and where it is verified instead
function note(id: string, path: string, reason: string) {
  noted++;
  console.log(`\x1b[33mNOTE\x1b[0m  ${id.padEnd(17)} ${path}  [${reason}]`);
}

// Runs code with the "OSRM unavailable" warnings silenced, so the test output stays readable
async function quiet<T>(fn: () => Promise<T>): Promise<T> {
  const warn = console.warn;
  console.warn = () => {};
  try {
    return await fn();
  } finally {
    console.warn = warn;
  }
}

// ---------------- the fake OSRM server ----------------
// It answers like OSRM, echoing the waypoints with a midpoint between each pair (a stand-in road route),
// or misbehaves on purpose, depending on osrmMode
let osrmMode: "echo" | "500" | "noroute" | "noroutes" | "onepoint" | "badcoord" = "echo";
let osrmHits = 0;
const osrm = http.createServer((req, res) => {
  osrmHits++;
  if (osrmMode === "500") {
    res.writeHead(500);
    res.end();
    return;
  }
  const coords = decodeURIComponent((req.url ?? "").split("/driving/")[1]?.split("?")[0] ?? "")
    .split(";").map((c) => c.split(",").map(Number));
  const line: number[][] = [];
  coords.forEach((c, i) => {
    if (i > 0) line.push([(coords[i - 1][0] + c[0]) / 2, (coords[i - 1][1] + c[1]) / 2]);
    line.push(c);
  });
  let body: unknown = { code: "Ok", routes: [{ geometry: { coordinates: line } }] };
  if (osrmMode === "noroute") body = { code: "NoRoute" };
  if (osrmMode === "noroutes") body = { code: "Ok" };
  if (osrmMode === "onepoint") body = { code: "Ok", routes: [{ geometry: { coordinates: [line[0]] } }] };
  if (osrmMode === "badcoord") body = { code: "Ok", routes: [{ geometry: { coordinates: [[-75.76, 999], ...line] } }] };
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
});

interface Reply {
  status: number;
  message: string;
  data: Record<string, unknown>;
  cookie: string;
}

async function call(method: string, path: string, opts: { body?: unknown; token?: string } = {}): Promise<Reply> {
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
  return { status: res.status, message: String(data.error ?? data.message ?? ""), data, cookie };
}

// Starts the real timer process and lets the test react to its output, both whenever it prints and every
// 250 ms (a working timer goes quiet once nothing changes); resolves when it exits
function runTimer(env: Record<string, string>, onOutput: (out: string, ctrlC: () => void) => void, limitMs = 60000) {
  return new Promise<{ code: number | null; out: string; exitedAt: number }>((resolve) => {
    const child = spawn(process.execPath, ["--import", "tsx", "worker/timer.ts"], { env: { ...process.env, ...env } });
    let out = "";
    const feed = (chunk: Buffer) => {
      out += chunk.toString();
      onOutput(out, () => child.kill("SIGINT"));
    };
    child.stdout.on("data", feed);
    child.stderr.on("data", feed);
    const watch = setInterval(() => onOutput(out, () => child.kill("SIGINT")), 250);
    const guard = setTimeout(() => child.kill("SIGKILL"), limitMs);
    child.on("exit", (code) => {
      clearInterval(watch);
      clearTimeout(guard);
      resolve({ code, out, exitedAt: Date.now() });
    });
  });
}

async function main() {
  await new Promise<void>((resolve) => osrm.listen(0, "127.0.0.1", resolve));
  const OSRM_FAKE = `http://127.0.0.1:${(osrm.address() as AddressInfo).port}`;
  process.env.OSRM_URL = OSRM_FAKE;

  // ================= Part 1: the simulation (no database) =================
  const r3 = routeFromPoints("straight", [NORI, PIN_3KM]); // a 3 km route: On the way from 15 to 24 min

  console.log("\ntargetStatus (V(G) = 4)");
  check("CP-TS-1", "D1(T): 4.99 min -> Placed", targetStatus(4.99, 3) === "Placed");
  check("CP-TS-2", "D2(T): 5 and 14.99 min -> Driver Assigned",
    targetStatus(5, 3) === "Driver Assigned" && targetStatus(14.99, 3) === "Driver Assigned");
  check("CP-TS-3", "D3(T): 15 and 23.99 min on a 3 km route -> On the way",
    targetStatus(15, 3) === "On the way" && targetStatus(23.99, 3) === "On the way");
  check("CP-TS-4", "D3(F): 24 min on a 3 km route -> Delivered", targetStatus(24, 3) === "Delivered");

  console.log("\nnextStatus (V(G) = 2)");
  check("CP-NS-1", "D1(T): Placed, target Delivered -> one step only (Driver Assigned)",
    nextStatus("Placed", "Delivered") === "Driver Assigned");
  check("CP-NS-2", "D1(F): On the way, target Placed -> stays (never backwards)", nextStatus("On the way", "Placed") === "On the way");

  console.log("\ndriverPosition (V(G) = 4)");
  check("CP-DP-1", "D1(T): Placed -> no driver", driverPosition("Placed", r3, 3) === null);
  check("CP-DP-2", "D2(T): Driver Assigned -> at the first pickup", near(driverPosition("Driver Assigned", r3, 10), NORI));
  const at18 = driverPosition("On the way", r3, 18); // 3 min of driving = 1 km
  check("CP-DP-3", "D3(T): On the way at 18 min -> 1 km along the route",
    !!at18 && Math.abs(at18.lat - (NORI.lat + 1 / 111.19493)) < 1e-5, JSON.stringify(at18));
  check("CP-DP-4", "D3(F): Delivered -> at the delivery point", near(driverPosition("Delivered", r3, 30), PIN_3KM));

  console.log("\netaMinutes (V(G) = 4)");
  check("CP-ET-1", "D1(T): Delivered -> 0", etaMinutes("Delivered", null, 0) === 0);
  check("CP-ET-2", "D2(T): no route yet -> null", etaMinutes("Placed", null, 0) === null);
  check("CP-ET-3", "D3(T): On the way at 18 min, 2 km left -> 6", etaMinutes("On the way", r3, 18) === 6,
    String(etaMinutes("On the way", r3, 18)));
  check("CP-ET-4", "D3(F): Driver Assigned at 10 min -> 5 min of prep + 9 of driving = 14",
    etaMinutes("Driver Assigned", r3, 10) === 14, String(etaMinutes("Driver Assigned", r3, 10)));

  console.log("\npointAlong (V(G) = 4)");
  const lShape = routeFromPoints("straight", [NORI, { lat: NORI.lat, lng: NORI.lng + 0.01 }, { lat: NORI.lat + 0.01, lng: NORI.lng + 0.01 }]);
  const firstLeg = lShape.distanceKm / 2;
  check("CP-PA-1", "L1(F): a one-point route -> that point", near(pointAlong(routeFromPoints("straight", [NORI]), 5), NORI));
  const halfFirst = pointAlong(lShape, firstLeg / 2);
  check("CP-PA-2", "D1(T) T1(F): halfway along the first segment -> interpolated",
    Math.abs(halfFirst.lng - (NORI.lng + 0.005)) < 1e-4 && Math.abs(halfFirst.lat - NORI.lat) < 1e-6, JSON.stringify(halfFirst));
  const inSecond = pointAlong(lShape, firstLeg * 1.5);
  check("CP-PA-3", "D1(F): past the first segment -> lands in the second; past the end -> the last point",
    Math.abs(inSecond.lng - (NORI.lng + 0.01)) < 1e-6 && inSecond.lat > NORI.lat &&
      near(pointAlong(lShape, 999), { lat: NORI.lat + 0.01, lng: NORI.lng + 0.01 }), JSON.stringify(inSecond));
  check("CP-PA-4", "T1(T): a zero-length first segment -> its start (no division by zero)",
    near(pointAlong(routeFromPoints("straight", [NORI, NORI, PIN_3KM]), 0), NORI));

  console.log("\nparseRoute (V(G) = 4), with MC/DC for D2");
  const valid = { source: "osrm", distanceKm: 1, points: [[NORI.lat, NORI.lng], [PIN_3KM.lat, PIN_3KM.lng]] };
  const as = (changes: Record<string, unknown>) => JSON.stringify({ ...valid, ...changes });
  check("CP-PR-1", "D1(T): no text -> null", parseRoute(null) === null);
  check("CP-PR-2", "X(T): not JSON -> null", parseRoute("not json") === null);
  check("CP-PR-3", "D2(T): JSON that is not a route -> null", parseRoute('{"a":1}') === null);
  check("CP-PR-4 / MC-PR-1", "D2(F): a valid route -> the route", JSON.stringify(parseRoute(JSON.stringify(valid))) === JSON.stringify(valid));
  check("MC-PR-2", "source unknown -> null", parseRoute(as({ source: "bike" })) === null);
  check("MC-PR-3", "distanceKm text -> null", parseRoute(as({ distanceKm: "1" })) === null);
  check("MC-PR-4", "distanceKm not finite (1e400) -> null", parseRoute(as({}).replace('"distanceKm":1', '"distanceKm":1e400')) === null);
  check("MC-PR-5", "distanceKm negative -> null", parseRoute(as({ distanceKm: -1 })) === null);
  check("MC-PR-6", "points not a list -> null", parseRoute(as({ points: "x" })) === null);
  check("MC-PR-7", "points empty -> null", parseRoute(as({ points: [] })) === null);
  check("MC-PR-8", "a point off the Earth (latitude 91) -> null", parseRoute(as({ points: [[91, 0]] })) === null);

  console.log("\nrouteFromPoints (V(G) = 2)");
  check("CP-RF-1", "L1(F): one point -> 0 km", routeFromPoints("straight", [NORI]).distanceKm === 0);
  check("CP-RF-2", "L1(T): Nori to the pin -> 3.000 km", r3.distanceKm === 3, String(r3.distanceKm));

  console.log("\nfetchRoute (V(G) = 7), with MC/DC for D4");
  const hits0 = osrmHits;
  check("CP-FR-1", "D1(T): one waypoint -> straight line, OSRM never called",
    (await fetchRoute([NORI])).source === "straight" && osrmHits === hits0);
  const road = await fetchRoute([NORI, PIN_3KM]);
  check("CP-FR-2 / MC-FR-1", "T1(T) X(F) D2(F) D3(F) D4(F): OSRM answers -> road route, exact ends added",
    road.source === "osrm" && near({ lat: road.points[0][0], lng: road.points[0][1] }, NORI) &&
      near({ lat: road.points.at(-1)![0], lng: road.points.at(-1)![1] }, PIN_3KM), JSON.stringify(road).slice(0, 120));
  const t0 = Date.now();
  await fetchRoute([NORI, PIN_3KM]);
  check("CP-FR-3", "D2(T): a second request at once -> waits (at least 1.4 s)", Date.now() - t0 >= 1400, `${Date.now() - t0} ms`);
  osrmMode = "500";
  check("CP-FR-4", "D3(T): HTTP 500 -> straight line", (await quiet(() => fetchRoute([NORI, PIN_3KM]))).source === "straight");
  osrmMode = "noroute";
  check("CP-FR-5 / MC-FR-2", "D4(T): code NoRoute -> straight line", (await quiet(() => fetchRoute([NORI, PIN_3KM]))).source === "straight");
  osrmMode = "noroutes";
  check("MC-FR-3", "code Ok but no routes -> straight line", (await quiet(() => fetchRoute([NORI, PIN_3KM]))).source === "straight");
  osrmMode = "onepoint";
  check("MC-FR-4", "a one-point line -> straight line", (await quiet(() => fetchRoute([NORI, PIN_3KM]))).source === "straight");
  osrmMode = "badcoord";
  check("MC-FR-5", "a latitude of 999 -> straight line", (await quiet(() => fetchRoute([NORI, PIN_3KM]))).source === "straight");
  osrmMode = "echo";
  process.env.OSRM_URL = "http://127.0.0.1:9"; // nothing listens there
  check("CP-FR-6", "X(T): server unreachable -> straight line", (await quiet(() => fetchRoute([NORI, PIN_3KM]))).source === "straight");
  // T1(F): with OSRM_URL unset, the request must go to the FOSSGIS server (fetch is replaced, so nothing leaves this machine)
  delete process.env.OSRM_URL;
  const realFetch = globalThis.fetch;
  let askedFor = "";
  globalThis.fetch = (async (url: string | URL | Request) => {
    askedFor = String(url);
    const coordinates = [[NORI.lng, NORI.lat], [PIN_3KM.lng, PIN_3KM.lat]];
    return new Response(JSON.stringify({ code: "Ok", routes: [{ geometry: { coordinates } }] }), { status: 200 });
  }) as typeof fetch;
  const viaDefault = await fetchRoute([NORI, PIN_3KM]);
  globalThis.fetch = realFetch;
  process.env.OSRM_URL = OSRM_FAKE;
  check("CP-FR-7", "T1(F): OSRM_URL unset -> the FOSSGIS server",
    askedFor.startsWith("https://routing.openstreetmap.de/routed-car/route/v1/driving/") && viaDefault.source === "osrm", askedFor);

  console.log("\nsimulationSpeed (V(G) = 3), with MC/DC for D1 and D2");
  const savedSpeed = process.env.SIMULATION_SPEED;
  const speedOf = (value: string | undefined) => {
    if (value === undefined) delete process.env.SIMULATION_SPEED;
    else process.env.SIMULATION_SPEED = value;
    try {
      return simulationSpeed();
    } catch {
      return "throws";
    }
  };
  check("CP-SS-1 / MC-SS-1", "D1(T): unset -> 1 (real time)", speedOf(undefined) === 1);
  check("MC-SS-2", "D1(T): blank -> 1", speedOf("   ") === 1);
  check("CP-SS-2 / MC-SS-4", 'D2(T): "abc" -> throws', speedOf("abc") === "throws");
  check("MC-SS-5", 'D2(T): "0" -> throws', speedOf("0") === "throws");
  check("MC-SS-6", 'D2(T): "101" -> throws', speedOf("101") === "throws");
  check("CP-SS-3 / MC-SS-3", 'D1(F) D2(F): "10" -> 10', speedOf("10") === 10);
  check("MC-SS-7", 'D2(F): "100" -> 100 (the maximum)', speedOf("100") === 100);
  speedOf(savedSpeed);

  // ================= Part 2: the database, the timer and the API =================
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
    // The timer's tick moves every unfinished order, so the suite refuses to run while real orders are open
    const open = await count("SELECT COUNT(*) FROM orders WHERE status <> 'Delivered' AND user_id NOT LIKE 'TST%'");
    if (open > 0) {
      throw new Error(`Setup stopped: ${open} of your own orders are still in progress, and this suite would move them. ` +
        "Let them finish (run the timer) or mark them Delivered, then run it again.");
    }

    // Setup: seed items through the public API
    async function menuOf(name: string) {
      const list = await call("GET", `/api/restaurants?search=${encodeURIComponent(name)}`);
      const found = (list.data.restaurants as { id: number; name: string }[]).find((r) => r.name === name);
      if (!found) throw new Error(`Setup failed: "${name}" not found. Is the seed loaded?`);
      const menu = await call("GET", `/api/restaurants/${found.id}`);
      return (menu.data.restaurant as {
        items: { id: number; name: string; customizations: { id: number; name: string }[]; extras: { id: number; name: string }[] }[];
      }).items;
    }
    const noriItem = (await menuOf("Nori Sushi Bar"))[0];
    const margarita = (await menuOf("Horno Matecaña")).find((i) => i.name === "Pizza margarita mediana")!;
    const masa = margarita.customizations.find((c) => c.name === "Masa delgada")!;
    const papas = (await menuOf("La Parrilla de la 30")).find((i) => i.name === "Papas a la francesa")!;
    const queso = papas.extras.find((e) => e.name === "Queso extra")!;

    async function register(notifyOptIn = false) {
      const account = {
        id: "TST" + rand(),
        name: "Tracking Whitebox",
        email: `tst${rand().toLowerCase()}@whitebox.test`,
        password: "Passw0rd!x",
        phone: "+573001234567",
        addressLat: 4.8133, addressLng: -75.6961,
        notifyOptIn,
      };
      const res = await call("POST", "/api/signup", { body: account });
      const token = res.cookie.split(";")[0].split("=")[1];
      if (res.status !== 201 || !token) throw new Error(`Setup failed: signup returned ${res.status}`);
      return { id: account.id, token, optedIn: notifyOptIn };
    }
    // Places a real order (through checkout's own code) and returns its user and id
    async function newOrder(opts: { optIn?: boolean; items?: Record<string, unknown>[]; pin?: Point } = {}) {
      const user = await register(opts.optIn ?? false);
      for (const item of opts.items ?? [{ menuItemId: noriItem.id }]) {
        await call("POST", "/api/cart", { body: { quantity: 1, ...item }, token: user.token });
      }
      await db.execute("UPDATE users SET credit_balance = 500 WHERE id = :id", { id: user.id });
      await db.commit();
      const pin = opts.pin ?? PIN_3KM;
      const placed = await placeOrder(user.id, pin, (await getCheckoutQuote(user.id, pin)).total);
      if (placed.outcome !== "placed") throw new Error(`Setup failed: order not placed (${placed.outcome})`);
      return { ...user, orderId: placed.orderId };
    }
    // Pretends the order was placed this many minutes ago (Oracle's clock)
    const backdate = async (orderId: number, minutes: number) => {
      await db.execute("UPDATE orders SET created_at = SYSDATE - :m / 1440 WHERE id = :id", { m: minutes, id: orderId });
      await db.commit();
    };
    const rowOf = async (orderId: number) => {
      const r = ((await db.execute(
        "SELECT status, driver_lat, driver_lng, route FROM orders WHERE id = :id", { id: orderId },
        { fetchInfo: { ROUTE: { type: oracledb.STRING } } })).rows as unknown[][])[0];
      return {
        status: String(r[0]),
        driver: r[1] === null ? null : { lat: Number(r[1]), lng: Number(r[2]) },
        route: r[3] as string | null,
      };
    };
    const notes = (orderId: number, type?: string) => count(
      `SELECT COUNT(*) FROM notification_queue WHERE order_id = :id${type ? " AND message_type = :t" : ""}`,
      type ? { id: orderId, t: type } : { id: orderId });
    const tick = () => quiet(() => runTick(1));
    const changesFor = (report: Awaited<ReturnType<typeof runTick>>, orderId: number) =>
      report.changes.filter((c) => c.orderId === orderId);

    // ---------------- an empty database ----------------
    console.log("\nWith no orders in progress");
    const a = await register();
    check("CP-LU-1", "listUnfinishedOrders L1(F): nothing unfinished -> empty list", (await listUnfinishedOrders()).length === 0);
    const empty = await tick();
    check("CP-RT-1", "runTick L1(F): nothing unfinished -> an empty report",
      empty.routes.length === 0 && empty.changes.length === 0 && empty.errors.length === 0 && empty.moved === 0, JSON.stringify(empty));
    check("CP-AS-1", "getActiveOrderSummary D1(F): no order -> null", (await getActiveOrderSummary(a.id)) === null);
    check("CP-GT-1", "getTrackingOrder T1(T) D1(T): no active order -> null", (await getTrackingOrder(a.id, null)) === null);
    check("CP-OA-2", "GET /api/orders/active D2(T): no session -> 401", (await call("GET", "/api/orders/active")).status === 401);
    check("CP-OT-2", "GET /api/orders/tracking D2(T): no session -> 401", (await call("GET", "/api/orders/tracking")).status === 401);
    const notId = await call("GET", "/api/orders/tracking?orderId=abc", { token: a.token });
    check("CP-OT-3 / MC-OT-D3-2", "T1(F) D3(T): orderId=abc -> 400", notId.status === 400 && notId.message === "orderId must be an order id");
    const noOrder = await call("GET", "/api/orders/tracking", { token: a.token });
    check("CP-OT-4 / MC-OT-D3-1", "T1(T) D3(F) D4(T) T2(T): no active order -> 200 with order null",
      noOrder.status === 200 && noOrder.data.order === null, JSON.stringify(noOrder.data));

    // ---------------- one order, from Placed to On the way ----------------
    console.log("\nOne order, followed through the timer and the API");
    const r = await newOrder({ optIn: true });
    const fresh = await call("GET", "/api/orders/tracking?route=1", { token: r.token });
    const freshOrder = fresh.data.order as { route: unknown; hasRoute: boolean } | null;
    check("MC-OT-T3-3", "T3: route=1 but no route yet -> route null, hasRoute false",
      freshOrder?.route === null && freshOrder?.hasRoute === false, JSON.stringify(fresh.data).slice(0, 160));
    const summary = await getActiveOrderSummary(r.id);
    check("CP-AS-2", "getActiveOrderSummary D1(T): an order -> its id and status",
      summary?.id === r.orderId && summary?.status === "Placed", JSON.stringify(summary));
    const banner = await call("GET", "/api/orders/active", { token: r.token });
    check("CP-OA-3", "GET /api/orders/active D1-D2(F): 200 with the order",
      banner.status === 200 && (banner.data.order as { id: number })?.id === r.orderId, JSON.stringify(banner.data));
    const listed = (await listUnfinishedOrders()).find((o) => o.id === r.orderId);
    check("CP-LU-2", "listUnfinishedOrders D1(T): Placed -> driver null, no route",
      !!listed && listed.driver === null && listed.route === null && listed.routeStored === false, JSON.stringify(listed));
    const placedView = await getTrackingOrder(r.id, null);
    check("CP-GT-3", "getTrackingOrder D1(F) D2(T): a plain Placed order, with its item and restaurant",
      placedView?.status === "Placed" && placedView.driver === null && placedView.items.length === 1 &&
        placedView.items[0].customizations.length === 0 && placedView.items[0].extras.length === 0 &&
        placedView.restaurants.map((s) => s.name).join() === "Nori Sushi Bar" && near(placedView.deliveryPoint, PIN_3KM),
      JSON.stringify(placedView).slice(0, 200));

    const hitsBefore = osrmHits;
    const firstTick = await tick();
    const routeInfo = firstTick.routes.find((x) => x.orderId === r.orderId);
    const routed = await rowOf(r.orderId);
    check("CP-RT-3", "runTick D1(T) D2(F): no route -> fetched from OSRM and saved; still Placed",
      routeInfo?.source === "osrm" && Math.abs(routeInfo.distanceKm - 3) < 0.01 && osrmHits === hitsBefore + 1 &&
        parseRoute(routed.route)?.source === "osrm" && routed.status === "Placed", JSON.stringify(routeInfo));
    const quietTick = await tick();
    const unchanged = await rowOf(r.orderId);
    check("CP-RT-5 / MC-RT-D3-1", "runTick D1(F) D3(T T): route stored, nothing to change -> left alone",
      changesFor(quietTick, r.orderId).length === 0 && quietTick.moved === 0 && unchanged.status === "Placed" && unchanged.driver === null,
      JSON.stringify(quietTick));
    const noRouteParam = await call("GET", "/api/orders/tracking", { token: r.token });
    const nr = noRouteParam.data.order as { route: unknown; hasRoute: boolean };
    check("CP-OT-6 / MC-OT-T3-2", "D4(F) T3(F): without route=1 -> route null, hasRoute true", nr?.route === null && nr?.hasRoute === true);
    const withRoute = await call("GET", "/api/orders/tracking?route=1", { token: r.token });
    const wr = withRoute.data.order as { route: { source: string; points: unknown[] } | null };
    check("CP-OT-7 / MC-OT-T3-1", "T3(T): route=1 -> the route is included", wr?.route?.source === "osrm" && (wr.route.points.length ?? 0) >= 2);

    await backdate(r.orderId, 7);
    const toAssigned = await tick();
    check("CP-RT-6 / MC-RT-D3-2", "runTick D3(F) D4(T) D5(T): 7 min old -> Placed to Driver Assigned, driver at the restaurant",
      JSON.stringify(changesFor(toAssigned, r.orderId)) === JSON.stringify([{ orderId: r.orderId, from: "Placed", to: "Driver Assigned" }]) &&
        near((await rowOf(r.orderId)).driver, NORI), JSON.stringify(toAssigned.changes));
    check("CP-LU-3", "listUnfinishedOrders D1(F): Driver Assigned -> driver set",
      near((await listUnfinishedOrders()).find((o) => o.id === r.orderId)?.driver, NORI));
    const byId = await getTrackingOrder(r.id, r.orderId);
    check("CP-GT-4", "getTrackingOrder T1(F) D2(F): by id, with a driver", byId?.status === "Driver Assigned" && near(byId.driver, NORI));
    note("MC-GT-D2-3", "driver lat set but lng missing", "infeasible: saveProgress always writes both together");
    const asOwner = await call("GET", `/api/orders/tracking?orderId=${r.orderId}`, { token: r.token });
    check("CP-OT-8 / MC-OT-D3-3", "T1(F) D3(F) D4(F): by id -> 200 with the order",
      asOwner.status === 200 && (asOwner.data.order as { status: string })?.status === "Driver Assigned");
    const asStranger = await call("GET", `/api/orders/tracking?orderId=${r.orderId}`, { token: a.token });
    check("CP-OT-5", "T1(F) D3(F) D4(T) T2(F): someone else's order -> 404", asStranger.status === 404 && asStranger.message === "Order not found");
    check("CP-GT-2", "getTrackingOrder T1(F) D1(T): someone else's order -> null", (await getTrackingOrder(a.id, r.orderId)) === null);

    await backdate(r.orderId, 17);
    await tick(); // Driver Assigned -> On the way
    const before = (await rowOf(r.orderId)).driver;
    await backdate(r.orderId, 18);
    const moving = await tick();
    const after = await rowOf(r.orderId);
    check("CP-RT-7 / MC-RT-D3-3", "runTick D3(T F) D5(F): On the way, a minute later -> the driver moves, no status change",
      after.status === "On the way" && changesFor(moving, r.orderId).length === 0 && moving.moved >= 1 &&
        !!before && !!after.driver && after.driver.lat > before.lat, `${JSON.stringify(before)} -> ${JSON.stringify(after.driver)}`);
    note("CP-RT-2", "X(T): one order's step throws", "no data can cause it (the parseRoute fix removed the last way); only a database failure mid-tick");

    // ---------------- a stored route that cannot be read ----------------
    console.log("\nA stored route that cannot be read");
    const s = await newOrder();
    const badRoute = JSON.stringify({ source: "osrm", distanceKm: 1, points: [[5000, 5000]] });
    await db.execute("UPDATE orders SET route = :r WHERE id = :id", { r: badRoute, id: s.orderId });
    await db.commit();
    await backdate(s.orderId, 7);
    const hits1 = osrmHits;
    const sTick = await tick();
    const sRow = await rowOf(s.orderId);
    check("CP-RT-4", "runTick D1(T) D2(T): unreadable route -> straight line in memory: moves on, never calls OSRM, keeps the stored text",
      sTick.routes.every((x) => x.orderId !== s.orderId) && osrmHits === hits1 && sRow.route === badRoute &&
        sRow.status === "Driver Assigned" && near(sRow.driver, NORI) && sTick.errors.length === 0,
      `${JSON.stringify(sTick)} ${JSON.stringify(sRow).slice(0, 120)}`);

    // ---------------- items with choices ----------------
    console.log("\nAn order with a customization and an extra");
    const c = await newOrder({
      items: [{ menuItemId: margarita.id, customizationIds: [masa.id] }, { menuItemId: papas.id, extraIds: [queso.id] }],
      pin: NORI,
    });
    const cView = await getTrackingOrder(c.id, null);
    const pizza = cView?.items.find((i) => i.name === margarita.name);
    const fries = cView?.items.find((i) => i.name === papas.name);
    // The items come from loadOrderLines (its paths are in the account suite, CP-OL-1 to CP-OL-7); these two
    // checks confirm getTrackingOrder keeps the choices and drops the prices, which the page does not show
    check("GT-ITEMS-1", "getTrackingOrder: the customization stays attached to its item", pizza?.customizations.join() === "Masa delgada");
    check("GT-ITEMS-2", "getTrackingOrder: the extra stays attached to its item, by name only", fries?.extras.join() === "Queso extra");

    // ---------------- saveProgress, called directly ----------------
    console.log("\nsaveProgress (V(G) = 5), with MC/DC for D2");
    const p = await newOrder({ optIn: true });
    const pOrder = (status: "Placed" | "Driver Assigned" | "On the way") => ({ id: p.orderId, userId: p.id, status, optedIn: true });
    const pBase = await notes(p.orderId); // checkout already queued 'order_placed'
    const sp1 = await saveProgress(pOrder("Placed"), "Placed", null);
    const p1 = await rowOf(p.orderId);
    check("CP-SP-1", "T1(T) T2(T) D1(F) D2(F): same status, no driver -> saved, no notification",
      sp1 && p1.status === "Placed" && p1.driver === null && (await notes(p.orderId)) === pBase);
    const sp2 = await saveProgress(pOrder("On the way"), "Delivered", NORI);
    check("CP-SP-2", "D1(T): the order no longer has the expected status -> false, nothing saved",
      sp2 === false && (await rowOf(p.orderId)).status === "Placed" && (await notes(p.orderId)) === pBase);
    const sp3 = await saveProgress(pOrder("Placed"), "Driver Assigned", NORI);
    check("CP-SP-3 / MC-SP-D2-1", "T1(F) T2(F) D2(T T T): a change for an opted-in user -> saved, one 'driver_assigned'",
      sp3 && near((await rowOf(p.orderId)).driver, NORI) && (await notes(p.orderId, "driver_assigned")) === 1);
    const sp5 = await saveProgress(pOrder("Driver Assigned"), "Driver Assigned", HORNO);
    check("MC-SP-D2-2", "D2(F T T): only the driver moves -> no notification",
      sp5 && near((await rowOf(p.orderId)).driver, HORNO) && (await notes(p.orderId)) === pBase + 1);
    const sp6 = await saveProgress(pOrder("Driver Assigned"), "Placed", null);
    check("MC-SP-D2-4", "D2(T T F): a status with no notification type (Placed) -> none queued",
      sp6 && (await rowOf(p.orderId)).status === "Placed" && (await notes(p.orderId)) === pBase + 1);
    const q = await newOrder({ optIn: false });
    const sp4 = await saveProgress({ id: q.orderId, userId: q.id, status: "Placed", optedIn: false }, "Driver Assigned", NORI);
    check("CP-SP-4 / MC-SP-D2-3", "D2(T F T): a change for a user who did not opt in -> saved, no notification",
      sp4 && (await rowOf(q.orderId)).status === "Driver Assigned" && (await notes(q.orderId)) === 0);
    note("CP-SP-5", "T1(T) T2(F)", "infeasible: both ternaries test the same driver value");

    // ---------------- two timers at once ----------------
    console.log("\nTwo timers at once");
    let raced = false;
    let duplicated = false;
    for (let attempt = 1; attempt <= 3 && !raced; attempt++) {
      const t = await newOrder({ optIn: true });
      await tick(); // its route
      await backdate(t.orderId, 60);
      const [one, two] = await Promise.all([tick(), tick()]);
      const both = [...changesFor(one, t.orderId), ...changesFor(two, t.orderId)];
      if ((await notes(t.orderId, "driver_assigned")) > 1) duplicated = true;
      if (both.length === 1 && both[0].to === "Driver Assigned") raced = true;
    }
    if (duplicated) check("CP-RT-8", "D4(F): two timers -> a change saved once", false, "a notification was queued twice");
    else if (raced) check("CP-RT-8", "D4(F): two timers read the same status -> the second save is refused, nothing repeated", true);
    else note("CP-RT-8", "D4(F)", "the two ticks did not overlap in 3 tries (nothing went wrong); re-run to see the refusal");

    // ---------------- the timer process ----------------
    console.log("\nworker/timer.ts (main V(G) = 8, Ctrl+C handler V(G) = 2)");
    const badStart = await runTimer({ SIMULATION_SPEED: "abc" }, () => {});
    check("CP-TM-1", "D0(T): SIMULATION_SPEED=abc -> exits with code 1, 'could not start'",
      badStart.code === 1 && badStart.out.includes("could not start"), `${badStart.code} ${badStart.out}`);

    const u = await newOrder();
    await backdate(u.orderId, 7);
    const changeLine = `order ${u.orderId}: Placed -> Driver Assigned`;
    let sawChange = 0;
    let ctrlCAt = 0;
    const run = await runTimer({ SIMULATION_SPEED: "1", OSRM_URL: OSRM_FAKE }, (out, ctrlC) => {
      if (!sawChange && out.includes(changeLine)) sawChange = Date.now();
      if (sawChange && !ctrlCAt && Date.now() - sawChange > 7000) {
        ctrlCAt = Date.now();
        ctrlC();
      }
    });
    const uLines = run.out.split("\n").filter((l) => l.includes(`order ${u.orderId}:`));
    check("CP-TM-2", "X(F) L2(T): a new order -> 'road route from OSRM' is logged",
      uLines.some((l) => l.includes("road route from OSRM")), uLines.join(" | "));
    check("CP-TM-3", "L3(T): its status change is logged", uLines.some((l) => l.includes("Placed -> Driver Assigned")), uLines.join(" | "));
    check("CP-TM-7", "L2(F) L3(F) L4(F) W: the next ticks have nothing new for it -> nothing more logged",
      uLines.length === 2, uLines.join(" | "));
    check("CP-TM-4 / CP-SH-1", "L1(F): Ctrl+C -> 'Stopping after this tick', then 'Order timer stopped.', exit code 0",
      run.code === 0 && run.out.includes("Stopping after this tick") && run.out.includes("Order timer stopped."), `${run.code}`);
    check("CP-TM-8", "W(F): stopping cuts the 5 s pause short -> exits within 2 s", ctrlCAt > 0 && run.exitedAt - ctrlCAt < 2000,
      `${run.exitedAt - ctrlCAt} ms`);

    let quitNow = false;
    for (let attempt = 1; attempt <= 3 && !quitNow; attempt++) {
      let first = false;
      let second = false;
      const twice = await runTimer({ SIMULATION_SPEED: "1", OSRM_URL: OSRM_FAKE }, (out, ctrlC) => {
        if (!first && out.includes("Order timer running")) {
          first = true;
          ctrlC();
        } else if (first && !second && out.includes("Stopping after this tick")) {
          second = true;
          ctrlC();
        }
      });
      quitNow = twice.code === 1;
    }
    check("CP-SH-2", "D1(T): Ctrl+C a second time -> quits at once with exit code 1", quitNow);
    note("CP-TM-5", "X(T): a tick throws", "needs the database down: verified by outage_check.ts");
    note("CP-TM-6", "L4(T): an order's error is logged", "same as CP-RT-2: only a database failure mid-tick");
    note("CP-OA-1", "GET /api/orders/active D1(T)", "needs the database down: verified by outage_check.ts");
    note("CP-OT-1", "GET /api/orders/tracking D1(T)", "needs the database down: verified by outage_check.ts");
  } finally {
    await cleanup();
    await db.close();
    osrm.close();
  }

  console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total (${noted} verified separately)`);
}

main().catch((err) => {
  console.error("Test run failed:", err);
  osrm.close();
  process.exit(1);
});
