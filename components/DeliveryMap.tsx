"use client";

import { useEffect, useRef } from "react";
import type { Map as LeafletMap, Marker } from "leaflet";
import "leaflet/dist/leaflet.css";
import type { Point } from "@/lib/geo";

// The pin's look (placeholder): a drawn shape, so no marker image files are needed
const PIN_HTML =
  '<div style="width:24px;height:24px;border-radius:50% 50% 50% 0;background:#1f5130;' +
  'border:3px solid #fff;transform:rotate(-45deg);box-shadow:0 1px 4px rgba(0,0,0,.4)"></div>';

// FR1, FR6, FR28, FR33: a map with one pin, used for the address on Signup and Account, for the delivery
// point on Checkout, and (fixed) for a past order's delivery point. The pin starts at the given point;
// unless the map is fixed, dragging it or tapping the map moves it.
export function DeliveryMap({
  point,
  onChange,
  title = "Delivery point",
  fixed = false,
}: {
  point: Point;
  onChange?: (p: Point) => void;
  title?: string;
  fixed?: boolean;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<LeafletMap | null>(null);
  const markerRef = useRef<Marker | null>(null);
  const startRef = useRef(point);
  const titleRef = useRef(title);
  const fixedRef = useRef(fixed);
  const onChangeRef = useRef(onChange);

  // Always call the latest onChange without rebuilding the map
  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  // Leaflet needs the browser, so it is loaded here, after the page is on screen, and created once
  useEffect(() => {
    let cancelled = false;
    import("leaflet").then((L) => {
      if (cancelled || !containerRef.current || mapRef.current) return;
      const start = startRef.current;
      const map = L.map(containerRef.current).setView([start.lat, start.lng], 16);
      // Map tiles from OpenStreetMap, which requires this credit on the map
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: "&copy; OpenStreetMap contributors",
      }).addTo(map);
      const icon = L.divIcon({ className: "", html: PIN_HTML, iconSize: [24, 24], iconAnchor: [12, 24] });
      const marker = L.marker([start.lat, start.lng], { draggable: !fixedRef.current, icon, title: titleRef.current }).addTo(map);
      if (!fixedRef.current) {
        marker.on("dragend", () => {
          const p = marker.getLatLng();
          onChangeRef.current?.({ lat: p.lat, lng: p.lng });
        });
        map.on("click", (e) => {
          marker.setLatLng(e.latlng);
          onChangeRef.current?.({ lat: e.latlng.lat, lng: e.latlng.lng });
        });
      }
      mapRef.current = map;
      markerRef.current = marker;
    });
    return () => {
      cancelled = true;
      mapRef.current?.remove();
      mapRef.current = null;
      markerRef.current = null;
    };
  }, []);

  // When the page moves the point itself (e.g. "Use my current location"), move the pin and bring it into
  // view; a point that came from dragging is already where the pin is, so the map stays still
  useEffect(() => {
    const marker = markerRef.current;
    if (!marker) return;
    const at = marker.getLatLng();
    if (at.lat === point.lat && at.lng === point.lng) return;
    marker.setLatLng([point.lat, point.lng]);
    mapRef.current?.panTo([point.lat, point.lng]);
  }, [point.lat, point.lng]);

  return <div ref={containerRef} className={`${fixed ? "h-40" : "h-64"} w-full overflow-hidden rounded-lg border border-line`} />;
}
