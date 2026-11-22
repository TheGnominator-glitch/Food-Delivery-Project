// FR20, FR21: where to send the user after buying credits (system flow line 45: back to Checkout or Account).
// Only paths inside Foodie are accepted, so a crafted link cannot send anyone to another site;
// without one, the user goes to Home.
export function safeReturnTo(value: string | null): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return "/home";
  return value;
}
