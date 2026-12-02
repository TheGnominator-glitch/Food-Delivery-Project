// Loads .env.local before anything else reads it
import dotenv from "dotenv";
dotenv.config({ path: ".env.local", quiet: true });
