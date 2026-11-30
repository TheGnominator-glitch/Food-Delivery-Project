import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcrypt";
import { emailExists, idExists, createUser } from "@/lib/userRepository";
import { checkRateLimit, getClientIp } from "@/lib/rateLimit";
import { queueAccountMessage } from "@/lib/notificationRepository";
import { createSession, SESSION_COOKIE, sessionCookieOptions } from "@/lib/session";
import { isInServiceArea, isLatitude, isLongitude, OUTSIDE_SERVICE_AREA, toStoredPrecision } from "@/lib/geo";
// NFR5 formats and the column lengths, shared with profile editing (FR6)
import { EMAIL_REGEX, PHONE_REGEX, MAX_LENGTH as MAX, isBlank } from "@/lib/accountRules";

// NFR4: at most 30 signup attempts per IP per hour (a room of phones on one Wi-Fi shares an address)
const SIGNUP_LIMIT = 30;
const SIGNUP_WINDOW_MS = 60 * 60 * 1000;

// FR2: the answers for an email or national ID that is already registered
const EMAIL_EXISTS = "An account with this email already exists. Log in instead.";
const ID_EXISTS = "National ID already exists";
const TAKEN = { "email-taken": EMAIL_EXISTS, "id-taken": ID_EXISTS };

// FR1: POST /api/signup creates an account
export async function POST(request: NextRequest) {
  try {
    // NFR4: rate limit first, before any other work
    const ip = getClientIp(request);
    const rate = checkRateLimit(`signup:${ip}`, SIGNUP_LIMIT, SIGNUP_WINDOW_MS);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many signup attempts. Please try again later." },
        {
          status: 429,
          headers: { "Retry-After": String(rate.retryAfterSeconds) },
        }
      );
    }

    // Read the body safely, so malformed JSON gets a 400 instead of crashing the handler
    let body;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { error: "Request body is not valid JSON" },
        { status: 400 }
      );
    }

    // The body must be a JSON object (not null, text or an array)
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return NextResponse.json(
        { error: "Request body must be a JSON object" },
        { status: 400 }
      );
    }

    const { id, name, email, password, phone, addressLat, addressLng, notifyOptIn } = body;

    // FR1: every field is required; a name made only of spaces counts as missing
    if (!id || !name || !email || !password || !phone || isBlank(name)) {
      return NextResponse.json(
        { error: "All fields are required" },
        { status: 400 }
      );
    }

    // Reject oversized values here; otherwise Oracle rejects them and the user gets a 500
    if (
      String(id).length > MAX.id ||
      String(name).length > MAX.name ||
      String(email).length > MAX.email
    ) {
      return NextResponse.json(
        { error: "One or more fields are too long" },
        { status: 400 }
      );
    }

    // NFR5: email format
    if (!EMAIL_REGEX.test(email)) {
      return NextResponse.json(
        { error: "Invalid email format" },
        { status: 400 }
      );
    }

    // NFR5: phone format
    if (!PHONE_REGEX.test(phone)) {
      return NextResponse.json(
        { error: "Invalid phone number format" },
        { status: 400 }
      );
    }

    // NFR3: at least 8 characters and at most 72 bytes, since bcrypt ignores anything past 72 bytes
    if (
      typeof password !== "string" ||
      password.length < 8 ||
      Buffer.byteLength(password, "utf8") > 72
    ) {
      return NextResponse.json(
        { error: "Password must be between 8 and 72 characters" },
        { status: 400 }
      );
    }

    // FR34: consent must be an explicit true or false, never guessed from other values
    if (notifyOptIn !== undefined && typeof notifyOptIn !== "boolean") {
      return NextResponse.json(
        { error: "notifyOptIn must be true or false" },
        { status: 400 }
      );
    }

    // FR1, FR28: the address is a pin on the map (schema change 007), and Checkout starts there
    if (!isLatitude(addressLat) || !isLongitude(addressLng)) {
      return NextResponse.json(
        { error: "Choose where your address is on the map" },
        { status: 400 }
      );
    }

    // FR1, FR28: Checkout starts at the address, so it must be inside the service area too
    const addressPoint = toStoredPrecision({ lat: addressLat, lng: addressLng });
    if (!isInServiceArea(addressPoint)) {
      return NextResponse.json({ error: OUTSIDE_SERVICE_AREA }, { status: 400 });
    }

    // FR2: reject an email that already exists, telling the user to log in (system flow); emails are stored lowercase so case cannot create a duplicate
    const normalizedEmail = String(email).toLowerCase();
    if (await emailExists(normalizedEmail)) {
      return NextResponse.json({ error: EMAIL_EXISTS }, { status: 409 });
    }

    // FR2: reject a national ID that already exists
    if (await idExists(id)) {
      return NextResponse.json({ error: ID_EXISTS }, { status: 409 });
    }

    // NFR3: store only a bcrypt hash of the password
    const passwordHash = await bcrypt.hash(password, 10);

    // FR1, FR34, FR35: create the account; opting in is optional
    const created = await createUser({
      id,
      name,
      email: normalizedEmail,
      passwordHash,
      phone,
      addressPoint,
      notifyOptIn: notifyOptIn === true,
    });

    // FR2: another signup with the same email or ID got in between the checks above and this one
    if (created !== "created") {
      return NextResponse.json({ error: TAKEN[created] }, { status: 409 });
    }

    // FR4, NFR9: queue the welcome message (only queued if they opted in); a failure here never blocks signup
    await queueAccountMessage(id, "signup").catch((err) => console.error("Could not queue the signup message:", err));

    // FR5: a successful signup also logs the user in via the session cookie
    const token = await createSession(id);
    const response = NextResponse.json(
      { message: "Account created successfully" },
      { status: 201 }
    );
    response.cookies.set(SESSION_COOKIE, token, sessionCookieOptions);
    return response;
  } catch (err) {
    // Unexpected errors: full details in the server log, a generic message for the client
    console.error("Signup error:", err);
    return NextResponse.json(
      { error: "Something went wrong creating your account" },
      { status: 500 }
    );
  }
}
