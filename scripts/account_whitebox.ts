// FR6, FR28, FR32, FR33, FR36: white-box tests for the Account module, one test per basis path of each of its
// 8 graphs, plus MC/DC for the compound decisions of PATCH /api/me.
// Graphs: diagrams/cfg/account_profile_cfg.png and diagrams/cfg/account_history_cfg.png
// Paths that need the database to fail are checked by scripts/outage_check.ts.
// Needs the dev server running and the seed loaded. Stop the order timer first (one test order is left
// "On the way" while the suite runs). Run: npx tsx scripts/account_whitebox.ts

import "./env";
import oracledb from "oracledb";
import { emailTakenByOther, updateProfile } from "../lib/userRepository";
import { getOrderDetails, getOrderHistory } from "../lib/historyRepository";
import { DEFAULT_DELIVERY_POINT } from "../lib/constants";

const BASE = "http://localhost:3000";

let passed = 0;
let failed = 0;
let noted = 0;

const ipPrefix = `10.${1 + Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;
let ipCounter = 0;
const nextIp = () => `${ipPrefix}.${++ipCounter}`;
const rand = () => Math.random().toString(36).slice(2, 10).toUpperCase();

function check(id: string, path: string, ok: boolean, detail = "") {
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

interface Reply {
  status: number;
  message: string;
  data: Record<string, unknown>;
  cookie: string;
}

async function call(method: string, path: string, opts: { body?: unknown; token?: string; raw?: string } = {}): Promise<Reply> {
  const headers: Record<string, string> = { "x-forwarded-for": nextIp() };
  if (opts.body !== undefined || opts.raw !== undefined) headers["Content-Type"] = "application/json";
  if (opts.token) headers["Cookie"] = `foodie_session=${opts.token}`;
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: opts.raw !== undefined ? opts.raw : opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  const cookie = res.headers.getSetCookie().find((c) => c.startsWith("foodie_session=")) ?? "";
  return { status: res.status, message: String(data.error ?? data.message ?? ""), data, cookie };
}

const is = (r: Reply, status: number, message: string) => r.status === status && r.message === message;
const show = (r: Reply) => `${r.status} "${r.message}"`;

// The exact message each return node of PATCH /api/me answers with
const MSG = {
  R1: "Something went wrong saving your profile",
  R2: "Not logged in",
  R3: "Request body is not valid JSON",
  R4: "Request body must be a JSON object",
  R5: "Nothing to update",
  R7: "Name cannot be empty",
  R8: "Name is too long",
  R10: "Invalid email format",
  R11: "Email is too long",
  R13: "Invalid phone number format",
  R15: "notifyOptIn must be true or false",
  R17: "addressLat and addressLng must be valid coordinates, sent together",
  R18: "We only deliver within 15 km of Plaza de Bolívar in Pereira. Move the pin closer.",
  R19: "An account with this email already exists",
};

// One item of a test order: price and extra prices are what was "paid", on purpose not the menu's prices
interface TestItem {
  menuItemId: number;
  quantity: number;
  price: number;
  customizations?: number[];
  extras?: { id: number; price: number }[];
}

async function main() {
  const db = await oracledb.getConnection({
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    connectString: process.env.DB_CONNECT_STRING,
  });

  // Deletes test orders, notifications, transactions, carts, sessions and users (IDs starting with TST)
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

  // Inserts an order directly (status, age and prices under the test's control) and returns its id
  const insertOrder = async (userId: string, status: string, daysAgo: number, items: TestItem[], delivery: number) => {
    const subtotal = items.reduce(
      (sum, i) => sum + (i.price + (i.extras ?? []).reduce((s, e) => s + e.price, 0)) * i.quantity, 0) || 5;
    const out = await db.execute(
      `INSERT INTO orders (user_id, status, subtotal, delivery_cost, total, delivery_lat, delivery_lng, created_at)
       VALUES (:userId, :status, :subtotal, :delivery, :total, :lat, :lng, SYSDATE - :daysAgo)
       RETURNING id INTO :id`,
      {
        userId, status, subtotal, delivery, total: subtotal + delivery, daysAgo,
        lat: DEFAULT_DELIVERY_POINT.lat, lng: DEFAULT_DELIVERY_POINT.lng,
        id: { dir: oracledb.BIND_OUT, type: oracledb.NUMBER },
      }
    );
    const orderId = Number((out.outBinds as { id: number[] }).id[0]);
    for (const item of items) {
      const itemOut = await db.execute(
        `INSERT INTO order_item (order_id, menu_item_id, quantity, price_at_order)
         VALUES (:orderId, :menuItemId, :quantity, :price) RETURNING id INTO :id`,
        { orderId, menuItemId: item.menuItemId, quantity: item.quantity, price: item.price,
          id: { dir: oracledb.BIND_OUT, type: oracledb.NUMBER } }
      );
      const orderItemId = Number((itemOut.outBinds as { id: number[] }).id[0]);
      for (const c of item.customizations ?? []) {
        await db.execute("INSERT INTO order_item_customization (order_item_id, customization_id) VALUES (:orderItemId, :c)", { orderItemId, c });
      }
      for (const e of item.extras ?? []) {
        await db.execute("INSERT INTO order_item_extra (order_item_id, extra_id, price_at_order) VALUES (:orderItemId, :e, :p)",
          { orderItemId, e: e.id, p: e.price });
      }
    }
    await db.commit();
    return orderId;
  };

  const userRow = async (id: string) => {
    const r = await db.execute(
      "SELECT name, email, phone, notify_opt_in, credit_balance, address_lat, address_lng FROM users WHERE id = :id", { id });
    const [name, email, phone, optIn, balance, lat, lng] = (r.rows as unknown[][])[0];
    return { name: String(name), email: String(email), phone: String(phone),
      optIn: Number(optIn), balance: Number(balance), lat: Number(lat), lng: Number(lng) };
  };

  try {
    // Setup: three accounts through the real signup endpoint (which also logs each in)
    const signup = async (label: string) => {
      const account = {
        id: "TST" + rand(), name: `Account Whitebox ${label}`, email: `tst${rand().toLowerCase()}@whitebox.test`,
        password: "Passw0rd!x", phone: "+573001234567", addressLat: 4.8133, addressLng: -75.6961, notifyOptIn: false,
      };
      const r = await call("POST", "/api/signup", { body: account });
      const token = r.cookie.split(";")[0].split("=")[1];
      if (r.status !== 201 || !token) throw new Error(`Setup failed: signup returned ${r.status}`);
      return { ...account, token };
    };
    const A = await signup("A");
    const B = await signup("B");
    const C = await signup("C");

    // Setup: two real restaurants (alphabetical, so R1 sorts first), one menu item each, any customization and extra
    const picks = await db.execute(
      `SELECT r.name, (SELECT MIN(mi.id) FROM menu_item mi WHERE mi.restaurant_id = r.id)
       FROM restaurant r
       WHERE r.name NOT LIKE 'TST%' AND EXISTS (SELECT 1 FROM menu_item mi WHERE mi.restaurant_id = r.id)
       ORDER BY r.name FETCH FIRST 2 ROWS ONLY`
    );
    const [[r1Name, r1Item], [r2Name, r2Item]] = picks.rows as [string, number][];
    const customization = (await db.execute("SELECT id, name FROM customization ORDER BY id FETCH FIRST 1 ROWS ONLY")).rows as [number, string][];
    const extra = (await db.execute("SELECT id, name FROM extra ORDER BY id FETCH FIRST 1 ROWS ONLY")).rows as [number, string][];
    if (!r2Item || !customization[0] || !extra[0]) throw new Error("Setup failed: run the seed first");
    const [custId, custName] = customization[0];
    const [extraId, extraName] = extra[0];

    // ---------------------------------------------------------------- PATCH /api/me
    const patch = (body: unknown, token: string = A.token) => call("PATCH", "/api/me", { body, token });

    console.log("\nPATCH /api/me (V(G) = 21)");
    const enye = await patch({ name: "ñ".repeat(120) });
    check("CP-AC-01", 'D1(T) -> R1: 120 "ñ" pass the length check but are 240 bytes, Oracle refuses -> 500',
      is(enye, 500, MSG.R1), show(enye));
    check("CP-AC-02", "D2(T) -> R2: no session -> 401", is(await patch({ name: "X" }, ""), 401, MSG.R2));
    check("CP-AC-03", "D3(T) -> R3: malformed JSON -> 400",
      is(await call("PATCH", "/api/me", { raw: '{"name":', token: A.token }), 400, MSG.R3));
    check("CP-AC-04", "D4(T) -> R4: body [] -> 400", is(await patch([]), 400, MSG.R4));
    check("CP-AC-05", "D5(T) -> R5: body {} -> 400", is(await patch({}), 400, MSG.R5));

    const p6 = await patch({ name: "Ana Whitebox" });
    check("CP-AC-06", "baseline, name only: D6(T) D7-D8(F) D9,D12,D14,D16(F) D19-D20(F) -> 200",
      p6.status === 200 && (p6.data.user as { name?: string })?.name === "Ana Whitebox" &&
        (await userRow(A.id)).name === "Ana Whitebox", show(p6));
    const newEmail = `tst${rand().toLowerCase()}@whitebox.test`;
    const p7 = await patch({ email: newEmail.toUpperCase() });
    check("CP-AC-07", "D6(F) D9(T): email only (in capitals) -> 200, stored lowercase",
      p7.status === 200 && (await userRow(A.id)).email === newEmail, `${show(p7)} stored ${(await userRow(A.id)).email}`);
    check("CP-AC-08", "D7(T) -> R7: name of spaces -> 400", is(await patch({ name: "   " }), 400, MSG.R7));
    check("CP-AC-09", "D8(T) -> R8: name of 121 -> 400", is(await patch({ name: "A".repeat(121) }), 400, MSG.R8));
    const email10 = `tst${rand().toLowerCase()}@whitebox.test`;
    const p10 = await patch({ name: "Ana Diez", email: email10 });
    const row10 = await userRow(A.id);
    check("CP-AC-10", "D9(T) after D6(T): name + email -> 200, both saved",
      p10.status === 200 && row10.name === "Ana Diez" && row10.email === email10, show(p10));
    check("CP-AC-11", 'D10(T) -> R10: email "bad" -> 400', is(await patch({ email: "bad" }), 400, MSG.R10));
    check("CP-AC-12", "D11(T) -> R11: valid-looking email of 121 -> 400",
      is(await patch({ email: "a".repeat(115) + "@x.com" }), 400, MSG.R11));
    const p13 = await patch({ name: "Ana Trece", phone: "+573005550013" });
    check("CP-AC-13", "D12(T): name + phone -> 200, phone saved",
      p13.status === 200 && (await userRow(A.id)).phone === "+573005550013", show(p13));
    check("CP-AC-14", 'D13(T) -> R13: phone "12ab" -> 400', is(await patch({ phone: "12ab" }), 400, MSG.R13));
    const p15 = await patch({ name: "Ana Quince", notifyOptIn: true });
    check("CP-AC-15", "D14(T): name + notifyOptIn true -> 200, saved as 1",
      p15.status === 200 && (p15.data.user as { notifyOptIn?: boolean })?.notifyOptIn === true &&
        (await userRow(A.id)).optIn === 1, show(p15));
    check("CP-AC-16", 'D15(T) -> R15: notifyOptIn "true" (text) -> 400', is(await patch({ notifyOptIn: "true" }), 400, MSG.R15));
    // FR6, FR28 (schema changes 006, 007): the address is a pin, stored with Oracle's 6 decimals
    const p17 = await patch({ name: "Ana Diecisiete", addressLat: 4.81512345, addressLng: -75.69456789 });
    const row17 = await userRow(A.id);
    check("CP-AC-17", "D16(T) D17-D18(F): name + pin -> 200, pin saved rounded to 6 decimals",
      p17.status === 200 && row17.lat === 4.815123 && row17.lng === -75.694568 &&
        (p17.data.user as { addressLat?: number })?.addressLat === 4.815123, `${show(p17)} ${row17.lat},${row17.lng}`);
    const before18 = await userRow(A.id);
    const p18 = await patch({ addressLat: 4.82 });
    check("CP-AC-18", "D17(T) -> R17: only the latitude sent -> 400, pin unchanged",
      is(p18, 400, MSG.R17) && (await userRow(A.id)).lat === before18.lat, show(p18));
    // FR28 (service area): a valid pin, but 20 km from Plaza de Bolívar
    const before19 = await userRow(A.id);
    const p19 = await patch({ name: "Ana Diecinueve", addressLat: 4.993197, addressLng: -75.696111 });
    const row19 = await userRow(A.id);
    check("CP-AC-19", "D18(T) -> R18: a pin 20 km away -> 400, nothing saved (not even the name)",
      is(p19, 400, MSG.R18) && row19.lat === before19.lat && row19.name === before19.name, show(p19));
    const before20 = await userRow(A.id);
    const p20 = await patch({ email: B.email });
    check("CP-AC-20", "D19(T) -> R19: another account's email -> 409, nothing saved",
      is(p20, 409, MSG.R19) && (await userRow(A.id)).email === before20.email, show(p20));
    note("CP-AC-21", "D20(T) -> R20",
      "only when another account takes the email between the check and the save; updateProfile's side is CP-UP-4");

    // ---------------------------------------------------------------- updateProfile
    console.log("\nupdateProfile (V(G) = 6)");
    const snapshot = await userRow(A.id);
    const up1 = await updateProfile(A.id, {});
    check("CP-UP-1", "every key skipped, D2(T) -> R1: {} -> true, row unchanged",
      up1 === true && JSON.stringify(await userRow(A.id)) === JSON.stringify(snapshot));
    const up2 = await updateProfile(A.id, { phone: "+573005550002" });
    check("CP-UP-2", "one key set, D2(F) X(F) -> R2: phone -> true, saved",
      up2 === true && (await userRow(A.id)).phone === "+573005550002");
    const allEmail = `tst${rand().toLowerCase()}@whitebox.test`;
    const up3 = await updateProfile(A.id, {
      name: "Ana Todo", email: allEmail, phone: "+573005550003", addressLat: 4.8, addressLng: -75.7, notifyOptIn: false,
    });
    const row3 = await userRow(A.id);
    check("CP-UP-3", "all six keys set, X(F) -> R2: every column saved, ID and balance untouched",
      up3 === true && row3.name === "Ana Todo" && row3.email === allEmail && row3.phone === "+573005550003" &&
        row3.lat === 4.8 && row3.lng === -75.7 && row3.optIn === 0 &&
        row3.balance === snapshot.balance,
      JSON.stringify(row3));
    const up4 = await updateProfile(A.id, { email: B.email });
    check("CP-UP-4", "X(T) D3(T) -> R3: email already in use (ORA-00001) -> false, email unchanged",
      up4 === false && (await userRow(A.id)).email === allEmail, String(up4));
    let up5 = "no error";
    try {
      await updateProfile(A.id, { name: "ñ".repeat(120) });
    } catch (err) {
      up5 = `ORA-${(err as { errorNum?: number }).errorNum}`;
    }
    check("CP-UP-5", 'X(T) D3(F) -> R4: 120 "ñ" -> the error is rethrown (ORA-12899)', up5 === "ORA-12899", up5);
    note("CP-UP-6", "L1(F) on the first check", "infeasible: the key list is fixed at six, so the loop always runs six times");

    // ---------------------------------------------------------------- emailTakenByOther
    console.log("\nemailTakenByOther (V(G) = 2)");
    check("CP-ET-1", "D1(T): another account's email, in capitals -> true", (await emailTakenByOther(B.email.toUpperCase(), A.id)) === true);
    check("CP-ET-2", "D1(F): the user's own email -> false (their own row is excluded)", (await emailTakenByOther(allEmail, A.id)) === false);

    // ---------------------------------------------------------------- getOrderHistory, part 1 (before any orders)
    console.log("\ngetOrderHistory (V(G) = 4)");
    const gh1 = await getOrderHistory(C.id);
    check("CP-GH-1", "L1(F) L2(F): no delivered orders -> []", Array.isArray(gh1) && gh1.length === 0, JSON.stringify(gh1));

    // Setup: the test orders
    //   A: o1 delivered 3 days ago (item from R1 x2, with a customization and an extra); o2 delivered 1 day ago
    //      (one item from each restaurant); o3 "On the way" (not history yet)
    //   B: oB delivered (one plain item from R2).   C: oC delivered with no items (only reachable by direct insert)
    const o1 = await insertOrder(A.id, "Delivered", 3, [
      { menuItemId: r1Item, quantity: 2, price: 11, customizations: [custId], extras: [{ id: extraId, price: 2 }] }], 5);
    const o2 = await insertOrder(A.id, "Delivered", 1, [
      { menuItemId: r2Item, quantity: 1, price: 6 }, { menuItemId: r1Item, quantity: 1, price: 8 }], 4);
    const o3 = await insertOrder(A.id, "On the way", 0, [{ menuItemId: r1Item, quantity: 1, price: 10 }], 3);
    const oB = await insertOrder(B.id, "Delivered", 2, [{ menuItemId: r2Item, quantity: 1, price: 9 }], 3);

    const gh2 = await getOrderHistory(B.id);
    check("CP-GH-2", "L1(T) once, L2(T) D1(T): one order, one restaurant",
      gh2.length === 1 && gh2[0].id === oB && gh2[0].total === 12 && JSON.stringify(gh2[0].restaurants) === JSON.stringify([r2Name]),
      JSON.stringify(gh2));
    const gh3 = await getOrderHistory(A.id);
    check("CP-GH-3", "L1(T) twice, L2(T) three times: newest first, restaurants sorted, the unfinished order left out",
      gh3.length === 2 && gh3[0].id === o2 && gh3[1].id === o1 &&
        JSON.stringify(gh3[0].restaurants) === JSON.stringify([r1Name, r2Name]) &&
        JSON.stringify(gh3[1].restaurants) === JSON.stringify([r1Name]) && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(gh3[0].date),
      JSON.stringify(gh3));
    note("CP-GH-4", "D1(F): a restaurant row whose order is not in the list",
      "only if an order becomes Delivered between the two queries; it is skipped and shows on the next load");

    // ---------------------------------------------------------------- getOrderDetails
    console.log("\ngetOrderDetails (V(G) = 2)");
    const de1a = await getOrderDetails(A.id, oB);
    const de1b = await getOrderDetails(A.id, o3);
    check("CP-DE-1", "D1(T) -> R1: another user's order, and the user's own unfinished order -> null",
      de1a === null && de1b === null);
    const de2 = await getOrderDetails(A.id, o1);
    check("CP-DE-2", "D1(F) -> R2: the user's delivered order -> its amounts, date, delivery point and items",
      de2?.subtotal === 26 && de2.deliveryCost === 5 && de2.total === 31 && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(de2.date) &&
        de2.deliveryPoint.lat === DEFAULT_DELIVERY_POINT.lat && de2.deliveryPoint.lng === DEFAULT_DELIVERY_POINT.lng &&
        de2.items.length === 1,
      JSON.stringify(de2));

    // ---------------------------------------------------------------- loadOrderLines (shared with Tracking)
    console.log("\nloadOrderLines (V(G) = 7), reached through getOrderDetails");
    const oC = await insertOrder(C.id, "Delivered", 1, [], 3);
    const ol1 = await getOrderDetails(C.id, oC);
    check("CP-OL-1", "L1(F) L2(F) L3(F) L4(F): an order with no items -> []",
      ol1 !== null && ol1.items.length === 0 && ol1.total === 8, JSON.stringify(ol1));
    const ol2 = await getOrderDetails(B.id, oB);
    const plain = ol2?.items[0];
    check("CP-OL-2", "L1(T) L4(T), L2-L3(F): one plain item -> price paid, no customizations or extras",
      ol2?.items.length === 1 && plain?.restaurant === r2Name && plain.quantity === 1 && plain.unitPrice === 9 &&
        plain.lineTotal === 9 && plain.customizations.length === 0 && plain.extras.length === 0,
      JSON.stringify(ol2));
    const rich = de2?.items[0];
    check("CP-OL-3", "L2(T) D2(T): the customization is attached to its item",
      JSON.stringify(rich?.customizations) === JSON.stringify([custName]), JSON.stringify(rich));
    check("CP-OL-4", "L3(T) D3(T): the extra at its price paid; unit 11 + 2 = 13, line 13 x 2 = 26",
      JSON.stringify(rich?.extras) === JSON.stringify([{ name: extraName, price: 2 }]) && rich?.unitPrice === 13 &&
        rich.lineTotal === 26,
      JSON.stringify(rich));
    note("CP-OL-5", "D2(F): a customization row whose item is unknown",
      "infeasible: an order's items never change after checkout, and both queries use the same order id");
    note("CP-OL-6", "D3(F): an extra row whose item is unknown", "infeasible, for the same reason as CP-OL-5");
    const ol7 = await getOrderDetails(A.id, o2);
    check("CP-OL-7", "L1(T) and L4(T) twice: two items, grouped by restaurant name",
      ol7?.items.length === 2 && ol7.items[0].restaurant === r1Name && ol7.items[1].restaurant === r2Name &&
        ol7.items[0].lineTotal === 8 && ol7.items[1].lineTotal === 6 && ol7.total === 18,
      JSON.stringify(ol7?.items));

    // ---------------------------------------------------------------- the two routes
    console.log("\nGET /api/orders/history (V(G) = 3)");
    note("CP-HR-1", "D1(T) -> R1", "needs the database down: verified by outage_check.ts");
    check("CP-HR-2", "D2(T) -> R2: no session -> 401", is(await call("GET", "/api/orders/history"), 401, "Not logged in"));
    const hr3 = await call("GET", "/api/orders/history", { token: A.token });
    const hr3Ids = ((hr3.data.orders ?? []) as { id: number }[]).map((o) => o.id);
    check("CP-HR-3", "D1-D2(F) -> R3: 200 with the user's delivered orders",
      hr3.status === 200 && JSON.stringify(hr3Ids) === JSON.stringify([o2, o1]), `${hr3.status} ${JSON.stringify(hr3Ids)}`);

    console.log("\nGET /api/orders/history/[id] (V(G) = 5)");
    note("CP-HD-1", "D1(T) -> R1", "needs the database down: verified by outage_check.ts");
    check("CP-HD-2", "D2(T) -> R2: no session -> 401", is(await call("GET", `/api/orders/history/${o1}`), 401, "Not logged in"));
    check("CP-HD-3", 'D3(T) -> R3: id "abc" -> 400',
      is(await call("GET", "/api/orders/history/abc", { token: A.token }), 400, "Order id must be a positive whole number"));
    check("CP-HD-4", "D4(T) -> R4: another user's order -> 404 (same answer as a missing one)",
      is(await call("GET", `/api/orders/history/${oB}`, { token: A.token }), 404, "Order not found"));
    const hd5 = await call("GET", `/api/orders/history/${o1}`, { token: A.token });
    check("CP-HD-5", "D1-D4(F) -> R5: 200 with the breakdown",
      hd5.status === 200 && (hd5.data.order as { total?: number })?.total === 31, show(hd5));

    // ---------------------------------------------------------------- MC/DC
    console.log("\nMC/DC for D7: typeof name !== 'string' || isBlank(name)");
    check("MC-AC-D7-1", 'F F: "Ana" -> accepted', (await patch({ name: "Ana Mcdc" })).status === 200);
    check("MC-AC-D7-2", "T -: 5 (a number) -> rejected", is(await patch({ name: 5 }), 400, MSG.R7));
    check("MC-AC-D7-3", 'F T: "   " -> rejected', is(await patch({ name: "   " }), 400, MSG.R7));

    console.log("\nMC/DC for D10: typeof email !== 'string' || !EMAIL_REGEX.test(email)");
    check("MC-AC-D10-1", "F F: a valid email -> accepted",
      (await patch({ email: `tst${rand().toLowerCase()}@whitebox.test` })).status === 200);
    check("MC-AC-D10-2", "T -: 5 -> rejected", is(await patch({ email: 5 }), 400, MSG.R10));
    check("MC-AC-D10-3", 'F T: "ana@" -> rejected', is(await patch({ email: "ana@" }), 400, MSG.R10));

    console.log("\nMC/DC for D13: typeof phone !== 'string' || !PHONE_REGEX.test(phone)");
    check("MC-AC-D13-1", 'F F: "+573001112233" -> accepted', (await patch({ phone: "+573001112233" })).status === 200);
    check("MC-AC-D13-2", "T -: 3001112233 (a number) -> rejected", is(await patch({ phone: 3001112233 }), 400, MSG.R13));
    check("MC-AC-D13-3", 'F T: "+57 300 111 2233" (spaces) -> rejected', is(await patch({ phone: "+57 300 111 2233" }), 400, MSG.R13));

    console.log("\nMC/DC for D16: addressLat !== undefined || addressLng !== undefined");
    check("MC-AC-D16-1", "T -: only the latitude -> the pin is checked (and refused alone)", is(await patch({ addressLat: 4.8 }), 400, MSG.R17));
    check("MC-AC-D16-2", "F T: only the longitude -> the pin is checked (and refused alone)", is(await patch({ addressLng: -75.7 }), 400, MSG.R17));
    check("MC-AC-D16-3", "F F: no pin sent -> not checked, 200", (await patch({ phone: "+573001112255" })).status === 200);

    console.log("\nMC/DC for D17: !isLatitude(addressLat) || !isLongitude(addressLng)");
    check("MC-AC-D17-1", "F F: a valid pair -> 200", (await patch({ addressLat: 4.81, addressLng: -75.69 })).status === 200);
    check("MC-AC-D17-2", 'T -: latitude "4.81" (text) -> rejected', is(await patch({ addressLat: "4.81", addressLng: -75.69 }), 400, MSG.R17));
    check("MC-AC-D17-3", "F T: longitude 181 -> rejected", is(await patch({ addressLat: 4.81, addressLng: 181 }), 400, MSG.R17));

    console.log("\nMC/DC for D19: changes.email !== undefined && emailTakenByOther(...)");
    check("MC-AC-D19-1", "T T: another account's email -> 409", is(await patch({ email: B.email }), 409, MSG.R19));
    check("MC-AC-D19-2", "T F: a free email -> 200", (await patch({ email: `tst${rand().toLowerCase()}@whitebox.test` })).status === 200);
    check("MC-AC-D19-3", "F -: no email sent -> 200 (the check never runs)", (await patch({ phone: "+573001112244" })).status === 200);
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
