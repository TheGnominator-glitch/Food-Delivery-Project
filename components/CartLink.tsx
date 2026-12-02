"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { CART_CHANGED_EVENT } from "@/lib/constants";

// FR16: where the cart link is hidden: logged-out pages, the cart itself, and Account
function isHidden(path: string): boolean {
  return path === "/" || path === "/login" || path === "/cart" || path.startsWith("/account");
}

// FR16: the "Cart (n)" link in the top bar, shown on every other page while logged in
export function CartLink() {
  const pathname = usePathname();
  const hidden = isHidden(pathname);
  const [count, setCount] = useState<number | null>(null);

  // Reload the count on every page change, and whenever a page announces a cart change
  useEffect(() => {
    if (hidden) return;
    let cancelled = false;
    const load = () => {
      fetch("/api/cart")
        .then(async (res) => {
          const data = res.ok ? await res.json() : null;
          // null: not logged in
          if (!cancelled) setCount(data ? data.itemCount : null);
        })
        .catch(() => {});
    };
    load();
    window.addEventListener(CART_CHANGED_EVENT, load);
    return () => {
      cancelled = true;
      window.removeEventListener(CART_CHANGED_EVENT, load);
    };
  }, [hidden, pathname]);

  if (hidden || count === null) return null;
  return (
    <Link href="/cart" className="btn px-3 py-1.5 text-sm">
      Cart ({count})
    </Link>
  );
}
