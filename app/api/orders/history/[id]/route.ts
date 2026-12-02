import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE, getSessionUserId } from "@/lib/session";
import { getOrderDetails } from "@/lib/historyRepository";
import { parseId } from "@/lib/validation";

// FR33: GET /api/orders/history/[id] returns the full breakdown of one delivered order of the user's
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await getSessionUserId(request.cookies.get(SESSION_COOKIE)?.value);
    if (!userId) {
      return NextResponse.json({ error: "Not logged in" }, { status: 401 });
    }

    // The id comes from the URL and must be a positive whole number
    const orderId = parseId((await params).id);
    if (orderId === null) {
      return NextResponse.json({ error: "Order id must be a positive whole number" }, { status: 400 });
    }

    const order = await getOrderDetails(userId, orderId);
    if (!order) {
      // Another user's order answers the same as a missing one, so the API never reveals it exists
      return NextResponse.json({ error: "Order not found" }, { status: 404 });
    }
    return NextResponse.json({ order }, { status: 200 });
  } catch (err) {
    // Unexpected errors: full details in the server log, a generic message for the client
    console.error("Order details error:", err);
    return NextResponse.json({ error: "Something went wrong loading this order" }, { status: 500 });
  }
}
