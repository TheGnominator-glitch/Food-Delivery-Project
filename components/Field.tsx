import { useId, type InputHTMLAttributes } from "react";

// A labeled text input, shared by the Signup and Account forms so both look and behave the same.
// The hint sits outside the label and is linked with aria-describedby, so screen readers announce the
// field by its label alone and read the hint as its description.
export function Field({
  label,
  hint,
  ...props
}: { label: string; hint?: string } & InputHTMLAttributes<HTMLInputElement>) {
  const hintId = useId();
  return (
    <div>
      <label className="block">
        <span className="block text-sm font-medium text-ink">{label}</span>
        <input
          {...props}
          aria-describedby={hint ? hintId : undefined}
          className="mt-1 w-full rounded-lg border border-line bg-white px-3 py-2.5 text-ink outline-none focus-visible:border-leaf focus-visible:ring-4 focus-visible:ring-mango/50 read-only:bg-mist read-only:text-ink/70"
        />
      </label>
      {hint && (
        <span id={hintId} className="mt-1 block text-sm text-ink/70">
          {hint}
        </span>
      )}
    </div>
  );
}
