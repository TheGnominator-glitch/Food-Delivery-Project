"use client";

import { useEffect, useState } from "react";
import { DeliveryMap } from "@/components/DeliveryMap";
import { DEFAULT_DELIVERY_POINT } from "@/lib/constants";
import { isInServiceArea, OUTSIDE_SERVICE_AREA, type Point } from "@/lib/geo";

// Why the pin starts where it does, when there is no saved point: still asking the browser, its location,
// no location at all, or a location outside the service area
type Start = "locating" | "device" | "none" | "outside";

// The hint above the map, for each way the pin can start
const HINT: Record<Start, string> = {
  locating: "Drag the pin, or tap the map, to exactly where we should deliver. Checkout starts here.",
  device: "Drag the pin, or tap the map, to exactly where we should deliver. Checkout starts here.",
  none: "We could not get your location. Drag the pin, or tap the map, to where we should deliver.",
  outside:
    "You seem to be outside our delivery area, so the pin starts at Plaza de Bolívar. Drag it, or tap the map, to your address in Pereira.",
};

// FR1, FR6, FR28: the address, which is a pin on a map (Signup and Account; schema change 007).
// With no saved point it starts at the browser's location, or at the city center if there is none (or it is
// outside the service area); then `guessed` stays true until the user moves the pin, so the form can ask them to.
export function AddressPin({
  point,
  onChange,
}: {
  point: Point | null;
  onChange: (p: Point, guessed: boolean) => void;
}) {
  const [start, setStart] = useState<Start>(point === null ? "locating" : "device");

  // Only asks the browser for a location when there is no saved point to show
  useEffect(() => {
    if (point !== null) return;
    const fallback = (why: Start) => {
      setStart(why);
      onChange(DEFAULT_DELIVERY_POINT, true);
    };
    if (!("geolocation" in navigator)) {
      setTimeout(() => fallback("none"), 0);
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const here = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        if (!isInServiceArea(here)) return fallback("outside");
        setStart("device");
        onChange(here, false);
      },
      () => fallback("none"),
      { enableHighAccuracy: true, timeout: 10000 }
    );
    // Runs once: later changes come from the map itself
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="block">
      <span className="block text-sm font-medium text-ink">Delivery address</span>
      <span className="mt-1 block text-sm text-ink/70">{HINT[start]}</span>
      <div className="mt-2">
        {point ? (
          <DeliveryMap point={point} onChange={(p) => onChange(p, false)} title="Address location" />
        ) : (
          <div className="grid h-64 place-items-center border border-line text-sm text-ink/70">
            {start === "locating" ? "Finding your location…" : ""}
          </div>
        )}
      </div>
      {/* FR28: said as soon as the pin leaves the service area; the form is refused there too */}
      {point && !isInServiceArea(point) && (
        <p role="alert" className="mt-2 text-sm text-danger">
          {OUTSIDE_SERVICE_AREA}
        </p>
      )}
    </div>
  );
}
