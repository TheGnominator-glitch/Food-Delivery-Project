import { planDelivery, toStoredPrecision, type Point } from "./geo";
import { fetchRoute } from "./osrm";
import { driverPosition, nextStatus, routeFromPoints, targetStatus } from "./simulation";
import { getOrderStops, listUnfinishedOrders, saveProgress, saveRoute } from "./trackingRepository";
import type { OrderStatus } from "./constants";

// The speed of the simulation: 1 is real time, 10 plays an order out ten times faster (a time-lapse).
// Read from SIMULATION_SPEED in .env.local by both the timer and the website, so their clocks agree.
export function simulationSpeed(): number {
  const raw = process.env.SIMULATION_SPEED;
  if (raw === undefined || raw.trim() === "") return 1;
  const speed = Number(raw);
  if (!Number.isFinite(speed) || speed <= 0 || speed > 100) {
    throw new Error("SIMULATION_SPEED must be a number above 0 and at most 100");
  }
  return speed;
}

// What one tick did, for the timer's log and for the tests
export interface TickReport {
  routes: { orderId: number; source: "osrm" | "straight"; distanceKm: number }[];
  changes: { orderId: number; from: OrderStatus; to: OrderStatus }[];
  moved: number;
  errors: { orderId: number; message: string }[];
}

// Two driver positions are the same when they match at the 6 decimals Oracle stores
function samePoint(a: Point | null, b: Point | null): boolean {
  if (a === null || b === null) return a === b;
  const [x, y] = [toStoredPrecision(a), toStoredPrecision(b)];
  return x.lat === y.lat && x.lng === y.lng;
}

// FR26-FR29: one tick of the timer. For every unfinished order: calculate its route if it has none,
// then move it at most one status forward and move the driver. One order failing never stops the others.
export async function runTick(speed: number): Promise<TickReport> {
  const report: TickReport = { routes: [], changes: [], moved: 0, errors: [] };
  for (const order of await listUnfinishedOrders()) {
    try {
      // FR28: the route, through every pickup (farthest first, as at checkout), to the delivery point.
      // A stored route that cannot be read is replaced by a straight line in memory, never re-requested,
      // so a bad row can never make the timer call OSRM on every tick.
      let route = order.route;
      if (!route) {
        const plan = planDelivery(await getOrderStops(order.id), order.deliveryPoint);
        const waypoints = [...plan.pickups, order.deliveryPoint];
        if (order.routeStored) {
          route = routeFromPoints("straight", waypoints);
        } else {
          route = await fetchRoute(waypoints);
          await saveRoute(order.id, route);
          report.routes.push({ orderId: order.id, source: route.source, distanceKm: route.distanceKm });
        }
      }

      // FR26, FR29: where the order should be by now, one status at a time
      const elapsed = order.elapsedMinutes * speed;
      const next = nextStatus(order.status, targetStatus(elapsed, route.distanceKm));
      const driver = driverPosition(next, route, elapsed);
      if (next === order.status && samePoint(driver, order.driver)) continue;

      if (await saveProgress(order, next, driver)) {
        if (next !== order.status) report.changes.push({ orderId: order.id, from: order.status, to: next });
        else report.moved++;
      }
    } catch (err) {
      report.errors.push({ orderId: order.id, message: (err as Error).message });
    }
  }
  return report;
}
