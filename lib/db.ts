import oracledb, { type Connection } from "oracledb";

// Database credentials, read from .env.local so they never appear in the code
const dbConfig = {
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  connectString: process.env.DB_CONNECT_STRING,
};

// Opens an Oracle connection; every repository gets its connection from here
export async function getConnection(): Promise<Connection> {
  try {
    return await oracledb.getConnection(dbConfig);
  } catch (err) {
    console.error("Could not connect to Oracle:", err);
    throw err;
  }
}

// Runs some database work on its own connection and always closes it afterwards, even when the work
// fails. Closing without a commit rolls back anything not committed, so a transaction that stops
// halfway changes nothing.
export async function withConnection<T>(work: (connection: Connection) => Promise<T>): Promise<T> {
  const connection = await getConnection();
  try {
    return await work(connection);
  } finally {
    await connection.close();
  }
}
