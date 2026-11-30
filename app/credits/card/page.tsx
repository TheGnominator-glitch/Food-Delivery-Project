"use client";

import { Suspense, useState, type ChangeEvent, type FormEvent } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useRequireUser } from "@/hooks/useRequireUser";
import { safeReturnTo } from "@/lib/navigation";
import { TEST_CARD_NUMBER } from "@/lib/constants";
import { isCreditAmount, parseWholeNumber } from "@/lib/validation";
import { LoadingScreen } from "@/components/LoadingScreen";
import { formatCop, formatCredits } from "@/lib/format";

// Card Details page: FR21, FR22. Reading the URL needs a loading boundary in Next.js.
export default function CardDetailsPage() {
  return (
    <Suspense fallback={<LoadingScreen />}>
      <CardDetails />
    </Suspense>
  );
}

function CardDetails() {
  // FR5: requires a logged-in user
  const user = useRequireUser();
  const router = useRouter();
  const params = useSearchParams();
  // FR20: the origin to return to after paying
  const returnTo = safeReturnTo(params.get("returnTo"));
  // FR21: the amount carried forward from Buy Credits (the server checks it again)
  const amount = parseWholeNumber(params.get("amount")) ?? NaN;
  const amountValid = isCreditAmount(amount);
  const [paying, setPaying] = useState(false);
  const [error, setError] = useState("");
  // FR22: the expiry as shown in its field, with the "/" added automatically
  const [expiry, setExpiry] = useState("");

  if (!user) return <LoadingScreen />;

  const changeAmount = `/credits?${new URLSearchParams({ returnTo })}`;

  // A missing or invalid amount (e.g. a hand-edited link) goes back to choosing one
  if (!amountValid) {
    return (
      <main className="px-6 py-8 sm:py-12">
        <div className="mx-auto max-w-md">
          <p className="text-ink/70">Choose how many credits to buy first.</p>
          <Link href={changeAmount} className="mt-4 inline-block font-semibold text-brand underline">
            Buy credits
          </Link>
        </div>
      </main>
    );
  }

  // FR21, FR22, FR25: "Confirm purchase" adds the credits, logs the transaction, and returns to the origin
  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setPaying(true);
    setError("");
    try {
      const res = await fetch("/api/credits/purchase", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount,
          cardNumber: form.get("cardNumber"),
          expiry: form.get("expiry"),
          securityCode: form.get("securityCode"),
        }),
      });
      if (res.ok) {
        router.replace(returnTo); // replace, so Back does not return to a used card form
        return;
      }
      const data = await res.json().catch(() => ({}));
      setError(data.error ?? "The payment did not go through");
    } catch {
      setError("The payment did not go through. Try again.");
    }
    setPaying(false);
  }

  return (
    <main className="px-6 py-8 sm:py-12">
      <div className="mx-auto max-w-md">
        <Link href={changeAmount} className="text-sm text-ink/70 underline">
          Change amount
        </Link>
        <h1 className="mt-6 text-3xl font-bold text-ink">Card details</h1>
        {/* FR21: the amount being purchased */}
        <p className="mt-2 font-semibold text-ink">
          {formatCredits(amount)} for {formatCop(amount)}
        </p>

        {/* FR22: the simulated card; its details are checked, never stored */}
        <form onSubmit={handleSubmit} className="mt-8 space-y-4">
          <CardField label="Card number" name="cardNumber" placeholder={TEST_CARD_NUMBER} autoComplete="cc-number" />
          <div className="flex gap-4">
            <CardField
              label="Expiry"
              name="expiry"
              placeholder="MM/YY"
              autoComplete="cc-exp"
              value={expiry}
              onChange={(e) => setExpiry(formatExpiry(e.target.value, expiry))}
            />
            <CardField label="Security code" name="securityCode" placeholder="123" autoComplete="cc-csc" />
          </div>

          {error && (
            <p role="alert" className="text-danger">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={paying}
            className="btn w-full py-3"
          >
            {paying ? "Paying…" : `Confirm purchase: ${formatCop(amount)}`}
          </button>
        </form>
      </div>
    </main>
  );
}

// FR22: a labeled card input
function CardField({
  label,
  name,
  placeholder,
  autoComplete,
  value,
  onChange,
}: {
  label: string;
  name: string;
  placeholder: string;
  autoComplete: string;
  value?: string;
  onChange?: (e: ChangeEvent<HTMLInputElement>) => void;
}) {
  return (
    <label className="block flex-1">
      <span className="text-sm text-ink/70">{label}</span>
      <input
        name={name}
        placeholder={placeholder}
        autoComplete={autoComplete}
        inputMode="numeric"
        value={value}
        onChange={onChange}
        className="input mt-1"
      />
    </label>
  );
}

// FR22: phones' number keyboards have no "/", so the expiry field adds it as the user types. Only digits are
// kept: "1225" becomes "12/25", a single month digit above 1 becomes "05/", and a browser's autofilled
// "12/2027" becomes "12/27" (so the field has no maxLength: it would cut that to "12/20" first). Deleting the
// "/" deletes it, instead of the field adding it straight back.
function formatExpiry(typed: string, previous: string): string {
  const all = typed.replace(/\D/g, "");
  const digits = all.length >= 6 ? all.slice(0, 2) + all.slice(4, 6) : all.slice(0, 4);
  const deleting = typed.length < previous.length;
  if (digits.length === 1 && digits > "1" && !deleting) return `0${digits}/`;
  if (digits.length === 2 && !deleting) return `${digits}/`;
  if (digits.length <= 2) return digits;
  return `${digits.slice(0, 2)}/${digits.slice(2)}`;
}
