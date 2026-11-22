"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRequireUser, type CurrentUser } from "@/hooks/useRequireUser";
import { Field } from "@/components/Field";
import { OrderHistory } from "@/components/OrderHistory";
import { AddressPin } from "@/components/AddressPin";
import type { Point } from "@/lib/geo";
import { MAX_LENGTH } from "@/lib/accountRules";

// Prices are in credits: "1 credit", "2 credits"
const credits = (n: number) => `${n} ${n === 1 ? "credit" : "credits"}`;

// The text fields FR6 lets the user edit (the address is a pin on the map: schema change 007)
const EDITABLE = ["name", "email", "phone"] as const;
type Editable = (typeof EDITABLE)[number];

// FR34: what each ?discord= value, set by the Connect Discord round trip, tells the user
const DISCORD_RESULT: Record<string, { ok: boolean; text: string }> = {
  connected: { ok: true, text: "Discord connected. Your order updates will arrive there." },
  cancelled: { ok: false, text: "Discord was not connected." },
  error: { ok: false, text: "Could not connect Discord. Try again." },
  unavailable: { ok: false, text: "Discord notifications are not set up yet." },
};

// Account page (placeholder look): FR6, FR7, FR21, FR32-FR34, FR36
export default function AccountPage() {
  // FR5: requires a logged-in user; system flow line 12: the profile is fetched when the page loads
  const user = useRequireUser();
  if (!user) {
    return (
      <main className="grid min-h-dvh place-items-center">
        <p className="text-ink/70">Loading…</p>
      </main>
    );
  }
  return <AccountView initialUser={user} />;
}

