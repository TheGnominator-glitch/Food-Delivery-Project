import { NextRequest, NextResponse } from "next/server";
import { isInServiceArea, isLatitude, isLongitude, OUTSIDE_SERVICE_AREA, toStoredPrecision } from "@/lib/geo";
import { getSessionUserId, SESSION_COOKIE } from "@/lib/session";
import { emailTakenByOther, findUserById, updateProfile, type ProfileChanges } from "@/lib/userRepository";
import { EMAIL_REGEX, PHONE_REGEX, MAX_LENGTH, isBlank } from "@/lib/accountRules";

// FR5: GET /api/me answers "who is logged in?" (the Load page check); 401 without a valid session
export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get(SESSION_COOKIE)?.value;
    const userId = await getSessionUserId(token);
    if (!userId) {
      return NextResponse.json({ error: "Not logged in" }, { status: 401 });
    }

    // The profile never includes the password hash
    const user = await findUserById(userId);
    if (!user) {
      return NextResponse.json({ error: "Not logged in" }, { status: 401 });
    }

    return NextResponse.json({ user }, { status: 200 });
  } catch (err) {
    // Unexpected errors: full details in the server log, a generic message for the client
    console.error("Session check error:", err);
    return NextResponse.json(
      { error: "Something went wrong checking your session" },
      { status: 500 }
    );
  }
}

const badRequest = (error: string) => NextResponse.json({ error }, { status: 400 });
const EMAIL_TAKEN = "An account with this email already exists";

// FR6, FR36: PATCH /api/me saves the profile fields that were changed (system flow: "updated fields are
// sent to DB, which re-validates email uniqueness if changed") and the notification preference
export async function PATCH(request: NextRequest) {
  try {
    const userId = await getSessionUserId(request.cookies.get(SESSION_COOKIE)?.value);
    if (!userId) {
      return NextResponse.json({ error: "Not logged in" }, { status: 401 });
    }

    // Read the body safely, so malformed JSON gets a 400 instead of crashing the handler
    let body;
    try {
      body = await request.json();
    } catch {
      return badRequest("Request body is not valid JSON");
    }
    // The body must be a JSON object (not null, text or an array)
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return badRequest("Request body must be a JSON object");
    }

    // FR6, FR36: only these fields can change; anything else sent (an ID, a credit balance) is ignored
    const { name, email, phone, addressLat, addressLng, notifyOptIn } = body;
    if ([name, email, phone, addressLat, addressLng, notifyOptIn].every((v) => v === undefined)) {
      return badRequest("Nothing to update");
    }

    // FR6: the same rules as signup (lib/accountRules.ts)
    const changes: ProfileChanges = {};
    if (name !== undefined) {
      if (typeof name !== "string" || isBlank(name)) return badRequest("Name cannot be empty");
      if (name.length > MAX_LENGTH.name) return badRequest("Name is too long");
      changes.name = name;
    }
    if (email !== undefined) {
      if (typeof email !== "string" || !EMAIL_REGEX.test(email)) return badRequest("Invalid email format");
      if (email.length > MAX_LENGTH.email) return badRequest("Email is too long");
      changes.email = email.toLowerCase(); // FR2: emails are stored lowercase, as at signup
    }
    if (phone !== undefined) {
      if (typeof phone !== "string" || !PHONE_REGEX.test(phone)) return badRequest("Invalid phone number format");
      changes.phone = phone;
    }
    // FR36, FR34: the preference must be an explicit true or false, never guessed
    if (notifyOptIn !== undefined) {
      if (typeof notifyOptIn !== "boolean") return badRequest("notifyOptIn must be true or false");
      changes.notifyOptIn = notifyOptIn;
    }
    // FR6, FR28: the address, which is a pin (schema change 007); its two coordinates always travel together
    if (addressLat !== undefined || addressLng !== undefined) {
      if (!isLatitude(addressLat) || !isLongitude(addressLng)) {
        return badRequest("addressLat and addressLng must be valid coordinates, sent together");
      }
      const point = toStoredPrecision({ lat: addressLat, lng: addressLng });
      // FR28: Checkout starts at the address, so it must be inside the service area
      if (!isInServiceArea(point)) return badRequest(OUTSIDE_SERVICE_AREA);
      changes.addressLat = point.lat;
      changes.addressLng = point.lng;
    }

    // FR6: a new email must not belong to another account (case does not matter)
    if (changes.email !== undefined && (await emailTakenByOther(changes.email, userId))) {
      return NextResponse.json({ error: EMAIL_TAKEN }, { status: 409 });
    }
    if (!(await updateProfile(userId, changes))) {
      return NextResponse.json({ error: EMAIL_TAKEN }, { status: 409 });
    }

    return NextResponse.json({ user: await findUserById(userId) }, { status: 200 });
  } catch (err) {
    // Unexpected errors: full details in the server log, a generic message for the client
    console.error("Profile update error:", err);
    return NextResponse.json({ error: "Something went wrong saving your profile" }, { status: 500 });
  }
}
