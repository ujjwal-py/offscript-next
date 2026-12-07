import path from "node:path";

/**
 * Load the repo `.env` into process.env for the Playwright runner itself.
 *
 * The app's dev server gets these variables from Next.js, but global setup and
 * teardown talk to Postgres directly, so they need DATABASE_URL here.
 * Existing environment variables win (Node does not overwrite them).
 */
export function loadEnv(): void {
  try {
    process.loadEnvFile(path.resolve(__dirname, "..", ".env"));
  } catch {
    // No .env: fall back to whatever is already exported in the shell.
  }
}

/** DATABASE_URL, or a message explaining how to provide it. */
export function databaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error(
      "DATABASE_URL is not set.\n" +
        "Copy the template and fill it in:  cp .env.example .env"
    );
  }
  return url;
}

/** `postgresql://user:pass@host:5432/db` -> `host:5432` (password omitted). */
export function describeDatabaseHost(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname}:${parsed.port || "5432"}`;
  } catch {
    return "the configured database";
  }
}
