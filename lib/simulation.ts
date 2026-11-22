import {
  DRIVER_ASSIGNED_AFTER_MINUTES,
  MINUTES_PER_KM,
  ORDER_STATUSES,
  PREP_MINUTES,
  type OrderStatus,
} from "./constants";
import { haversineKm, type Point } from "./geo";

// FR28: a delivery route, stored as JSON in orders.route
export interface Route {
  source: "osrm" | "straight"; // NFR7: "straight" when OSRM was unavailable
  distanceKm: number;
  points: [number, number][]; // [lat, lng], from the first pickup to the delivery point
}

// Rounds away floating-point noise before rounding up, so 6.0000000001 minutes stays 6
const ceilClean = (n: number) => Math.ceil(Math.round(n * 1e6) / 1e6);
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

// FR28: a route through the given points; its length is the sum of its straight segments
export function routeFromPoints(source: Route["source"], points: Point[]): Route {
  const rounded = points.map((p): [number, number] => [Math.round(p.lat * 1e6) / 1e6, Math.round(p.lng * 1e6) / 1e6]);
  let km = 0;
  for (let i = 1; i < rounded.length; i++) {
    km += haversineKm({ lat: rounded[i - 1][0], lng: rounded[i - 1][1] }, { lat: rounded[i][0], lng: rounded[i][1] });
  }
  return { source, distanceKm: Math.round(km * 1000) / 1000, points: rounded };
}

// FR28: a stored route, or null if the text is missing or not a route
export function parseRoute(text: string | null): Route | null {
  if (!text) return null;
  try {
    const data = JSON.parse(text);
    // A point must be [lat, lng] on Earth; anything else would be refused by Oracle on every tick
    const validPoint = (p: unknown) =>
      Array.isArray(p) && p.length === 2 &&
      typeof p[0] === "number" && Number.isFinite(p[0]) && Math.abs(p[0]) <= 90 &&
      typeof p[1] === "number" && Number.isFinite(p[1]) && Math.abs(p[1]) <= 180;
    if (
      (data?.source !== "osrm" && data?.source !== "straight") ||
      typeof data.distanceKm !== "number" || !Number.isFinite(data.distanceKm) || data.distanceKm < 0 ||
      !Array.isArray(data.points) || data.points.length === 0 || !data.points.every(validPoint)
    ) {
      return null;
    }
    return { source: data.source, distanceKm: data.distanceKm, points: data.points };
  } catch {
    return null;
  }
}

// FR29: the point a given distance along the route (clamped to its start and end)
export function pointAlong(route: Route, km: number): Point {
  const pts = route.points;
  let remaining = Math.max(0, km);
  for (let i = 1; i < pts.length; i++) {
    const a = { lat: pts[i - 1][0], lng: pts[i - 1][1] };
    const b = { lat: pts[i][0], lng: pts[i][1] };
    const segment = haversineKm(a, b);
    if (remaining <= segment) {
      const t = segment === 0 ? 0 : remaining / segment;
      return { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
    }
    remaining -= segment;
  }
  const last = pts[pts.length - 1];
  return { lat: last[0], lng: last[1] };
}

// FR29: how far along the route the driver has travelled, in km
function travelledKm(route: Route, elapsedMinutes: number): number {
  return clamp((elapsedMinutes - PREP_MINUTES) / MINUTES_PER_KM, 0, route.distanceKm);
}

// FR26: the status an order should have reached after this many simulated minutes
export function targetStatus(elapsedMinutes: number, routeKm: number): OrderStatus {
  if (elapsedMinutes < DRIVER_ASSIGNED_AFTER_MINUTES) return "Placed";
  if (elapsedMinutes < PREP_MINUTES) return "Driver Assigned";
  if (elapsedMinutes < PREP_MINUTES + routeKm * MINUTES_PER_KM) return "On the way";
  return "Delivered";
}

// FR26: at most one step forward, never backwards, so no status (or its notification) is ever skipped
export function nextStatus(current: OrderStatus, target: OrderStatus): OrderStatus {
  const from = ORDER_STATUSES.indexOf(current);
  const to = ORDER_STATUSES.indexOf(target);
  return to > from ? ORDER_STATUSES[from + 1] : current;
}

// FR29: where the driver is for a status: none yet, waiting at the first pickup, on the road, or arrived
export function driverPosition(status: OrderStatus, route: Route, elapsedMinutes: number): Point | null {
  if (status === "Placed") return null;
  if (status === "Driver Assigned") return { lat: route.points[0][0], lng: route.points[0][1] };
  if (status === "On the way") return pointAlong(route, travelledKm(route, elapsedMinutes));
  const last = route.points[route.points.length - 1];
  return { lat: last[0], lng: last[1] };
}

// FR30: minutes left, recalculated from the remaining route distance (null until the route exists)
export function etaMinutes(status: OrderStatus, route: Route | null, elapsedMinutes: number): number | null {
  if (status === "Delivered") return 0;
  if (!route) return null;
  if (status === "On the way") return ceilClean((route.distanceKm - travelledKm(route, elapsedMinutes)) * MINUTES_PER_KM);
  return ceilClean(Math.max(0, PREP_MINUTES - elapsedMinutes) + route.distanceKm * MINUTES_PER_KM);
}
