"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Field } from "@/components/Field";
import { AddressPin } from "@/components/AddressPin";
import { Logo } from "@/components/Logo";
import { LoadingScreen } from "@/components/LoadingScreen";
import type { Point } from "@/lib/geo";

// The page's two modes, chosen by the user with a toggle (system flow)
type Mode = "login" | "signup";

// Signup/Login page: FR1 (sign up) and FR3 (log in)
export default function LoginPage() {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>("login");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // FR1, FR28: the address's pin, and whether it is still only the city-center guess
  const [pin, setPin] = useState<Point | null>(null);
  const [pinGuessed, setPinGuessed] = useState(false);

  // FR5: someone already logged in has nothing to do here, so they go straight to Home. Until the check
  // answers, the page shows "Loading…"; if it cannot be made, the form appears as usual.
  const [checking, setChecking] = useState(true);
  useEffect(() => {
    fetch("/api/me")
      .then((res) => (res.ok ? router.replace("/home") : setChecking(false)))
      .catch(() => setChecking(false));
  }, [router]);

  function switchMode(next: Mode) {
    setMode(next);
    setError("");
  }

  // FR1, FR3: send the form to /api/signup or /api/login
  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    // FR1, FR28: never save the city-center guess as someone's address
    if (mode === "signup" && (!pin || pinGuessed)) {
      setError("Move the pin to where your address is");
      return;
    }
    setBusy(true);

    const form = new FormData(event.currentTarget);
    const body =
      mode === "login"
        ? { email: form.get("email"), password: form.get("password") }
        : {
            id: form.get("id"),
            name: form.get("name"),
            email: form.get("email"),
            password: form.get("password"),
            phone: form.get("phone"),
            addressLat: pin?.lat,
            addressLng: pin?.lng,
            // FR34: only an explicitly ticked box counts as consent
            notifyOptIn: form.get("notifyOptIn") === "on",
          };

    try {
      const res = await fetch(mode === "login" ? "/api/login" : "/api/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (res.ok) {
        // FR34: a new user who ticked the box goes straight on to connect Discord, then lands on Home.
        // A full page load (not the router): the address is an API route that sends the browser on to Discord.
        if (mode === "signup" && form.get("notifyOptIn") === "on") {
          // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- an API route, not a page
          window.location.href = "/api/discord/connect?returnTo=/home";
          return;
        }
        // FR5: both endpoints set the session cookie, so the user lands logged in
        router.replace("/home");
        return;
      }
      const data = await res.json().catch(() => ({}));
      setError(data.error ?? "Something went wrong. Try again.");
    } catch {
      setError("Could not reach the server. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  if (checking) {
    return <LoadingScreen />;
  }

  return (
    <main className="min-h-dvh px-6 py-12 sm:py-20">
      <div className="mx-auto max-w-md">
        {/* The page has no top bar: the large logo is its heading */}
        <h1 className="text-6xl leading-tight">
          <Logo />
        </h1>
        <p className="mt-3 text-ink/70">Order from restaurants near you in Pereira.</p>

        {/* Log in / Sign up toggle */}
        <div className="mt-10 flex gap-6 border-b border-rule">
          {(["login", "signup"] as const).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={mode === m}
              onClick={() => switchMode(m)}
              className={`-mb-px border-b-2 pb-2 ${
                mode === m ? "border-brand font-semibold text-ink" : "border-transparent text-ink/70"
              }`}
            >
              {m === "login" ? "Log in" : "Sign up"}
            </button>
          ))}
        </div>

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          {/* FR1: signup-only fields */}
          {mode === "signup" && (
            <>
              <Field label="National ID (cédula)" name="id" required maxLength={20} />
              <Field label="Full name" name="name" required maxLength={120} autoComplete="name" />
            </>
          )}

          {/* FR1, FR3: fields used by both modes */}
          <Field label="Email" name="email" type="email" required maxLength={120} autoComplete="email" />
          <Field
            label="Password"
            name="password"
            type="password"
            required
            minLength={mode === "signup" ? 8 : undefined}
            autoComplete={mode === "signup" ? "new-password" : "current-password"}
            hint={mode === "signup" ? "At least 8 characters" : undefined}
          />

          {/* FR1, FR34: more signup-only fields: the address (a pin on the map) and the notification opt-in (unticked by default) */}
          {mode === "signup" && (
            <>
              <Field label="Phone" name="phone" type="tel" required placeholder="+573001234567" autoComplete="tel" />
              <AddressPin
                point={pin}
                onChange={(p, guessed) => {
                  setPin(p);
                  setPinGuessed(guessed);
                }}
              />
              <label className="flex items-start gap-3 pt-1">
                <input type="checkbox" name="notifyOptIn" className="mt-1 size-4 accent-brand" />
                <span className="text-ink">
                  Send me order updates on Discord
                  <span className="block text-sm text-ink/70">You&apos;ll connect your Discord account next.</span>
                </span>
              </label>
            </>
          )}

          {error && (
            <p role="alert" className="text-danger">
              {error}
            </p>
          )}

          {/* FR1, FR3: submits to the endpoint for the current mode */}
          <button
            type="submit"
            disabled={busy}
            className="btn w-full px-4 py-3"
          >
            {mode === "login"
              ? busy ? "Logging in…" : "Log in"
              : busy ? "Creating account…" : "Create account"}
          </button>
        </form>
      </div>
    </main>
  );
}
