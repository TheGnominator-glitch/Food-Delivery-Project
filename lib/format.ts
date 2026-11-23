import { COP_PER_CREDIT } from "./constants";

// Shared wording for the pages and the Discord messages, so every amount reads the same everywhere

// Prices are in credits: "1 credit", "2 credits"
export const formatCredits = (n: number) => `${n} ${n === 1 ? "credit" : "credits"}`;

// FR21: a credit amount's price in pesos, e.g. "25.000 COP"
export const formatCop = (credits: number) => `${(credits * COP_PER_CREDIT).toLocaleString("es-CO")} COP`;

// The first word of a full name, for greetings
export const firstName = (fullName: string) => fullName.trim().split(/\s+/)[0];
