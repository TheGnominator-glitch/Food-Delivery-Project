import { discordConfig, sendDirectMessage } from "./discord";
import { cancelOptedOut, deliverMessage, expireUnlinked, listDueMessages, type QueuedMessage } from "./notificationRepository";

// Prices are in credits: "1 credit", "2 credits"
const credits = (n: number) => `${n} ${n === 1 ? "credit" : "credits"}`;

// FR4, FR24, FR27: the text of each message type
export function messageText(m: QueuedMessage): string {
  const order = `Order #${m.orderId}`;
  switch (m.type) {
    case "signup":
      return `Welcome to Foodie, ${m.firstName}! Your account is ready, and your order updates will arrive here.`;
    case "login":
      return `New login to your Foodie account on ${m.createdAt}.`;
    case "order_placed":
      return `${order} placed: ${m.orderTotal === null ? "" : `${credits(m.orderTotal)}. `}We'll message you as it moves along.`;
    case "driver_assigned":
      return `${order}: a driver has been assigned.`;
    case "on_the_way":
      return `${order} is on the way!`;
    case "delivered":
      return `${order} has been delivered. Enjoy your meal!`;
    default:
      throw new Error(`Unknown message type "${m.type}"`);
  }
}

// What one round of sending did, for the timer's log and for the tests
export interface NotifyReport {
  configured: boolean;
  sent: number;
  retried: number;
  failed: number;
  cancelled: number;
  expired: number;
}

// FR4, FR24, FR27, NFR8, NFR9: one round of sending, run by the timer on every tick (decision).
// Without Discord settings nothing is sent and every message stays queued (FR35, NFR6).
export async function runNotifications(): Promise<NotifyReport> {
  const report: NotifyReport = { configured: false, sent: 0, retried: 0, failed: 0, cancelled: 0, expired: 0 };
  const config = discordConfig();
  if (!config) return report;
  report.configured = true;

  report.cancelled = await cancelOptedOut();
  report.expired = await expireUnlinked();
  for (const id of await listDueMessages()) {
    const outcome = await deliverMessage(id, (m) => sendDirectMessage(config, m.discordUserId, messageText(m)));
    if (outcome === "sent") report.sent++;
    else if (outcome === "retry") report.retried++;
    else if (outcome === "failed") report.failed++;
  }
  return report;
}
