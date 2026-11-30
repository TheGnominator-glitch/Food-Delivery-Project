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
      className="btn size-9 text-lg leading-none"
    >
      {children}
    </button>
  );
}
