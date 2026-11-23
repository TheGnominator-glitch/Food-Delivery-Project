import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE, getSessionUserId } from "@/lib/session";
import { getTrackingOrder } from "@/lib/trackingRepository";
import { simulationSpeed } from "@/lib/orderTimer";
import { etaMinutes } from "@/lib/simulation";
import { parseId } from "@/lib/validation";

// FR30, NFR2: GET /api/orders/tracking?orderId=&route=1
// Without orderId: the user's active order (or null). With orderId: that order of theirs, at any status,
// so the page can follow it until Delivered. route=1 includes the full route (needed only once).
export async function GET(request: NextRequest) {
  try {
    const userId = await getSessionUserId(request.cookies.get(SESSION_COOKIE)?.value);
    if (!userId) {
      return NextResponse.json({ error: "Not logged in" }, { status: 401 });
    }

    const params = request.nextUrl.searchParams;
    const orderParam = params.get("orderId");
    const orderId = orderParam === null ? null : parseId(orderParam);
    if (orderParam !== null && orderId === null) {
      return NextResponse.json({ error: "orderId must be an order id" }, { status: 400 });
    }

    const order = await getTrackingOrder(userId, orderId);
    if (!order) {
      // Another user's order answers the same as a missing one, so the API never reveals it exists
      return orderId === null
        ? NextResponse.json({ order: null }, { status: 200 })
        : NextResponse.json({ error: "Order not found" }, { status: 404 });
    }

    // FR30: the ETA in simulated minutes, from the remaining route distance
    const { route, elapsedMinutes, ...rest } = order;
    return NextResponse.json(
      {
        order: {
          ...rest,
          etaMinutes: etaMinutes(order.status, route, elapsedMinutes * simulationSpeed()),
          hasRoute: route !== null,
          route: params.get("route") === "1" && route ? { source: route.source, points: route.points } : null,
        },
      },
      { status: 200 }
    );
  } catch (err) {
    // Unexpected errors: full details in the server log, a generic message for the client
    console.error("Tracking error:", err);
    return NextResponse.json({ error: "Something went wrong loading your order" }, { status: 500 });
  }
}
