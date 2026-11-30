"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Logo } from "@/components/Logo";
import { CartLink } from "@/components/CartLink";

// Where the bar is hidden: the Load page, and Login, which has its own large logo (decision)
function isHidden(path: string): boolean {
  return path === "/" || path === "/login";
}

// The top bar on every other page: the logo (a link to Home) and the cart link (FR16). It sticks to the top
// while scrolling, so the cart stays reachable from anywhere on the page.
export function TopBar() {
  const pathname = usePathname();
  if (isHidden(pathname)) return null;
  return (
    // Same side padding and width as the pages, so the logo lines up with the page content below it
    <header className="sticky top-0 z-10 border-b border-rule bg-white px-6">
      <div className="mx-auto flex h-14 max-w-md items-center justify-between">
        <Link href="/home" aria-label="foodie, Home" className="text-[1.75rem] leading-none">
          <Logo />
        </Link>
        <CartLink />
      </div>
    </header>
  );
}
