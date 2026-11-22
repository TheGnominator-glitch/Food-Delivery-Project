import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE, getSessionUserId } from "@/lib/session";
import { findUserById, setDiscordAccount } from "@/lib/userRepository";

// FR34, FR36: DELETE /api/discord unlinks the user's Discord account. The opt-in itself is not changed;
// messages queued meanwhile wait, and are sent if they connect again within 24 hours.
export async function DELETE(request: NextRequest) {
  try {
    const userId = await getSessionUserId(request.cookies.get(SESSION_COOKIE)?.value);
    if (!userId) {
      return NextResponse.json({ error: "Not logged in" }, { status: 401 });
    }
    await setDiscordAccount(userId, null);
    return NextResponse.json({ user: await findUserById(userId) }, { status: 200 });
  } catch (err) {
    // Unexpected errors: full details in the server log, a generic message for the client
    console.error("Discord disconnect error:", err);
    return NextResponse.json({ error: "Something went wrong disconnecting Discord" }, { status: 500 });
  }
}
