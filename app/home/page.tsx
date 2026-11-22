"use client";

import Link from "next/link";
import { useRequireUser } from "@/hooks/useRequireUser";

const buttonClass =
  "mt-3 block rounded-lg bg-leaf px-4 py-3 text-center font-semibold text-white outline-none hover:bg-leaf/90 focus-visible:ring-4 focus-visible:ring-mango/50";

// Home (placeholder look): greets the user and shows the Restaurants, Account and Orders buttons (system flow line 5)
export default function HomePage() {
  // FR5: requires a logged-in user
  const user = useRequireUser();

  if (!user) {
    return (
      <main className="grid min-h-dvh place-items-center">
        <p className="text-ink/70">Loading…</p>
      </main>
    );
  }

  const firstName = user.name.trim().split(/\s+/)[0];
  const credits = `${user.creditBalance} ${user.creditBalance === 1 ? "credit" : "credits"}`;

  return (
    <main className="min-h-dvh px-6 py-12 sm:py-20">
      <div className="mx-auto max-w-md">
        <p className="text-2xl font-extrabold tracking-tight text-leaf">foodie</p>
        <h1 className="mt-10 text-3xl font-bold text-ink">Hi, {firstName}</h1>
        <p className="mt-2 text-ink/70">You have {credits}.</p>

        <div className="mt-5">
          {/* Restaurants button (system flow line 5): loads the Restaurant Discovery page */}
          <Link href="/restaurants" className={buttonClass}>
            Restaurants
          </Link>

          {/* Account button (system flow line 12): loads the Account page with the user's profile */}
          <Link href="/account" className={buttonClass}>
            Account
          </Link>

          {/* Orders button (system flow line 14): loads the Order Tracking page */}
          <Link href="/orders" className={buttonClass}>
            Orders
          </Link>
        </div>
      </div>
    </main>
  );
}
