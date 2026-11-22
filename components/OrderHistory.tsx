"use client";

import { useEffect, useState } from "react";
import { DeliveryMap } from "@/components/DeliveryMap";

// FR32: one past order, as returned by /api/orders/history
interface HistoryEntry {
  id: number;
  date: string;
  total: number;
  restaurants: string[];
}

// FR33: the breakdown, as returned by /api/orders/history/[id]
interface OrderDetails {
  id: number;
  date: string;
  deliveryPoint: { lat: number; lng: number };
  subtotal: number;
  deliveryCost: number;
  total: number;
  items: {
    name: string;
    restaurant: string;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
    customizations: string[];
    extras: { name: string; price: number }[];
  }[];
}

// Prices are in credits: "1 credit", "2 credits"
const credits = (n: number) => `${n} ${n === 1 ? "credit" : "credits"}`;

// FR32, FR33: the list of delivered orders, each opening its details in place.
// Shared by the Account page and the Order Tracking page (decision: one history, two entry points).
export function OrderHistory() {
  // undefined while loading
  const [orders, setOrders] = useState<HistoryEntry[] | undefined>(undefined);
  const [error, setError] = useState("");
  const [openId, setOpenId] = useState<number | null>(null);
  // Details already fetched, so opening an order a second time needs no new request
  const [details, setDetails] = useState<Record<number, OrderDetails>>({});
  const [detailError, setDetailError] = useState("");

  // FR32 (system flow): fetch the delivered orders when the section loads
  useEffect(() => {
    fetch("/api/orders/history")
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error);
        setOrders(data.orders);
      })
      .catch(() => setError("Could not load your past orders. Try again."));
  }, []);

  // FR33 (system flow): "View details" fetches the full breakdown the first time, then toggles it
  async function toggle(id: number) {
    setDetailError("");
    if (openId === id) {
      setOpenId(null);
      return;
    }
    setOpenId(id);
    if (details[id]) return;
    try {
      const res = await fetch(`/api/orders/history/${id}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error);
      setDetails((d) => ({ ...d, [id]: data.order }));
    } catch {
      setDetailError("Could not load this order. Try again.");
    }
  }

  if (error) {
    return (
      <p role="alert" className="mt-4 text-danger">
        {error}
      </p>
    );
  }
  if (orders === undefined) return <p className="mt-4 text-ink/70">Loading…</p>;
  if (orders.length === 0) return <p className="mt-4 text-ink/70">No past orders yet.</p>;

  return (
    <ul className="mt-4 divide-y divide-mist border-y border-mist">
      {orders.map((order) => {
        const open = openId === order.id;
        const detail = details[order.id];
        return (
          <li key={order.id} className="py-3">
            {/* FR32: date, restaurants and total for each order */}
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-semibold text-ink">{order.restaurants.join(", ")}</p>
                <p className="text-sm text-ink/70">
                  {order.date} · {credits(order.total)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => toggle(order.id)}
                aria-expanded={open}
                aria-controls={`order-${order.id}`}
                className="shrink-0 rounded-lg border border-line px-3 py-1.5 text-sm font-medium text-ink outline-none hover:bg-mist focus-visible:ring-4 focus-visible:ring-mango/50"
              >
                {open ? "Hide details" : "View details"}
              </button>
            </div>

            {open && (
              <div id={`order-${order.id}`} className="mt-3 rounded-lg bg-mist/60 p-3 text-sm text-ink">
                {!detail && !detailError && <p className="text-ink/70">Loading…</p>}
                {!detail && detailError && (
                  <p role="alert" className="text-danger">
                    {detailError}
                  </p>
                )}
                {detail && (
                  <>
                    {/* FR33: every item with its restaurant, customizations, extras and the prices paid */}
                    <ul className="space-y-2">
                      {detail.items.map((item, i) => (
                        <li key={i}>
                          <p className="flex justify-between gap-3">
                            <span>
                              {item.quantity} × {item.name}{" "}
                              <span className="text-ink/60">({item.restaurant})</span>
                            </span>
                            <span>{credits(item.lineTotal)}</span>
                          </p>
                          {item.customizations.length > 0 && (
                            <p className="text-ink/70">{item.customizations.join(", ")}</p>
                          )}
                          {item.extras.length > 0 && (
                            <p className="text-ink/70">
                              {item.extras.map((e) => `${e.name} (+${credits(e.price)})`).join(", ")}
                            </p>
                          )}
                          {item.quantity > 1 && <p className="text-ink/60">{credits(item.unitPrice)} each</p>}
                        </li>
                      ))}
                    </ul>
                    {/* FR33: subtotal, delivery cost, total, date, and the address (the delivery point) */}
                    <dl className="mt-3 space-y-1 border-t border-line pt-3">
                      <div className="flex justify-between">
                        <dt>Subtotal</dt>
                        <dd>{credits(detail.subtotal)}</dd>
                      </div>
                      <div className="flex justify-between">
                        <dt>Delivery</dt>
                        <dd>{credits(detail.deliveryCost)}</dd>
                      </div>
                      <div className="flex justify-between font-semibold">
                        <dt>Total</dt>
                        <dd>{credits(detail.total)}</dd>
                      </div>
                    </dl>
                    <p className="mt-3 text-ink/70">Ordered {detail.date}, delivered here:</p>
                    <div className="mt-2">
                      <DeliveryMap point={detail.deliveryPoint} fixed />
                    </div>
                  </>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
