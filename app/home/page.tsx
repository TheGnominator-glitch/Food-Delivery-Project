"use client";

import Link from "next/link";
import { useRequireUser } from "@/hooks/useRequireUser";
import { LoadingScreen } from "@/components/LoadingScreen";
import { firstName, formatCredits } from "@/lib/format";

const buttonClass = "btn mt-3 block px-4 py-3";

// Home: greets the user and shows the Restaurants, Account and Orders buttons (system flow line 5)
export default function HomePage() {
  // FR5: requires a logged-in user
  const user = useRequireUser();

  if (!user) {
    return <LoadingScreen />;
  }

  return (
    <main className="px-6 py-8 sm:py-12">
      <div className="mx-auto max-w-md">
        {/* The logo is in the top bar, so the page opens with the greeting */}
        <h1 className="text-3xl font-bold text-ink">Hi, {firstName(user.name)}</h1>
        <p className="mt-2 text-ink/70">You have {formatCredits(user.creditBalance)}.</p>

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
