"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";

// FR31: where the banner is hidden: logged-out pages, Account, and the Tracking page it links to
function isHidden(path: string): boolean {
  return path === "/" || path === "/login" || path === "/orders" || path.startsWith("/account");
}

// FR31: the active-order banner. Checked on every page load (system flow): any order not yet Delivered
// shows the banner with a link to the Order Tracking page; otherwise it is hidden.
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
    <>
      {/* Empty space at the end of the page, so the banner never covers the page's last lines or buttons */}
      <div aria-hidden="true" className="h-20" />
      <Link
        href="/orders"
        className="fixed inset-x-4 bottom-4 z-10 mx-auto block max-w-md bg-ink px-4 py-3 text-center text-sm font-semibold text-white"
      >
        Your order: {status}. Track it
      </Link>
    </>
  );
}
