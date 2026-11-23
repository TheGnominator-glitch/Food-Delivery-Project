"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRequireUser } from "@/hooks/useRequireUser";
import { TrackingMap } from "@/components/TrackingMap";
import { OrderHistory } from "@/components/OrderHistory";
import { ORDER_STATUSES, TRACKING_POLL_MS, type OrderStatus } from "@/lib/constants";
import type { Point, Stop } from "@/lib/geo";
import { LoadingScreen } from "@/components/LoadingScreen";
import { formatCredits } from "@/lib/format";

// FR30: the order, as returned by /api/orders/tracking
interface Tracking {
  id: number;
  status: OrderStatus;
  total: number;
  deliveryPoint: Point;
  driver: Point | null;
  etaMinutes: number | null;
  hasRoute: boolean;
  route: { source: "osrm" | "straight"; points: [number, number][] } | null;
  restaurants: Stop[];
  items: { name: string; quantity: number; customizations: string[]; extras: string[] }[];
}

// FR30: what the ETA line says for each status
function etaText(order: Tracking): string {
  if (order.status === "Delivered") return "Delivered. Enjoy your meal!";
  if (order.etaMinutes === null) return "Working out the route…";
  return `Arriving in about ${order.etaMinutes} min`;
}

// Order Tracking page (placeholder look): FR26, FR28-FR30, NFR2
export default function OrdersPage() {
  // FR5: requires a logged-in user
  const user = useRequireUser();
  // undefined while loading, null when there is no active order
  const [order, setOrder] = useState<Tracking | null | undefined>(undefined);
  const [error, setError] = useState("");

  // FR30 (system flow): on page load, fetch the active order with its full route
  useEffect(() => {
    fetch("/api/orders/tracking?route=1")
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error);
        setOrder(data.order);
      })
      .catch(() => setError("Could not load your order. Try again."));
  }, []);

  // NFR2: every few seconds, re-fetch the status and the driver's position, until the order is Delivered.
  // The full route is only requested until the page has it.
  const orderId = order?.id;
  const delivered = order?.status === "Delivered";
  const needsRoute = order ? order.route === null : false;
  useEffect(() => {
    if (orderId === undefined || delivered) return;
    const timer = setInterval(() => {
      fetch(`/api/orders/tracking?orderId=${orderId}${needsRoute ? "&route=1" : ""}`)
        .then(async (res) => {
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error);
          setOrder((prev) => ({ ...data.order, route: data.order.route ?? prev?.route ?? null }));
          setError("");
        })
        .catch(() => setError("Lost contact with your order. Retrying…"));
    }, TRACKING_POLL_MS);
    return () => clearInterval(timer);
  }, [orderId, delivered, needsRoute]);

  if (!user || (order === undefined && !error)) {
    return <LoadingScreen />;
  }

  const step = order ? ORDER_STATUSES.indexOf(order.status) : -1;

  return (
    <main className="min-h-dvh px-6 py-12 sm:py-20">
      <div className="mx-auto max-w-md">
        <Link href="/home" className="text-sm text-ink/70 underline">
          Back to home
        </Link>
        <h1 className="mt-6 text-3xl font-bold text-ink">Your order</h1>

        {error && (
          <p role="alert" className="mt-4 text-danger">
            {error}
          </p>
        )}

        {order === null && (
          <p className="mt-6 text-ink/70">
            You have no order in progress.{" "}
            <Link href="/restaurants" className="underline">
              Find something to eat
            </Link>
          </p>
        )}

        {order && (
          <>
            {/* FR26, FR30: status progress (Placed / Driver Assigned / On the way / Delivered) */}
            <ol className="mt-6 grid grid-cols-4 gap-2 text-center text-xs">
              {ORDER_STATUSES.map((s, i) => (
                <li
                  key={s}
                  aria-current={i === step ? "step" : undefined}
                  className={`rounded-lg px-1 py-2 ${i <= step ? "bg-leaf text-white" : "bg-mist text-ink/60"} ${
                    i === step ? "font-semibold" : ""
                  }`}
                >
                  {s}
                </li>
              ))}
            </ol>

            {/* FR30: the ETA, recalculated from the remaining route distance */}
            <p className="mt-4 text-lg font-semibold text-ink" aria-live="polite">
              {etaText(order)}
            </p>

            {/* FR28-FR30: restaurants, delivery point, route and the moving driver */}
            <div className="mt-4">
              <TrackingMap
                restaurants={order.restaurants}
                deliveryPoint={order.deliveryPoint}
                driver={order.driver}
                route={order.route}
              />
            </div>
            <p className="mt-2 text-sm text-ink/70">
              Picking up from {order.restaurants.map((r) => r.name).join(", then ")}, then delivering to the
              pin on the map.
            </p>

            {/* FR30 (system flow): the order's items */}
            <ul className="mt-6 divide-y divide-mist border-y border-mist">
              {order.items.map((item, i) => (
                <li key={i} className="py-3 text-ink">
                  {item.quantity} × {item.name}
                  {(item.customizations.length > 0 || item.extras.length > 0) && (
                    <span className="block text-sm text-ink/70">
                      {[...item.customizations, ...item.extras].join(", ")}
                    </span>
                  )}
                </li>
              ))}
            </ul>
            <p className="mt-4 flex justify-between font-semibold text-ink">
              <span>Total paid</span>
              <span>{formatCredits(order.total)}</span>
            </p>
          </>
        )}

        {/* FR32, FR33 (system flow line 14: "fetches order history and current active order"): the same history as
            Account. The key reloads it the moment the order being followed is delivered, so it appears there at once. */}
        <h2 className="mt-10 text-xl font-bold text-ink">Past orders</h2>
        <OrderHistory key={delivered ? "after-delivery" : "before-delivery"} />
      </div>
    </main>
  );
}
