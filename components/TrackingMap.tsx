"use client";

import { useEffect, useRef } from "react";
import type { LayerGroup, Map as LeafletMap, Marker, Polyline } from "leaflet";
import "leaflet/dist/leaflet.css";
import type { Point, Stop } from "@/lib/geo";
import { PIN_HTML, addOsmTiles } from "@/components/mapLayers";

// Marker looks: drawn shapes, so no marker image files are needed. Restaurants are mango squares and the
// driver a blue circle, so both stand apart from the purple delivery pin and route.
const RESTAURANT_HTML = '<div style="width:18px;height:18px;background:#f2b134;border:3px solid #fff"></div>';
const DRIVER_HTML = '<div style="width:20px;height:20px;border-radius:50%;background:#2563eb;border:3px solid #fff"></div>';

// The FOSSGIS routing server asks for credit and a "fix the map" link wherever its routes are shown
const ROUTE_CREDIT =
  'Route by <a href="https://project-osrm.org">OSRM</a> · <a href="https://www.openstreetmap.org/fixthemap">Fix the map</a>';

export interface TrackingMapProps {
  restaurants: Stop[];
  deliveryPoint: Point;
  driver: Point | null;
  route: { source: "osrm" | "straight"; points: [number, number][] } | null;
}

// FR30 (system flow): a Leaflet map with a marker for each restaurant, the delivery point,
// the route, and the driver, who moves whenever the page gets a new position
export function TrackingMap(props: TrackingMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const leafletRef = useRef<typeof import("leaflet") | null>(null);
  const mapRef = useRef<LeafletMap | null>(null);
  const routeRef = useRef<Polyline | null>(null);
  const driverRef = useRef<Marker | null>(null);
  const creditedRef = useRef(false);
  const latest = useRef(props);

  // Puts the latest route and driver on the map (also called once the map has loaded)
  function sync() {
    const L = leafletRef.current;
    const map = mapRef.current;
    if (!L || !map) return;
    const { route, driver } = latest.current;
    if (route && !routeRef.current) {
      routeRef.current = L.polyline(route.points, { color: "#702963", weight: 4, opacity: 0.7 }).addTo(map);
      if (route.source === "osrm" && !creditedRef.current) {
        map.attributionControl.addAttribution(ROUTE_CREDIT);
        creditedRef.current = true;
      }
    }
    if (driver && !driverRef.current) {
      const icon = L.divIcon({ className: "", html: DRIVER_HTML, iconSize: [20, 20], iconAnchor: [10, 10] });
      driverRef.current = L.marker([driver.lat, driver.lng], { icon, title: "Driver", zIndexOffset: 1000 }).addTo(map);
    } else if (driver && driverRef.current) {
      driverRef.current.setLatLng([driver.lat, driver.lng]);
    } else if (!driver && driverRef.current) {
      driverRef.current.remove();
      driverRef.current = null;
    }
  }

  // Leaflet needs the browser, so it is loaded here, after the page is on screen, and created once
  useEffect(() => {
    let cancelled = false;
    let fixed: LayerGroup | null = null;
    import("leaflet").then((L) => {
      if (cancelled || !containerRef.current || mapRef.current) return;
      const { restaurants, deliveryPoint } = latest.current;
      const map = L.map(containerRef.current);
      addOsmTiles(L, map);
      const pin = L.divIcon({ className: "", html: PIN_HTML, iconSize: [24, 24], iconAnchor: [12, 24] });
      const shop = L.divIcon({ className: "", html: RESTAURANT_HTML, iconSize: [18, 18], iconAnchor: [9, 9] });
      fixed = L.layerGroup([
        L.marker([deliveryPoint.lat, deliveryPoint.lng], { icon: pin, title: "Delivery point" }),
        ...restaurants.map((r) => L.marker([r.lat, r.lng], { icon: shop, title: r.name })),
      ]).addTo(map);
      const points: [number, number][] = [
        [deliveryPoint.lat, deliveryPoint.lng],
        ...restaurants.map((r): [number, number] => [r.lat, r.lng]),
      ];
      map.fitBounds(points, { padding: [40, 40], maxZoom: 16 });
      leafletRef.current = L;
      mapRef.current = map;
      sync();
    });
    return () => {
      cancelled = true;
      fixed?.remove();
      mapRef.current?.remove();
      mapRef.current = null;
      routeRef.current = null;
      driverRef.current = null;
      creditedRef.current = false;
    };
    // The map is built once; later changes arrive through the effect below
  }, []);

  // NFR2: every new position from the page moves the driver; the route is drawn once it exists
  useEffect(() => {
    latest.current = props;
    sync();
  });

  // isolate: Leaflet's layers use high z-indexes, so the map keeps them to itself and never covers the top bar or banner
  return <div ref={containerRef} className="isolate h-72 w-full overflow-hidden border border-line" />;
}
