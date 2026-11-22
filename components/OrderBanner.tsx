"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";

// FR31: where the banner is hidden: logged-out pages, Account, and the Tracking page it links to
function isHidden(path: string): boolean {
  return path === "/" || path === "/login" || path === "/orders" || path.startsWith("/account");
}

// FR31: the active-order banner (placeholder look). Checked on every page load (system flow): any order
// not yet Delivered shows the banner with a link to the Order Tracking page; otherwise it is hidden.
export function OrderBanner() {
  const pathname = usePathname();
  const hidden = isHidden(pathname);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    if (hidden) return;
    let cancelled = false;
    fetch("/api/orders/active")
      .then(async (res) => {
        const data = res.ok ? await res.json() : null;
        if (!cancelled) setStatus(data?.order ? data.order.status : null); // null: none, or not logged in
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [hidden, pathname]);

  if (hidden || status === null) return null;
  return (
    <Link
      href="/orders"
      className="fixed inset-x-4 bottom-4 z-10 mx-auto block max-w-md rounded-lg bg-ink px-4 py-3 text-center text-sm font-semibold text-white shadow outline-none focus-visible:ring-4 focus-visible:ring-mango/50"
    >
      Your order: {status}. Track it
    </Link>
  );
}
