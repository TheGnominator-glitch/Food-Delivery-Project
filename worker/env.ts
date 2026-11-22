// Loads .env.local before anything else reads it (in production the variables come from the server)
import dotenv from "dotenv";
dotenv.config({ path: ".env.local", quiet: true });
