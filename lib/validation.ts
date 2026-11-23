import { MAX_CREDIT_PURCHASE, MAX_ITEM_QUANTITY, MIN_CREDIT_PURCHASE, MIN_ITEM_QUANTITY } from "./constants";

// A database id sent in a request: a positive whole number
export const isId = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value > 0;

// A list of ids with no repeats
export const isIdList = (value: unknown): value is number[] =>
  Array.isArray(value) && value.every(isId) && new Set(value).size === value.length;

// FR14: a quantity from 1 to 20
export const isQuantity = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) &&
  value >= MIN_ITEM_QUANTITY && value <= MAX_ITEM_QUANTITY;

// FR21: a credit purchase: whole credits from 1 to 1000 (checked by both credit pages before paying)
export const isCreditAmount = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) &&
  value >= MIN_CREDIT_PURCHASE && value <= MAX_CREDIT_PURCHASE;

// A whole number written in a URL (an id, or the credit amount): digits only, so "0x10", "1e3" or " 7" are
// refused instead of being read as 16, 1000 or 7. Returns the number, or null if it is not a positive whole number.
export function parseWholeNumber(text: string | null | undefined): number | null {
  if (!text || !/^\d{1,15}$/.test(text)) return null;
  const n = Number(text);
  return isId(n) ? n : null;
}

// An id written in a URL path or query
export const parseId = parseWholeNumber;

// A coordinate written in a URL query; a missing or blank value is NaN (never 0), so validation refuses it
export const parseCoordinate = (text: string | null): number => (text === null || text.trim() === "" ? NaN : Number(text));
