import { Jost } from "next/font/google";

// The logo font: Jost Bold, a free Futura look-alike (Futura Bold itself is a paid font), loaded for the logo only
const logoFont = Jost({ weight: "700", subsets: ["latin"] });

// The "foodie" wordmark: "food" in purple and "ie" in mango, slanted 15° like italics.
// Screen readers get the name once, as an image named "foodie", instead of two separate pieces of text.
export function Logo({ className = "" }: { className?: string }) {
  return (
    <span role="img" aria-label="foodie" className={`${logoFont.className} whitespace-nowrap tracking-[-0.035em] text-brand ${className}`}>
      food
      <span className="-ml-[0.02em] inline-block origin-[0_78%] -skew-x-15 text-mango">ie</span>
    </span>
  );
}
