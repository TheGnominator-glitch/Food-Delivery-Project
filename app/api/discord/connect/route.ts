import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE, getSessionUserId } from "@/lib/session";
import { authorizeUrl, discordConfig } from "@/lib/discord";
import { RETURN_COOKIE, STATE_COOKIE, linkCookieOptions, newState } from "@/lib/discordLink";
import { safeReturnTo } from "@/lib/navigation";

// FR34: GET /api/discord/connect sends the browser to Discord to approve linking (decision: Connect with Discord).
// Opened by "Connect Discord" on the Account page, and right after signup when the box was ticked.
export async function GET(request: NextRequest) {
  const returnTo = safeReturnTo(request.nextUrl.searchParams.get("returnTo"));
  const back = (status: string) => {
    const url = new URL(returnTo, request.url);
    url.searchParams.set("discord", status);
    return NextResponse.redirect(url);
  };
  try {
    const userId = await getSessionUserId(request.cookies.get(SESSION_COOKIE)?.value);
    if (!userId) return NextResponse.redirect(new URL("/login", request.url));

    // FR35, NFR6: without Discord settings the app keeps working; the user is told it is not available
    const config = discordConfig();
    if (!config) return back("unavailable");

    const state = newState();
    const response = NextResponse.redirect(authorizeUrl(config, state));
    response.cookies.set(STATE_COOKIE, state, linkCookieOptions);
    response.cookies.set(RETURN_COOKIE, returnTo, linkCookieOptions);
    return response;
  } catch (err) {
    // Unexpected errors: full details in the server log, the user goes back with an error message
    console.error("Discord connect error:", err);
    return back("error");
  }
}
