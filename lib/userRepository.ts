import type { Point } from "./geo";
import { withConnection } from "./db";

// FR1: the fields stored for a new account
export interface NewUser {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  phone: string;
  // FR1, FR28: the address, as a pin on the map (schema change 007)
  addressPoint: Point;
  notifyOptIn: boolean;
}

// FR2: check for an existing email, ignoring upper/lower case, via LOWER()
export async function emailExists(email: string): Promise<boolean> {
  return withConnection(async (connection) => {
    const result = await connection.execute(
      `SELECT id FROM users WHERE LOWER(email) = LOWER(:email)`,
      { email }
    );
    const rows = result.rows as unknown[][];
    return rows.length > 0;
  });
}

// FR2: check for an existing national ID (the primary key)
export async function idExists(id: string): Promise<boolean> {
  return withConnection(async (connection) => {
    const result = await connection.execute(
      `SELECT id FROM users WHERE id = :id`,
      { id }
    );
    const rows = result.rows as unknown[][];
    return rows.length > 0;
  });
}

// FR1, FR2: what createUser did. Two signups with the same email or ID can both pass the route's checks
// at the same moment; the database's own uniqueness rules then let only the first one in.
export type CreateUserOutcome = "created" | "email-taken" | "id-taken";

// FR1, FR2: create the account, answering with the duplicate (email or ID) instead of failing on one
export async function createUser(user: NewUser): Promise<CreateUserOutcome> {
  try {
    await insertUser(user);
    return "created";
  } catch (err) {
    if ((err as { errorNum?: number }).errorNum !== 1) throw err; // anything but ORA-00001 (unique constraint)
    // FR2: the other signup's row is committed by now, so looking it up tells which rule stopped this one
    return (await emailExists(user.email)) ? "email-taken" : "id-taken";
  }
}

// FR1, FR34: the insert itself, storing the notification opt-in as 1 or 0
async function insertUser(user: NewUser): Promise<void> {
  return withConnection(async (connection) => {
    await connection.execute(
      `INSERT INTO users (id, name, email, password_hash, phone, address_lat, address_lng, notify_opt_in)
       VALUES (:id, :name, :email, :passwordHash, :phone, :addressLat, :addressLng, :notifyOptIn)`,
      {
        id: user.id,
        name: user.name,
        email: user.email,
        passwordHash: user.passwordHash,
        phone: user.phone,
        addressLat: user.addressPoint.lat,
        addressLng: user.addressPoint.lng,
        notifyOptIn: user.notifyOptIn ? 1 : 0,
      },
      { autoCommit: true }
    );
  });
}

// FR3: what login needs: the user id and the password hash
export interface LoginUser {
  id: string;
  passwordHash: string;
}

// FR3: find an account by email, ignoring upper/lower case
export async function findUserForLogin(email: string): Promise<LoginUser | null> {
  return withConnection(async (connection) => {
    const result = await connection.execute(
      `SELECT id, password_hash FROM users WHERE LOWER(email) = LOWER(:email)`,
      { email }
    );
    const rows = result.rows as unknown[][];
    if (rows.length === 0) return null;
    return { id: String(rows[0][0]), passwordHash: String(rows[0][1]) };
  });
}

// FR5: the user data the app may expose (no password hash)
export interface PublicUser {
  id: string;
  name: string;
  email: string;
  phone: string;
  creditBalance: number;
  notifyOptIn: boolean;
  // FR34: the linked Discord account's username, or null if none is connected (the Discord ID is never sent out)
  discordUsername: string | null;
  // FR1, FR28: the address, as a pin on the map; null only for accounts created before it was asked for
  addressLat: number | null;
  addressLng: number | null;
}

// FR5: load the logged-in user via an explicit column list, so password_hash is never read
export async function findUserById(id: string): Promise<PublicUser | null> {
  return withConnection(async (connection) => {
    const result = await connection.execute(
      `SELECT id, name, email, phone, credit_balance, notify_opt_in, discord_user_id, discord_username,
              address_lat, address_lng
       FROM users WHERE id = :id`,
      { id }
    );
    const rows = result.rows as unknown[][];
    if (rows.length === 0) return null;
    const [userId, name, email, phone, creditBalance, notifyOptIn, discordUserId, discordUsername, lat, lng] = rows[0];
    return {
      id: String(userId),
      name: String(name),
      email: String(email),
      phone: String(phone),
      creditBalance: Number(creditBalance),
      notifyOptIn: Number(notifyOptIn) === 1,
      // A linked account with no username stored still shows as connected
      discordUsername: discordUserId === null ? null : String(discordUsername ?? ""),
      addressLat: lat === null ? null : Number(lat),
      addressLng: lng === null ? null : Number(lng),
    };
  });
}

// FR6: is this email already used by a different account? (ignoring upper/lower case)
export async function emailTakenByOther(email: string, userId: string): Promise<boolean> {
  return withConnection(async (connection) => {
    const result = await connection.execute(
      `SELECT id FROM users WHERE LOWER(email) = LOWER(:email) AND id <> :userId`,
      { email, userId }
    );
    return (result.rows as unknown[][]).length > 0;
  });
}

// FR6, FR36: the profile fields a user may change (the ID and the credit balance are not among them)
export interface ProfileChanges {
  name?: string;
  email?: string;
  phone?: string;
  addressLat?: number;
  addressLng?: number;
  notifyOptIn?: boolean;
}

// FR6, FR28, FR36: save the changed fields. Only fixed column names are joined into the SQL; every value is a
// bind variable. Returns false if Oracle's UNIQUE rule refused the email (taken at the same moment).
export async function updateProfile(userId: string, changes: ProfileChanges): Promise<boolean> {
  const columns: Record<keyof ProfileChanges, string> = {
    name: "name", email: "email", phone: "phone",
    addressLat: "address_lat", addressLng: "address_lng", notifyOptIn: "notify_opt_in",
  };
  const sets: string[] = [];
  const binds: Record<string, string | number> = { userId };
  for (const key of Object.keys(columns) as (keyof ProfileChanges)[]) {
    const value = changes[key];
    if (value === undefined) continue;
    sets.push(`${columns[key]} = :${key}`);
    binds[key] = typeof value === "boolean" ? (value ? 1 : 0) : value;
  }
  if (sets.length === 0) return true;

  return withConnection(async (connection) => {
    try {
      await connection.execute(`UPDATE users SET ${sets.join(", ")} WHERE id = :userId`, binds, { autoCommit: true });
      return true;
    } catch (err) {
      if ((err as { errorNum?: number }).errorNum === 1) return false; // ORA-00001: unique constraint
      throw err;
    }
  });
}

// FR34: link a Discord account (after Discord confirmed who the user is), or unlink it with null
export async function setDiscordAccount(userId: string, account: { id: string; username: string } | null): Promise<void> {
  return withConnection(async (connection) => {
    await connection.execute(
      `UPDATE users SET discord_user_id = :discordId, discord_username = :discordName WHERE id = :userId`,
      { discordId: account?.id ?? null, discordName: account?.username ?? null, userId },
      { autoCommit: true }
    );
  });
}
