import oracledb, { type Connection, type Pool } from "oracledb";

// Database credentials, read from .env.local so they never appear in the code
const dbConfig = {
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  connectString: process.env.DB_CONNECT_STRING,
};

// NFR1: the website and the timer share a pool of open connections instead of opening a new one for every
// request. Connections open as needed (up to 10), close after a minute unused, and a request waits at most
// 10 seconds for a free one. The pool opens no connection when it is created, so it can start while Oracle is down.
// Opening a connection gives up after 5 seconds to reach Oracle's address, or 8 in all, so when Oracle cannot be
// reached the log names the address that failed instead of only saying the 10-second wait ran out.
const POOL_SETTINGS = {
  poolAlias: "foodie", poolMin: 0, poolMax: 10, poolIncrement: 1, poolTimeout: 60, queueTimeout: 10000,
  transportConnectTimeout: 5, connectTimeout: 8,
};

// Kept on globalThis so hot reloading in development reuses the same pool instead of opening another
const globalForDb = globalThis as unknown as { foodiePool?: Promise<Pool> };

// The timer turns the pool on at start; inside the website (NEXT_RUNTIME is set) it is always on.
// One-off scripts (tests, seed) keep single connections, so they can exit as soon as they finish.
let poolEnabled = false;
export function enablePool() {
  poolEnabled = true;
}

// Creates the pool the first time it is needed. If that fails, it is forgotten, so the next request tries again.
function getPool(): Promise<Pool> {
  if (!globalForDb.foodiePool) {
    globalForDb.foodiePool = oracledb.createPool({ ...dbConfig, ...POOL_SETTINGS }).catch((err) => {
      globalForDb.foodiePool = undefined;
      throw err;
    });
  }
  return globalForDb.foodiePool;
}

// Opens an Oracle connection (from the pool when it is on); every repository gets its connection from here
export async function getConnection(): Promise<Connection> {
  try {
    const pooled = poolEnabled || process.env.NEXT_RUNTIME !== undefined;
    return pooled ? await (await getPool()).getConnection() : await oracledb.getConnection(dbConfig);
  } catch (err) {
    console.error("Could not connect to Oracle:", err);
    throw err;
  }
}

// Closes the pool, waiting up to 10 seconds for connections in use (the timer calls this when it stops)
export async function closePool(): Promise<void> {
  const pending = globalForDb.foodiePool;
  globalForDb.foodiePool = undefined;
  if (!pending) return;
  const pool = await pending.catch(() => undefined); // a pool that failed to open has nothing to close
  if (pool) await pool.close(10);
}

// Runs some database work on its own connection and always closes it afterwards, even when the work
// fails. Closing without a commit rolls back anything not committed, so a transaction that stops
// halfway changes nothing. A pooled connection goes back to the pool instead of closing.
export async function withConnection<T>(work: (connection: Connection) => Promise<T>): Promise<T> {
  const connection = await getConnection();
  try {
    return await work(connection);
  } finally {
    await connection.close();
  }
}