function AccountView({ initialUser }: { initialUser: CurrentUser }) {
  const router = useRouter();
  // The profile as last saved in the database
  const [user, setUser] = useState(initialUser);
  // What the form currently shows
  const [draft, setDraft] = useState<Record<Editable, string>>({
    name: initialUser.name,
    email: initialUser.email,
    phone: initialUser.phone,
  });
  // FR6, FR28: the address (a pin) as saved, and as the map currently shows it (older accounts have none saved)
  const savedPin: Point | null =
    user.addressLat !== null && user.addressLng !== null ? { lat: user.addressLat, lng: user.addressLng } : null;
  const [draftPin, setDraftPin] = useState<Point | null>(savedPin);
  const [pinGuessed, setPinGuessed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  // While saving, the value being saved; null otherwise
  const [optInPending, setOptInPending] = useState<boolean | null>(null);
  const [optInError, setOptInError] = useState("");
  const [loggingOut, setLoggingOut] = useState(false);
  // FR34: the result of a Connect Discord round trip, read once from the address bar (this view only
  // renders in the browser, after the profile has loaded)
  const [discordResult] = useState(() => DISCORD_RESULT[new URLSearchParams(window.location.search).get("discord") ?? ""] ?? null);
  const [disconnecting, setDisconnecting] = useState(false);
  const [discordError, setDiscordError] = useState("");

  // Remove ?discord= from the address bar, so a reload does not show the message again
  useEffect(() => {
    if (window.location.search) window.history.replaceState(null, "", "/account");
  }, []);

  // FR6 (system flow line 54: "updated fields are sent to DB"): only the fields that differ from the saved profile
  const changed = EDITABLE.filter((key) => draft[key] !== user[key]);
  // The pin counts as changed when it moved; with nothing saved yet, any pin except the city-center guess counts
  const pinChanged =
    draftPin !== null &&
    (savedPin === null ? !pinGuessed : draftPin.lat !== savedPin.lat || draftPin.lng !== savedPin.lng);
  const changeCount = changed.length + (pinChanged ? 1 : 0);

  function edit(key: Editable, value: string) {
    setDraft((d) => ({ ...d, [key]: value }));
    setMessage(null);
  }

  // FR6: save the changed fields via PATCH /api/me, which re-validates them and the email's uniqueness
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (changeCount === 0) return;
    setSaving(true);
    setMessage(null);
    try {
      const res = await fetch("/api/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...Object.fromEntries(changed.map((key) => [key, draft[key]])),
          ...(pinChanged && draftPin ? { addressLat: draftPin.lat, addressLng: draftPin.lng } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) {
        router.replace("/login");
        return;
      }
      if (!res.ok) {
        setMessage({ ok: false, text: data.error ?? "Could not save your profile. Try again." });
        return;
      }
      // Show what the database saved (the email comes back lowercased)
      setUser(data.user);
      setDraft({ name: data.user.name, email: data.user.email, phone: data.user.phone });
      if (data.user.addressLat !== null) setDraftPin({ lat: data.user.addressLat, lng: data.user.addressLng });
      setMessage({ ok: true, text: "Profile saved" });
    } catch {
      setMessage({ ok: false, text: "Could not save your profile. Try again." });
    } finally {
      setSaving(false);
    }
  }

  // FR36 (system flow line 54: "updated value is sent to DB"): the toggle saves as soon as it changes
  async function toggleOptIn(next: boolean) {
    setOptInPending(next);
    setOptInError("");
    try {
      const res = await fetch("/api/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ notifyOptIn: next }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) {
        router.replace("/login");
        return;
      }
      if (!res.ok) throw new Error(data.error);
      setUser((u) => ({ ...u, notifyOptIn: data.user.notifyOptIn }));
    } catch {
      setOptInError("Could not update your notification preference. Try again.");
    } finally {
      // The checkbox returns to the saved value, so after a failure it never shows a preference the database does not have
      setOptInPending(null);
    }
  }

  // FR34: unlink Discord via DELETE /api/discord (the opt-in stays as it is)
  async function disconnectDiscord() {
    setDisconnecting(true);
    setDiscordError("");
    try {
      const res = await fetch("/api/discord", { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) {
        router.replace("/login");
        return;
      }
      if (!res.ok) throw new Error(data.error);
      setUser((u) => ({ ...u, discordUsername: data.user.discordUsername }));
    } catch {
      setDiscordError("Could not disconnect Discord. Try again.");
    } finally {
      setDisconnecting(false);
    }
  }

  // FR7 (system flow line 56): end the session via /api/logout, then return to the Load page
  async function logOut() {
    setLoggingOut(true);
    await fetch("/api/logout", { method: "POST" }).catch(() => {});
    router.replace("/");
  }

  return (
    <main className="min-h-dvh px-6 py-12 sm:py-20">
      <div className="mx-auto max-w-md">
        <Link href="/home" className="text-sm text-ink/70 underline">
          Back to home
        </Link>
        <h1 className="mt-6 text-3xl font-bold text-ink">Your account</h1>

        {/* FR6: profile info; ID and credits are shown but cannot be edited (decision) */}
        <form onSubmit={save} className="mt-6 space-y-4" noValidate>
          <Field label="ID" name="id" value={user.id} readOnly />
          <Field
            label="Name"
            name="name"
            value={draft.name}
            onChange={(e) => edit("name", e.target.value)}
            required
            maxLength={MAX_LENGTH.name}
            autoComplete="name"
          />
          <Field
            label="Email"
            name="email"
            type="email"
            value={draft.email}
            onChange={(e) => edit("email", e.target.value)}
            required
            maxLength={MAX_LENGTH.email}
            autoComplete="email"
          />
          <Field
            label="Phone"
            name="phone"
            type="tel"
            value={draft.phone}
            onChange={(e) => edit("phone", e.target.value)}
            required
            placeholder="+573001234567"
            autoComplete="tel"
          />
          {/* FR6, FR28: the address (a pin), saved with the rest of the form */}
          {savedPin === null && (
            <p className="text-sm text-danger">
              Your delivery address is not set yet. Place the pin and save, so Checkout can start there.
            </p>
          )}
          <AddressPin
            point={draftPin}
            onChange={(p, guessed) => {
              setDraftPin(p);
              setPinGuessed(guessed);
              setMessage(null);
            }}
          />

          {message && (
            <p role={message.ok ? "status" : "alert"} className={message.ok ? "text-leaf" : "text-danger"}>
              {message.text}
            </p>
          )}

          <button
            type="submit"
            disabled={saving || changeCount === 0}
            className="w-full rounded-lg bg-leaf px-4 py-3 font-semibold text-white outline-none hover:bg-leaf/90 focus-visible:ring-4 focus-visible:ring-mango/50 disabled:opacity-60"
          >
            {saving ? "Saving…" : "Save changes"}
          </button>
        </form>

        {/* FR34, FR36: notifications go through Discord: the preference, changeable at any time, and the link */}
        <h2 className="mt-10 text-xl font-bold text-ink">Notifications</h2>
        {discordResult && (
          <p role={discordResult.ok ? "status" : "alert"} className={`mt-2 ${discordResult.ok ? "text-leaf" : "text-danger"}`}>
            {discordResult.text}
          </p>
        )}
        <label className="mt-4 flex items-start gap-3">
          <input
            type="checkbox"
            checked={optInPending ?? user.notifyOptIn}
            disabled={optInPending !== null}
            onChange={(e) => toggleOptIn(e.target.checked)}
            className="mt-1 size-4 accent-leaf"
          />
          <span className="text-ink">Send me order updates on Discord</span>
        </label>
        {optInError && (
          <p role="alert" className="mt-2 text-danger">
            {optInError}
          </p>
        )}
        {user.discordUsername !== null ? (
          <div className="mt-3 flex items-center justify-between gap-3 rounded-lg border border-line px-4 py-3">
            <span className="text-ink">
              Connected to Discord{user.discordUsername && <> as <span className="font-semibold">{user.discordUsername}</span></>}
            </span>
            <button
              type="button"
              onClick={disconnectDiscord}
              disabled={disconnecting}
              className="rounded-lg border border-line px-3 py-2 text-sm font-medium text-ink outline-none hover:bg-mist focus-visible:ring-4 focus-visible:ring-mango/50 disabled:opacity-60"
            >
              {disconnecting ? "Disconnecting…" : "Disconnect"}
            </button>
          </div>
        ) : (
          <div className="mt-3 rounded-lg border border-line px-4 py-3">
            <p className="text-ink/70">
              {user.notifyOptIn
                ? "Connect your Discord account to start receiving updates."
                : "No Discord account connected."}
            </p>
            {/* A full page load, since it continues on Discord's own page */}
            <a
              href="/api/discord/connect?returnTo=/account"
              className="mt-3 inline-block rounded-lg bg-leaf px-3 py-2 text-sm font-semibold text-white outline-none hover:bg-leaf/90 focus-visible:ring-4 focus-visible:ring-mango/50"
            >
              Connect Discord
            </a>
          </div>
        )}
        {discordError && (
          <p role="alert" className="mt-2 text-danger">
            {discordError}
          </p>
        )}

        {/* FR19, FR21 (system flow line 47): balance, and Buy credits returns here afterwards (line 45) */}
        <div className="mt-8 flex items-center justify-between gap-3 rounded-lg border border-line px-4 py-3">
          <span className="text-ink">
            Balance: <span className="font-semibold">{credits(user.creditBalance)}</span>
          </span>
          <Link
            href="/credits?returnTo=/account"
            className="rounded-lg border border-leaf px-3 py-2 text-sm font-semibold text-leaf outline-none hover:bg-mist focus-visible:ring-4 focus-visible:ring-mango/50"
          >
            Buy credits
          </Link>
        </div>

        {/* FR32, FR33 (system flow line 55): delivered orders, each with View details */}
        <h2 className="mt-10 text-xl font-bold text-ink">Past orders</h2>
        <OrderHistory />

        {/* FR7 (system flow line 46): Log out */}
        <button
          type="button"
          onClick={logOut}
          disabled={loggingOut}
          className="mt-10 rounded-lg border border-line px-4 py-2.5 font-medium text-ink outline-none hover:bg-mist focus-visible:ring-4 focus-visible:ring-mango/50 disabled:opacity-60"
        >
          {loggingOut ? "Logging out…" : "Log out"}
        </button>
      </div>
    </main>
  );
}
