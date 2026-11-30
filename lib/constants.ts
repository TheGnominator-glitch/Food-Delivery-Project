// Limits shared by the pages and the API, so the two can never disagree
// FR14: the quantity of a single item, from 1 to 20
export const MIN_ITEM_QUANTITY = 1;
export const MAX_ITEM_QUANTITY = 20;

// FR16: announced whenever the cart changes, so the cart link can refresh its count
export const CART_CHANGED_EVENT = "cart-changed";

// FR21: the fixed credit packages, and the range for a custom amount (whole credits)
export const CREDIT_PACKAGES = [25, 50, 100];
export const MIN_CREDIT_PURCHASE = 1;
export const MAX_CREDIT_PURCHASE = 1000;

// FR21: the price of one credit
export const COP_PER_CREDIT = 1000;

// FR22: an example card number, shown as the card field's placeholder
export const TEST_CARD_NUMBER = "4242 4242 4242 4242";

// FR18: the delivery cost and time estimate, from the straight-line distance through every pickup
export const DELIVERY_BASE_FEE = 3; // credits
export const DELIVERY_FEE_PER_KM = 1; // credits per started km
export const PREP_MINUTES = 15;
export const MINUTES_PER_KM = 3;

// FR28: where the Checkout pin starts when the browser cannot give a location (Plaza de Bolívar, Pereira)
export const DEFAULT_DELIVERY_POINT = { lat: 4.813333, lng: -75.696111 };

// FR1, FR28: the service area. Foodie only delivers within this distance of Plaza de Bolívar, which covers every
// restaurant (the farthest is 13.5 km away), Dosquebradas and Cerritos
export const SERVICE_AREA_RADIUS_KM = 15;

// FR26: the order statuses, in order (the same values as the CHECK constraint on orders.status)
export const ORDER_STATUSES = ["Placed", "Driver Assigned", "On the way", "Delivered"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

// FR26, FR29: the timeline, in simulated minutes after the order is placed. The driver is assigned
// at 5 minutes, leaves after PREP_MINUTES and drives at MINUTES_PER_KM, as in the checkout estimate.
export const DRIVER_ASSIGNED_AFTER_MINUTES = 5;

// FR29, NFR2: how often the timer moves orders on, and how often the Tracking page asks for the driver
export const TIMER_TICK_MS = 5000;
export const TRACKING_POLL_MS = 5000;

// NFR8: a failed Discord message is retried up to 3 times, at least 1 minute apart, then marked failed
export const NOTIFY_MAX_RETRIES = 3;
export const NOTIFY_RETRY_MINUTES = 1;
// Messages for a user who opted in but has not connected Discord yet wait this long, then are marked failed
export const NOTIFY_HOLD_HOURS = 24;
// At most this many messages are sent per timer tick (Discord's limits are far above this)
export const NOTIFY_BATCH = 10;
