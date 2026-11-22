import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE, getSessionUserId } from "@/lib/session";
import { addToServer, discordConfig, exchangeCode, fetchDiscordUser } from "@/lib/discord";
import { RETURN_COOKIE, STATE_COOKIE, linkCookieOptions, sameState } from "@/lib/discordLink";
import { safeReturnTo } from "@/lib/navigation";
import { setDiscordAccount } from "@/lib/userRepository";

// FR34: GET /api/discord/callback is where Discord sends the browser back. It checks the state, learns who
// the user is on Discord, adds them to the Foodie server (so the bot can message them) and saves the link.
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const returnTo = safeReturnTo(request.cookies.get(RETURN_COOKIE)?.value ?? "/account");
  const back = (status: string) => {
    const url = new URL(returnTo, request.url);
    url.searchParams.set("discord", status);
    const response = NextResponse.redirect(url);
    // The round trip is over either way: both cookies are deleted, so a state can never be used twice
    response.cookies.set(STATE_COOKIE, "", { ...linkCookieOptions, maxAge: 0 });
    response.cookies.set(RETURN_COOKIE, "", { ...linkCookieOptions, maxAge: 0 });
    return response;
  };
  try {
    const userId = await getSessionUserId(request.cookies.get(SESSION_COOKIE)?.value);
    if (!userId) return NextResponse.redirect(new URL("/login", request.url));

    // The state must match the one set by /api/discord/connect in this browser (blocks forged callbacks)
    if (!sameState(request.cookies.get(STATE_COOKIE)?.value, params.get("state"))) return back("error");

    // The user pressed Cancel on Discord's page
    if (params.get("error")) return back("cancelled");

    const config = discordConfig();
    if (!config) return back("unavailable");
    const code = params.get("code");
    if (!code) return back("error");

    const accessToken = await exchangeCode(config, code);
    const account = await fetchDiscordUser(config, accessToken);
    await addToServer(config, account.id, accessToken);
    await setDiscordAccount(userId, account);
    return back("connected");
  } catch (err) {
    // Discord unreachable or refusing, or the database failing: logged, and the user can simply try again
    console.error("Discord callback error:", err);
    return back("error");
  }
}
