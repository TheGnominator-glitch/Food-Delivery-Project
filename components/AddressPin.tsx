"use client";

import { useEffect, useState } from "react";
import { DeliveryMap } from "@/components/DeliveryMap";
import { DEFAULT_DELIVERY_POINT } from "@/lib/constants";
import type { Point } from "@/lib/geo";

// FR1, FR6, FR28: the address, which is a pin on a map (Signup and Account; schema change 007).
// With no saved point it starts at the browser's location, or at the city center if there is none; in that
// last case `guessed` stays true until the user moves the pin, so the form can ask them to place it.
export function AddressPin({
  point,
  onChange,
}: {
  point: Point | null;
  onChange: (p: Point, guessed: boolean) => void;
}) {
  const [locating, setLocating] = useState(point === null);
  const [noLocation, setNoLocation] = useState(false);

  // Only asks the browser for a location when there is no saved point to show
  useEffect(() => {
    if (point !== null) return;
    const fallback = () => {
      setNoLocation(true);
      setLocating(false);
      onChange(DEFAULT_DELIVERY_POINT, true);
    };
    if (!("geolocation" in navigator)) {
      setTimeout(fallback, 0);
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        onChange({ lat: pos.coords.latitude, lng: pos.coords.longitude }, false);
      },
      fallback,
      { enableHighAccuracy: true, timeout: 10000 }
    );
    // Runs once: later changes come from the map itself
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="block">
      <span className="block text-sm font-medium text-ink">Delivery address</span>
      <span className="mt-1 block text-sm text-ink/70">
        {noLocation
          ? "We could not get your location. Drag the pin, or tap the map, to where we should deliver."
          : "Drag the pin, or tap the map, to exactly where we should deliver. Checkout starts here."}
      </span>
      <div className="mt-2">
        {point ? (
          <DeliveryMap point={point} onChange={(p) => onChange(p, false)} title="Address location" />
        ) : (
          <div className="grid h-64 place-items-center rounded-lg border border-line text-sm text-ink/70">
            {locating ? "Finding your location…" : ""}
          </div>
        )}
      </div>
    </div>
  );
}
