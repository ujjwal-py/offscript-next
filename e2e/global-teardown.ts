import { unlink } from "node:fs/promises";
import path from "node:path";
import { Client } from "pg";
import { databaseUrl, loadEnv } from "./env";

/** Every account the suite creates uses this prefix (see `newTestUser`). */
export const TEST_EMAIL_PATTERN = "e2e-%@offscript.dev";

/**
 * Remove users created by the suite, plus their posts and likes.
 *
 * The app has no delete-user endpoint and the schema has no cascading
 * deletes, so this is the only way to leave the database as it was found.
 * It runs even after failures, which is where most leftovers come from.
 * Only rows matching the `e2e-…@offscript.dev` pattern are touched.
 */
export default async function globalTeardown(): Promise<void> {
  loadEnv();

  const client = new Client({ connectionString: databaseUrl() });

  try {
    await client.connect();
  } catch {
    // Setup already reported an unreachable database; nothing to clean.
    return;
  }

  try {
    const { rows: posts } = await client.query<{ imageUrl: string | null }>(
      `SELECT "imageUrl" FROM "Posts"
        WHERE "authorId" IN (SELECT id FROM "User" WHERE email LIKE $1)`,
      [TEST_EMAIL_PATTERN]
    );

    const uploadRoot = path.resolve(
      __dirname,
      "..",
      process.env.UPLOAD_DIR || "uploads"
    );
    await Promise.all(
      posts.map(async ({ imageUrl }) => {
        const fileName = imageUrl?.startsWith("/uploads/")
          ? imageUrl.slice("/uploads/".length)
          : null;
        if (!fileName || fileName.includes("/") || fileName.includes("..")) {
          return;
        }
        const target = path.resolve(uploadRoot, fileName);
        if (!target.startsWith(uploadRoot + path.sep)) return;
        await unlink(target).catch(() => undefined);
      })
    );

    await client.query("BEGIN");
    await client.query(
      `DELETE FROM "Likes"
        WHERE "userId" IN (SELECT id FROM "User" WHERE email LIKE $1)
           OR "postId" IN (
                SELECT id FROM "Posts"
                 WHERE "authorId" IN (SELECT id FROM "User" WHERE email LIKE $1)
              )`,
      [TEST_EMAIL_PATTERN]
    );
    await client.query(
      `DELETE FROM "Posts"
        WHERE "authorId" IN (SELECT id FROM "User" WHERE email LIKE $1)`,
      [TEST_EMAIL_PATTERN]
    );
    await client.query(`DELETE FROM "User" WHERE email LIKE $1`, [
      TEST_EMAIL_PATTERN,
    ]);
    await client.query("COMMIT");
  } finally {
    await client.end();
  }
}
