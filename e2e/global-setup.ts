import { Client } from "pg";
import { databaseUrl, describeDatabaseHost, loadEnv } from "./env";

/**
 * Fail fast, before any browser work, when the database the app needs is not
 * available or has never been seeded. Without this the first test just times
 * out on an empty/erroring feed, which is much harder to diagnose.
 */
export default async function globalSetup(): Promise<void> {
  loadEnv();

  const url = databaseUrl();
  const client = new Client({ connectionString: url });

  try {
    await client.connect();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Cannot reach Postgres at ${describeDatabaseHost(url)}.\n` +
        "Start the dev database first:  npm run docker:db\n" +
        `Original error: ${detail}`
    );
  }

  try {
    const { rows } = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM "Posts" WHERE status = 'PUBLISHED'`
    );

    if (rows[0].count === 0) {
      throw new Error(
        "The database has no published posts, so the likes feed is empty.\n" +
          "Seed it once with:  npm run db:seed"
      );
    }
  } finally {
    await client.end();
  }
}
