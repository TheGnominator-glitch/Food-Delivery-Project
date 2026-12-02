import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE, getSessionUserId } from "@/lib/session";
import { getOrderHistory } from "@/lib/historyRepository";

// FR32: GET /api/orders/history lists the user's delivered orders, newest first
export async function GET(request: NextRequest) {
  try {
    const userId = await getSessionUserId(request.cookies.get(SESSION_COOKIE)?.value);
    if (!userId) {
      return NextResponse.json({ error: "Not logged in" }, { status: 401 });
    }
    return NextResponse.json({ orders: await getOrderHistory(userId) }, { status: 200 });
  } catch (err) {
    // Unexpected errors: full details in the server log, a generic message for the client
    console.error("Order history error:", err);
    return NextResponse.json({ error: "Something went wrong loading your past orders" }, { status: 500 });
  }
}
