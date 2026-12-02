import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE, getSessionUserId } from "@/lib/session";
import { getActiveOrderSummary } from "@/lib/trackingRepository";

// FR31: GET /api/orders/active answers the banner's question: is an order still in progress?
export async function GET(request: NextRequest) {
  try {
    const userId = await getSessionUserId(request.cookies.get(SESSION_COOKIE)?.value);
    if (!userId) {
      return NextResponse.json({ error: "Not logged in" }, { status: 401 });
    }
    return NextResponse.json({ order: await getActiveOrderSummary(userId) }, { status: 200 });
  } catch (err) {
    // Unexpected errors: full details in the server log, a generic message for the client
    console.error("Active order error:", err);
    return NextResponse.json({ error: "Something went wrong checking your orders" }, { status: 500 });
  }
}
