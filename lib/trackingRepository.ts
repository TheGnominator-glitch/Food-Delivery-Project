import oracledb from "oracledb";
import { getConnection } from "./db";
import type { OrderStatus } from "./constants";
import type { Point, Stop } from "./geo";
import { parseRoute, type Route } from "./simulation";

// The route column is a CLOB; this reads it as plain text
const ROUTE_AS_TEXT = { fetchInfo: { ROUTE: { type: oracledb.STRING } } };

// FR26, FR27: a notification for each status the timer reaches (Placed is queued by checkout)
const NOTIFICATION_TYPES: Partial<Record<OrderStatus, string>> = {
  "Driver Assigned": "driver_assigned",
  "On the way": "on_the_way",
  Delivered: "delivered",
};

// FR31: the banner's question: does this user have an order that is not yet Delivered?
export async function getActiveOrderSummary(userId: string): Promise<{ id: number; status: OrderStatus } | null> {
  const connection = await getConnection();
  try {
    const result = await connection.execute(
      `SELECT id, status FROM orders
       WHERE user_id = :userId AND status <> 'Delivered'
       ORDER BY id DESC FETCH FIRST 1 ROWS ONLY`,
      { userId }
    );
    const row = (result.rows as unknown[][])[0];
    return row ? { id: Number(row[0]), status: row[1] as OrderStatus } : null;
  } finally {
    await connection.close();
  }
}

// FR28, FR30: the restaurants an order picks up from
export async function getOrderStops(orderId: number): Promise<Stop[]> {
  const connection = await getConnection();
  try {
    const result = await connection.execute(
      `SELECT DISTINCT r.id, r.name, r.latitude, r.longitude
       FROM order_item oi
       JOIN menu_item mi ON mi.id = oi.menu_item_id
       JOIN restaurant r ON r.id = mi.restaurant_id
       WHERE oi.order_id = :orderId
       ORDER BY r.name`,
      { orderId }
    );
    return (result.rows as unknown[][]).map(([id, name, lat, lng]) => ({
      id: Number(id), name: String(name), lat: Number(lat), lng: Number(lng),
    }));
  } finally {
    await connection.close();
  }
}

// FR30: one item of the order, with its choices
export interface TrackingItem {
  name: string;
  quantity: number;
  customizations: string[];
  extras: string[];
}

// FR30: everything the Order Tracking page loads (system flow: status, items, restaurants,
// delivery point, driver position and full route), plus the simulated clock for the ETA
export interface TrackingOrder {
  id: number;
  status: OrderStatus;
  total: number;
  deliveryPoint: Point;
  driver: Point | null;
  route: Route | null;
  elapsedMinutes: number; // real minutes since the order was placed, by Oracle's clock
  restaurants: Stop[];
  items: TrackingItem[];
}

// FR30: the user's active order, or one specific order of theirs; null if there is none
export async function getTrackingOrder(userId: string, orderId: number | null): Promise<TrackingOrder | null> {
  const connection = await getConnection();
  let order: TrackingOrder;
  try {
    const columns = `SELECT id, status, total, delivery_lat, delivery_lng,
                            driver_lat, driver_lng, route, (SYSDATE - created_at) * 1440 FROM orders`;
    const result = orderId === null
      ? await connection.execute(
          `${columns} WHERE user_id = :userId AND status <> 'Delivered' ORDER BY id DESC FETCH FIRST 1 ROWS ONLY`,
          { userId }, ROUTE_AS_TEXT)
      : await connection.execute(
          `${columns} WHERE id = :orderId AND user_id = :userId`,
          { orderId, userId }, ROUTE_AS_TEXT);
    const row = (result.rows as unknown[][])[0];
    if (!row) return null;
    const [id, status, total, dLat, dLng, drLat, drLng, route, elapsed] = row;
    order = {
      id: Number(id),
      status: status as OrderStatus,
      total: Number(total),
      deliveryPoint: { lat: Number(dLat), lng: Number(dLng) },
      driver: drLat === null || drLng === null ? null : { lat: Number(drLat), lng: Number(drLng) },
      route: parseRoute(route as string | null),
      elapsedMinutes: Number(elapsed),
      restaurants: [],
      items: [],
    };

    const items = new Map<number, TrackingItem>();
    const itemResult = await connection.execute(
      `SELECT oi.id, mi.name, oi.quantity
       FROM order_item oi JOIN menu_item mi ON mi.id = oi.menu_item_id
       WHERE oi.order_id = :id ORDER BY oi.id`,
      { id: order.id }
    );
    for (const [itemId, name, quantity] of itemResult.rows as unknown[][]) {
      items.set(Number(itemId), { name: String(name), quantity: Number(quantity), customizations: [], extras: [] });
    }
    const customizationResult = await connection.execute(
      `SELECT oic.order_item_id, cu.name
       FROM order_item_customization oic
       JOIN order_item oi ON oi.id = oic.order_item_id
       JOIN customization cu ON cu.id = oic.customization_id
       WHERE oi.order_id = :id ORDER BY cu.name`,
      { id: order.id }
    );
    for (const [itemId, name] of customizationResult.rows as unknown[][]) items.get(Number(itemId))?.customizations.push(String(name));
    const extraResult = await connection.execute(
      `SELECT oie.order_item_id, e.name
       FROM order_item_extra oie
       JOIN order_item oi ON oi.id = oie.order_item_id
       JOIN extra e ON e.id = oie.extra_id
       WHERE oi.order_id = :id ORDER BY e.name`,
      { id: order.id }
    );
    for (const [itemId, name] of extraResult.rows as unknown[][]) items.get(Number(itemId))?.extras.push(String(name));
    order.items = [...items.values()];
  } finally {
    await connection.close();
  }
  order.restaurants = await getOrderStops(order.id);
  return order;
}

