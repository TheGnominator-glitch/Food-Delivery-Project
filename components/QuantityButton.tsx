import type { ReactNode } from "react";

// FR14, FR16: a + or - button for a quantity (Menu and Cart; limits from lib/constants.ts)
export function QuantityButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="size-9 rounded-lg border border-line bg-white text-lg text-ink outline-none hover:bg-white/70 focus-visible:ring-4 focus-visible:ring-mango/50 disabled:opacity-40"
    >
      {children}
    </button>
  );
}
