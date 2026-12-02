"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

// FR5: the logged-in user, as returned by /api/me
export interface CurrentUser {
  id: string;
  name: string;
  email: string;
  phone: string;
  creditBalance: number;
  notifyOptIn: boolean;
  // FR34: the linked Discord account's username, or null if none is connected
  discordUsername: string | null;
  // FR1, FR28: the address, as a pin on the map; null only for accounts created before it was asked for
  addressLat: number | null;
  addressLng: number | null;
}

// FR5: for pages that need a login: returns the user, or redirects to /login without a valid session
export function useRequireUser(): CurrentUser | null {
  const router = useRouter();
  const [user, setUser] = useState<CurrentUser | null>(null);

  useEffect(() => {
    fetch("/api/me")
      .then(async (res) => {
        if (!res.ok) {
          router.replace("/login");
          return;
        }
        const data = await res.json();
        setUser(data.user);
      })
      .catch(() => router.replace("/login"));
  }, [router]);

  return user;
}
