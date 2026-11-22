// The rules for account fields, shared by signup (FR1) and profile editing (FR6), so the two can never disagree

// NFR5: accepted email and phone formats
export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const PHONE_REGEX = /^\+?[0-9]{7,15}$/;

// Maximum field lengths, taken from the users table columns
export const MAX_LENGTH = { id: 20, name: 120, email: 120 };

// FR1, FR6: a name made only of spaces counts as missing
export const isBlank = (value: unknown) => typeof value === "string" && value.trim() === "";
