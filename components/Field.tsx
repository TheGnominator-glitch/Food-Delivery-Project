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
          className="input mt-1"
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
