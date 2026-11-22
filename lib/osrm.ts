import { routeFromPoints, type Route } from "./simulation";
import type { Point } from "./geo";

// FR28: the free OSRM server run by FOSSGIS; OSRM_URL in .env.local can point elsewhere
const DEFAULT_OSRM_URL = "https://routing.openstreetmap.de/routed-car";
// The server's policy asks every app to identify itself, and allows one request per second at most
const USER_AGENT = "Foodie/0.1 (university course project, Pereira)";
const MIN_GAP_MS = 1500; // a margin above the 1 s rule, since network delays vary
const TIMEOUT_MS = 8000;

let lastRequestAt = 0;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// A coordinate pair from OSRM ([lng, lat]) that is a real point on Earth
const isLngLat = (c: unknown): c is [number, number] =>
  Array.isArray(c) && c.length >= 2 &&
  typeof c[0] === "number" && Number.isFinite(c[0]) && Math.abs(c[0]) <= 180 &&
  typeof c[1] === "number" && Number.isFinite(c[1]) && Math.abs(c[1]) <= 90;

// FR28: a road route through every waypoint, in order (the pickups, then the delivery point).
// NFR6, NFR7: if OSRM fails, is slow or answers nonsense, a straight-line route is returned instead.
export async function fetchRoute(waypoints: Point[]): Promise<Route> {
  const straight = routeFromPoints("straight", waypoints);
  if (waypoints.length < 2) return straight;

  const base = (process.env.OSRM_URL || DEFAULT_OSRM_URL).replace(/\/+$/, "");
  const coordinates = waypoints.map((p) => `${p.lng},${p.lat}`).join(";");
  const url = `${base}/route/v1/driving/${coordinates}?overview=full&geometries=geojson`;

  try {
    const wait = lastRequestAt + MIN_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastRequestAt = Date.now();

    const res = await fetch(url, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`OSRM answered ${res.status}`);
    const data = await res.json();
    const line = data?.routes?.[0]?.geometry?.coordinates;
    if (data?.code !== "Ok" || !Array.isArray(line) || line.length < 2 || !line.every(isLngLat)) {
      throw new Error(`OSRM gave no usable route (code ${String(data?.code)})`);
    }
    // The road route starts and ends on the nearest roads; the exact restaurant and pin are added at each end
    const road = (line as [number, number][]).map(([lng, lat]) => ({ lat, lng }));
    return routeFromPoints("osrm", [waypoints[0], ...road, waypoints[waypoints.length - 1]]);
  } catch (err) {
    console.warn(`OSRM unavailable, using a straight line instead (NFR7): ${(err as Error).message}`);
    return straight;
  }
}
