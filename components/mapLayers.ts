import type { Map as LeafletMap } from "leaflet";

// Shared by every Leaflet map in the app (DeliveryMap and TrackingMap)

// The delivery pin's look: a drawn purple teardrop, so no marker image files are needed
export const PIN_HTML =
  '<div style="width:24px;height:24px;border-radius:50% 50% 50% 0;background:#702963;' +
  'border:3px solid #fff;transform:rotate(-45deg)"></div>';

// Map tiles from OpenStreetMap, which requires this credit on the map
export function addOsmTiles(L: typeof import("leaflet"), map: LeafletMap) {
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: "&copy; OpenStreetMap contributors",
  }).addTo(map);
}
