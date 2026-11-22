import { getConnection } from "./db";
import type { Point } from "./geo";

// Dates are formatted by Oracle, from its own clock, so no time-zone conversion can shift them
const DATE_TEXT = `TO_CHAR(created_at, 'YYYY-MM-DD HH24:MI')`;

// FR32: one past order in the list
export interface HistoryEntry {
  id: number;
  date: string;
  total: number;
  restaurants: string[];
}

// FR32 (system flow: "fetches orders with Delivered status"): the user's delivered orders, newest first
export async function getOrderHistory(userId: string): Promise<HistoryEntry[]> {
  const connection = await getConnection();
  try {
    const orderResult = await connection.execute(
      `SELECT id, ${DATE_TEXT}, total FROM orders
       WHERE user_id = :userId AND status = 'Delivered'
       ORDER BY created_at DESC, id DESC`,
      { userId }
    );
    const orders = new Map<number, HistoryEntry>();
    for (const [id, date, total] of orderResult.rows as unknown[][]) {
      orders.set(Number(id), { id: Number(id), date: String(date), total: Number(total), restaurants: [] });
    }
    const restaurantResult = await connection.execute(
      `SELECT DISTINCT oi.order_id, r.name
       FROM order_item oi
       JOIN orders o ON o.id = oi.order_id
       JOIN menu_item mi ON mi.id = oi.menu_item_id
       JOIN restaurant r ON r.id = mi.restaurant_id
       WHERE o.user_id = :userId AND o.status = 'Delivered'
       ORDER BY r.name`,
      { userId }
    );
    for (const [orderId, name] of restaurantResult.rows as unknown[][]) {
      orders.get(Number(orderId))?.restaurants.push(String(name));
    }
    return [...orders.values()];
  } finally {
    await connection.close();
  }
}

// FR33: one item of a past order, at the prices paid
export interface DetailItem {
  name: string;
  restaurant: string;
  quantity: number;
  unitPrice: number; // the item's price paid + its extras' prices paid
  lineTotal: number; // unitPrice x quantity
  customizations: string[];
  extras: { name: string; price: number }[];
}

// FR33 (system flow: items, customizations, restaurants, subtotal/total, date and address), plus extras and cost.
// The address is the delivery point (schema change 007), shown on a small map.
export interface OrderDetails {
  id: number;
  date: string;
  deliveryPoint: Point;
  subtotal: number;
  deliveryCost: number;
  total: number;
  items: DetailItem[];
}

// FR33: the full breakdown of one of the user's delivered orders, or null if it is not theirs or not delivered.
// Prices come from the copies saved at checkout (schema change 004), so later menu changes never alter them.
export async function getOrderDetails(userId: string, orderId: number): Promise<OrderDetails | null> {
  const connection = await getConnection();
  try {
    const orderResult = await connection.execute(
      `SELECT id, ${DATE_TEXT}, delivery_lat, delivery_lng, subtotal, delivery_cost, total FROM orders
       WHERE id = :orderId AND user_id = :userId AND status = 'Delivered'`,
      { orderId, userId }
    );
    const row = (orderResult.rows as unknown[][])[0];
    if (!row) return null;
    const [id, date, lat, lng, subtotal, deliveryCost, total] = row;

    const items = new Map<number, DetailItem & { basePrice: number }>();
    const itemResult = await connection.execute(
      `SELECT oi.id, mi.name, r.name, oi.quantity, oi.price_at_order
       FROM order_item oi
       JOIN menu_item mi ON mi.id = oi.menu_item_id
       JOIN restaurant r ON r.id = mi.restaurant_id
       WHERE oi.order_id = :orderId
       ORDER BY r.name, oi.id`,
      { orderId }
    );
    for (const [itemId, name, restaurant, quantity, price] of itemResult.rows as unknown[][]) {
      items.set(Number(itemId), {
        name: String(name), restaurant: String(restaurant), quantity: Number(quantity),
        basePrice: Number(price), unitPrice: 0, lineTotal: 0, customizations: [], extras: [],
      });
    }
    const customizationResult = await connection.execute(
      `SELECT oic.order_item_id, cu.name
       FROM order_item_customization oic
       JOIN order_item oi ON oi.id = oic.order_item_id
       JOIN customization cu ON cu.id = oic.customization_id
       WHERE oi.order_id = :orderId ORDER BY cu.name`,
      { orderId }
    );
    for (const [itemId, name] of customizationResult.rows as unknown[][]) items.get(Number(itemId))?.customizations.push(String(name));
    const extraResult = await connection.execute(
      `SELECT oie.order_item_id, e.name, oie.price_at_order
       FROM order_item_extra oie
       JOIN order_item oi ON oi.id = oie.order_item_id
       JOIN extra e ON e.id = oie.extra_id
       WHERE oi.order_id = :orderId ORDER BY e.name`,
      { orderId }
    );
    for (const [itemId, name, price] of extraResult.rows as unknown[][]) {
      items.get(Number(itemId))?.extras.push({ name: String(name), price: Number(price) });
    }

    const lines: DetailItem[] = [];
    for (const { basePrice, ...item } of items.values()) {
      item.unitPrice = basePrice + item.extras.reduce((sum, e) => sum + e.price, 0);
      item.lineTotal = item.unitPrice * item.quantity;
      lines.push(item);
    }
    return {
      id: Number(id), date: String(date), deliveryPoint: { lat: Number(lat), lng: Number(lng) },
      subtotal: Number(subtotal), deliveryCost: Number(deliveryCost), total: Number(total), items: lines,
    };
  } finally {
    await connection.close();
  }
}
