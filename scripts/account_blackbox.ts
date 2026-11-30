// FR6, FR32, FR33, FR36: black-box tests for the Account module (PATCH /api/me, GET /api/orders/history and
// GET /api/orders/history/[id]), using the five techniques. About half of roughly 56 candidate cases.
// The Account page itself (changed-fields-only save, the toggle, View details in place) is covered by the
// manual checklist in the module documentation.
// Needs the dev server running and the seed loaded. Stop the order timer first (one test order is moved to
// Delivered by this suite). Run: npx tsx scripts/account_blackbox.ts

import "./env";
import oracledb from "oracledb";
import { DEFAULT_DELIVERY_POINT } from "../lib/constants";

const BASE = "http://localhost:3000";

let passed = 0;
let failed = 0;

const ipPrefix = `10.${1 + Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;
let ipCounter = 0;
const nextIp = () => `${ipPrefix}.${++ipCounter}`;
const rand = () => Math.random().toString(36).slice(2, 10).toUpperCase();
const freshEmail = () => `tst${rand().toLowerCase()}@blackbox.test`;

function check(id: string, description: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  const tag = ok ? "\x1b[32mPASS\x1b[0m" : "\x1b[31mFAIL\x1b[0m";
  console.log(`${tag}  ${id.padEnd(17)} ${description}${ok ? "" : `  [${detail}]`}`);
}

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

interface OrderDetails {
  date: string;
  deliveryPoint: { lat: number; lng: number };
  subtotal: number;
  deliveryCost: number;
  total: number;
  items: { name: string; restaurant: string; quantity: number; unitPrice: number; lineTotal: number;
    customizations: string[]; extras: { name: string; price: number }[] }[];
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

  // Inserts an order of one item directly (status and prices under the test's control) and returns its id
  const insertOrder = async (userId: string, status: string, daysAgo: number, item: {
    menuItemId: number; quantity: number; price: number; customizationId?: number; extra?: { id: number; price: number };
  }) => {
    const subtotal = (item.price + (item.extra?.price ?? 0)) * item.quantity;
    const out = await db.execute(
      `INSERT INTO orders (user_id, status, subtotal, delivery_cost, total, delivery_lat, delivery_lng, created_at)
       VALUES (:userId, :status, :subtotal, 3, :total, :lat, :lng, SYSDATE - :daysAgo)
       RETURNING id INTO :id`,
      { userId, status, subtotal, total: subtotal + 3, daysAgo, lat: DEFAULT_DELIVERY_POINT.lat, lng: DEFAULT_DELIVERY_POINT.lng,
        id: { dir: oracledb.BIND_OUT, type: oracledb.NUMBER } }
    );
    const orderId = Number((out.outBinds as { id: number[] }).id[0]);
    const itemOut = await db.execute(
      `INSERT INTO order_item (order_id, menu_item_id, quantity, price_at_order)
       VALUES (:orderId, :menuItemId, :quantity, :price) RETURNING id INTO :id`,
      { orderId, menuItemId: item.menuItemId, quantity: item.quantity, price: item.price,
        id: { dir: oracledb.BIND_OUT, type: oracledb.NUMBER } }
    );
    const orderItemId = Number((itemOut.outBinds as { id: number[] }).id[0]);
    if (item.customizationId) {
      await db.execute("INSERT INTO order_item_customization (order_item_id, customization_id) VALUES (:orderItemId, :c)",
        { orderItemId, c: item.customizationId });
    }
    if (item.extra) {
      await db.execute("INSERT INTO order_item_extra (order_item_id, extra_id, price_at_order) VALUES (:orderItemId, :e, :p)",
        { orderItemId, e: item.extra.id, p: item.extra.price });
    }
    await db.commit();
    return orderId;
  };

  const profile = async (token: string) =>
    (await call("GET", "/api/me", { token })).data.user as Record<string, unknown> | undefined;

  try {
    // Setup: two accounts through the real signup endpoint (which also logs each in)
    const signup = async (label: string) => {
      const account = {
        id: "TST" + rand(), name: `Account Blackbox ${label}`, email: freshEmail(),
        password: "Passw0rd!x", phone: "+573001234567", addressLat: 4.8133, addressLng: -75.6961, notifyOptIn: false,
      };
      const r = await call("POST", "/api/signup", { body: account });
      const token = r.cookie.split(";")[0].split("=")[1];
      if (r.status !== 201 || !token) throw new Error(`Setup failed: signup returned ${r.status}`);
      return { ...account, token };
    };
    const A = await signup("A");
    const B = await signup("B");
    const patch = (body: unknown, token: string = A.token) => call("PATCH", "/api/me", { body, token });

    // Setup: one real menu item whose current price is known, any customization and extra
    const item = (await db.execute(
      `SELECT mi.id, mi.name, mi.price, r.name FROM menu_item mi JOIN restaurant r ON r.id = mi.restaurant_id
       WHERE r.name NOT LIKE 'TST%' ORDER BY mi.id FETCH FIRST 1 ROWS ONLY`
    )).rows as [number, string, number, string][];
    const cust = (await db.execute("SELECT id, name FROM customization ORDER BY id FETCH FIRST 1 ROWS ONLY")).rows as [number, string][];
    const extra = (await db.execute("SELECT id, name FROM extra ORDER BY id FETCH FIRST 1 ROWS ONLY")).rows as [number, string][];
    if (!item[0] || !cust[0] || !extra[0]) throw new Error("Setup failed: run the seed first");
    const [menuItemId, itemName, menuPrice, restaurantName] = item[0];
    // A price paid that differs from today's menu price, so the breakdown provably uses the saved copy
    // (a whole number, so no decimal rounding can affect the totals compared below)
    const paid = Math.floor(Number(menuPrice)) + 7;

    // A: one delivered order 2 days ago (rich), one delivered 1 day ago (plain), one "On the way"
    const aOld = await insertOrder(A.id, "Delivered", 2, {
      menuItemId, quantity: 2, price: paid, customizationId: cust[0][0], extra: { id: extra[0][0], price: 3 } });
    const aNew = await insertOrder(A.id, "Delivered", 1, { menuItemId, quantity: 1, price: 10 });
    const aActive = await insertOrder(A.id, "On the way", 0, { menuItemId, quantity: 1, price: 10 });
    // B: one delivered order
    const bOrder = await insertOrder(B.id, "Delivered", 1, { menuItemId, quantity: 1, price: 10 });

    const historyIds = async (token: string) =>
      (((await call("GET", "/api/orders/history", { token })).data.orders ?? []) as { id: number }[]).map((o) => o.id);
    const details = (id: number | string, token: string = A.token) => call("GET", `/api/orders/history/${id}`, { token });

    // ------------------------------------------------------------------------------------------------
    console.log("\n1. Equivalence partitioning (FR6, FR32, FR33)");
    const ep1 = await patch({ name: "Ana Blackbox" });
    check("EP-AC-1", "a valid new name -> 200 and shown on the next profile load",
      ep1.status === 200 && (await profile(A.token))?.name === "Ana Blackbox", `${ep1.status}`);
    const ep2 = await patch({ name: "Nobody" }, "");
    check("EP-AC-2", "editing without logging in -> 401", ep2.status === 401, `${ep2.status}`);
    const phoneBefore = (await profile(A.token))?.phone;
    const ep3 = await patch({ phone: "300-abc-1234" });
    check("EP-AC-3", "letters in the phone -> 400, phone unchanged",
      ep3.status === 400 && (await profile(A.token))?.phone === phoneBefore, `${ep3.status}`);
    const ep4 = await historyIds(A.token);
    check("EP-AC-4", "past orders -> the user's two delivered orders", ep4.length === 2 && ep4.includes(aOld) && ep4.includes(aNew),
      JSON.stringify(ep4));
    const ep5 = await details(aOld);
    const d5 = ep5.data.order as OrderDetails | undefined;
    const line = d5?.items[0];
    check("EP-AC-5", "View details -> items, restaurant, customizations, extras, subtotal, delivery, total, date, delivery point",
      ep5.status === 200 && line?.name === itemName && line.restaurant === restaurantName && line.quantity === 2 &&
        line.customizations[0] === cust[0][1] && line.extras[0]?.name === extra[0][1] &&
        d5?.subtotal === (paid + 3) * 2 && d5.deliveryCost === 3 && d5.total === (paid + 3) * 2 + 3 &&
        /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(d5.date) && d5.deliveryPoint.lat === DEFAULT_DELIVERY_POINT.lat && d5.deliveryPoint.lng === DEFAULT_DELIVERY_POINT.lng,
      JSON.stringify(ep5.data));
    // FR6, FR28 (schema changes 006, 007): the address is a pin; it is saved and comes back with the profile
    const ep6 = await patch({ addressLat: 4.8087, addressLng: -75.6906 });
    const pin6 = await profile(A.token);
    check("EP-AC-6", "moving the address pin -> 200, shown on the next profile load",
      ep6.status === 200 && pin6?.addressLat === 4.8087 && pin6?.addressLng === -75.6906, JSON.stringify(pin6));

    // ------------------------------------------------------------------------------------------------
    console.log("\n2. Boundary value analysis (FR6, FR28)");
    check("BV-AC-1", "name of 120 characters -> accepted", (await patch({ name: "N".repeat(120) })).status === 200);
    check("BV-AC-2", "name of 121 characters -> 400", (await patch({ name: "N".repeat(121) })).status === 400);
    // FR28 (service area): up to 15 km from Plaza de Bolívar, checked north and west
    check("BV-AC-3", "pin 14.99 km north of Plaza de Bolívar (just inside) -> accepted",
      (await patch({ addressLat: 4.948141, addressLng: -75.696111 })).status === 200);
    check("BV-AC-4", "pin 15.01 km north (just outside) -> 400",
      (await patch({ addressLat: 4.948321, addressLng: -75.696111 })).status === 400);
    check("BV-AC-5", "phone of 7 digits -> accepted", (await patch({ phone: "3001234" })).status === 200);
    check("BV-AC-6", "phone of 6 digits -> 400", (await patch({ phone: "300123" })).status === 400);
    check("BV-AC-7", "phone of 15 digits -> accepted", (await patch({ phone: "+573001234567890" })).status === 200);
    check("BV-AC-8", "phone of 16 digits -> 400", (await patch({ phone: "+5730012345678901" })).status === 400);
    check("BV-AC-9", "order id 0 -> 400", (await details(0)).status === 400);
    check("BV-AC-10", "pin 14.99 km west of Plaza de Bolívar (just inside) -> accepted",
      (await patch({ addressLat: 4.813333, addressLng: -75.831396 })).status === 200);
    check("BV-AC-11", "pin 15.01 km west (just outside) -> 400",
      (await patch({ addressLat: 4.813333, addressLng: -75.831577 })).status === 400);

    // ------------------------------------------------------------------------------------------------
    console.log("\n3. Decision table (FR6, FR32, FR33)");
    const dt1 = await patch({ id: "TSTHACKED", creditBalance: 999 });
    check("DT-AC-1", "only non-editable fields sent (ID, balance) -> 400 \"Nothing to update\"",
      dt1.status === 400 && dt1.data.error === "Nothing to update", `${dt1.status} ${dt1.data.error}`);
    const nameBefore = (await profile(A.token))?.name;
    const dt2 = await patch({ name: "Should Not Save", phone: "bad" });
    check("DT-AC-2", "one valid and one invalid field -> 400 and neither is saved",
      dt2.status === 400 && (await profile(A.token))?.name === nameBefore, `${dt2.status}`);
    const dt3 = await patch({ email: A.email.toUpperCase() });
    check("DT-AC-3", "the user's own email in capitals -> 200, stored lowercase (not \"taken\")",
      dt3.status === 200 && (await profile(A.token))?.email === A.email, `${dt3.status}`);
    const dt4 = await patch({ email: B.email.toUpperCase() });
    check("DT-AC-4", "another account's email, in different case -> 409, email unchanged",
      dt4.status === 409 && (await profile(A.token))?.email === A.email, `${dt4.status}`);
    check("DT-AC-5", "own + Delivered -> listed and details open",
      (await historyIds(A.token)).includes(aNew) && (await details(aNew)).status === 200);
    check("DT-AC-6", "own + not yet Delivered -> not listed, details 404",
      !(await historyIds(A.token)).includes(aActive) && (await details(aActive)).status === 404);
    check("DT-AC-7", "another user's + Delivered -> not listed, details 404",
      !(await historyIds(A.token)).includes(bOrder) && (await details(bOrder)).status === 404);
    const pinBefore = (await profile(A.token))?.addressLat;
    const dt8 = await patch({ addressLng: -75.7 });
    check("DT-AC-8", "pin with only one coordinate -> 400, pin unchanged",
      dt8.status === 400 && (await profile(A.token))?.addressLat === pinBefore, `${dt8.status}`);

    // ------------------------------------------------------------------------------------------------
    console.log("\n4. State transition (FR6, FR32, FR36)");
    const t1 = (await patch({ notifyOptIn: true })).status === 200 && (await profile(A.token))?.notifyOptIn === true;
    const t2 = (await patch({ notifyOptIn: false })).status === 200 && (await profile(A.token))?.notifyOptIn === false;
    const t3 = (await patch({ notifyOptIn: true })).status === 200 && (await profile(A.token))?.notifyOptIn === true;
    check("ST-AC-1", "notifications off -> on -> off -> on, each change kept", t1 && t2 && t3, `${t1} ${t2} ${t3}`);
    const newEmail = freshEmail();
    await patch({ email: newEmail });
    const loginNew = await call("POST", "/api/login", { body: { email: newEmail, password: A.password } });
    const loginOld = await call("POST", "/api/login", { body: { email: A.email, password: A.password } });
    check("ST-AC-2", "after an email change, login works with the new email and fails with the old one",
      loginNew.status === 200 && loginOld.status === 401, `new ${loginNew.status}, old ${loginOld.status}`);
    await db.execute("UPDATE orders SET status = 'Delivered' WHERE id = :id", { id: aActive });
    await db.commit();
    check("ST-AC-3", "an order moving from On the way to Delivered -> joins past orders, details open",
      (await historyIds(A.token)).includes(aActive) && (await details(aActive)).status === 200);

    // ------------------------------------------------------------------------------------------------
    console.log("\n5. Error guessing (FR6, FR33)");
    const eg1 = await patch({ name: "    " });
    check("EG-AC-1", "a name of only spaces -> 400", eg1.status === 400, `${eg1.status}`);
    const balanceBefore = (await profile(A.token))?.creditBalance;
    const eg2 = await patch({ name: "Ana Again", id: "TSTOTHER", creditBalance: 999999 });
    const after2 = await profile(A.token);
    check("EG-AC-2", "ID and balance sent alongside a valid name -> name saved, ID and balance untouched",
      eg2.status === 200 && after2?.name === "Ana Again" && after2?.id === A.id && after2?.creditBalance === balanceBefore,
      JSON.stringify(after2));
    const sql = "Robert'); DROP TABLE users;--";
    const eg3 = await patch({ name: sql });
    const usersStillThere = ((await db.execute("SELECT COUNT(*) FROM users")).rows as number[][])[0][0] > 0;
    check("EG-AC-3", "SQL text in the name -> stored as plain text, table intact",
      eg3.status === 200 && (await profile(A.token))?.name === sql && usersStillThere, `${eg3.status}`);
    check("EG-AC-4", `prices in the breakdown are the ones paid (${paid}), not today's menu price (${menuPrice})`,
      d5?.items[0]?.unitPrice === paid + 3 && d5.items[0].lineTotal === (paid + 3) * 2, JSON.stringify(d5?.items[0]));
    const eg5a = await details("abc");
    const eg5b = await details("1.5");
    check("EG-AC-5", 'order id "abc" or "1.5" -> 400', eg5a.status === 400 && eg5b.status === 400, `${eg5a.status} ${eg5b.status}`);
    const eg6 = await details(999999999);
    check("EG-AC-6", "an order id that does not exist -> 404", eg6.status === 404, `${eg6.status}`);
  } finally {
    await cleanup();
    await db.close();
  }

  console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total`);
}

main().catch((err) => {
  console.error("Test run failed:", err);
  process.exit(1);
});