// FR26: an order the timer still has to move on
export interface UnfinishedOrder {
  id: number;
  userId: string;
  status: OrderStatus;
  route: Route | null;
  routeStored: boolean; // true even if the stored text could not be read
  deliveryPoint: Point;
  driver: Point | null;
  optedIn: boolean;
  elapsedMinutes: number; // real minutes since the order was placed, by Oracle's clock
}

// FR26: every order that is not yet Delivered, oldest first
export async function listUnfinishedOrders(): Promise<UnfinishedOrder[]> {
  const connection = await getConnection();
  try {
    const result = await connection.execute(
      `SELECT o.id, o.user_id, o.status, o.route, o.delivery_lat, o.delivery_lng, o.driver_lat, o.driver_lng,
              u.notify_opt_in, (SYSDATE - o.created_at) * 1440
       FROM orders o JOIN users u ON u.id = o.user_id
       WHERE o.status <> 'Delivered'
       ORDER BY o.id`,
      {}, ROUTE_AS_TEXT
    );
    return (result.rows as unknown[][]).map(([id, userId, status, route, dLat, dLng, drLat, drLng, optIn, elapsed]) => ({
      id: Number(id),
      userId: String(userId),
      status: status as OrderStatus,
      route: parseRoute(route as string | null),
      routeStored: route !== null,
      deliveryPoint: { lat: Number(dLat), lng: Number(dLng) },
      driver: drLat === null || drLng === null ? null : { lat: Number(drLat), lng: Number(drLng) },
      optedIn: Number(optIn) === 1,
      elapsedMinutes: Number(elapsed),
    }));
  } finally {
    await connection.close();
  }
}

// FR28: store an order's route, unless another timer already stored one; false if it did
export async function saveRoute(orderId: number, route: Route): Promise<boolean> {
  const connection = await getConnection();
  try {
    const result = await connection.execute(
      `UPDATE orders SET route = :route WHERE id = :orderId AND route IS NULL`,
      { route: { val: JSON.stringify(route), type: oracledb.CLOB }, orderId },
      { autoCommit: true }
    );
    return result.rowsAffected === 1;
  } finally {
    await connection.close();
  }
}

// FR26, FR27, FR29: move an order to its next status and driver position in one transaction. It only
// applies if the order still has the status the timer read, so a second timer can never repeat a change.
// A notification is queued when the status changes and the user opted in (FR34, NFR9).
export async function saveProgress(
  order: Pick<UnfinishedOrder, "id" | "userId" | "status" | "optedIn">,
  next: OrderStatus,
  driver: Point | null
): Promise<boolean> {
  const connection = await getConnection();
  try {
    const result = await connection.execute(
      `UPDATE orders SET status = :newStatus, driver_lat = :lat, driver_lng = :lng
       WHERE id = :orderId AND status = :oldStatus`,
      {
        newStatus: next,
        lat: driver === null ? null : Math.round(driver.lat * 1e6) / 1e6,
        lng: driver === null ? null : Math.round(driver.lng * 1e6) / 1e6,
        orderId: order.id,
        oldStatus: order.status,
      }
    );
    if (result.rowsAffected !== 1) return false; // closing without commit changes nothing
    const type = NOTIFICATION_TYPES[next];
    if (next !== order.status && order.optedIn && type) {
      await connection.execute(
        `INSERT INTO notification_queue (user_id, message_type, order_id) VALUES (:userId, :messageType, :orderId)`,
        { userId: order.userId, messageType: type, orderId: order.id }
      );
    }
    await connection.commit();
    return true;
  } finally {
    await connection.close();
  }
}
