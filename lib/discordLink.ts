import crypto from "crypto";

// FR34: the two short-lived cookies that carry the Connect Discord round trip: a random state value
// (proves the callback answers a request this browser started) and where to return afterwards
export const STATE_COOKIE = "foodie_discord_state";
export const RETURN_COOKIE = "foodie_discord_return";

export const linkCookieOptions = {
  httpOnly: true,
  // lax: the cookies are still sent when Discord sends the browser back with a normal link
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
  path: "/api/discord",
  maxAge: 10 * 60, // the user has 10 minutes to answer Discord
};

export const newState = () => crypto.randomBytes(16).toString("hex");

// Compares in constant time, so the state cannot be guessed one character at a time
export function sameState(expected: string | undefined, received: string | null): boolean {
  if (!expected || !received || expected.length !== received.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(received));
}
