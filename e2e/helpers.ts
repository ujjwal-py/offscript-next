import { randomUUID } from "node:crypto";
import type { APIRequestContext } from "@playwright/test";

/** Password used by every account the suite creates. */
export const TEST_PASSWORD = "e2e-password-123";

export type TestUser = {
  username: string;
  email: string;
  password: string;
};

/**
 * A fresh account for one test. The `e2e-` email prefix is load-bearing:
 * `global-teardown.ts` deletes exactly those users (and their posts/likes)
 * after the run, since the app has no delete-user endpoint.
 */
export function newTestUser(prefix = "e2e"): TestUser {
  const suffix = `${Date.now().toString(36)}${randomUUID().slice(0, 6)}`;
  return {
    username: `${prefix}${suffix}`,
    email: `${prefix}-${suffix}@offscript.dev`,
    password: TEST_PASSWORD,
  };
}

async function expectOk(response: Awaited<ReturnType<APIRequestContext["post"]>>, action: string) {
  if (!response.ok()) {
    throw new Error(
      `${action} failed with ${response.status()}: ${await response.text()}`
    );
  }
  return response;
}

/** Create an account through the API (sets the auth cookie on the context). */
export async function signUpViaApi(request: APIRequestContext, user: TestUser) {
  const response = await expectOk(
    await request.post("/v1/signup", { data: user }),
    `Sign up ${user.email}`
  );
  return response.json();
}

/** Clear the auth cookie through the API. */
export async function signOutViaApi(request: APIRequestContext) {
  await expectOk(await request.post("/v1/logout"), "Sign out");
}

/** A 64x64 PNG used for upload tests (blue square, ~200 bytes). */
const SAMPLE_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAT0lEQVR42u3PQQkAAAgEsGtkNPu/NIJvYbACS/W8FgEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQGBywKuf9F4lbtCzwAAAABJRU5ErkJggg==";

export function sampleImage() {
  return {
    name: "sample.png",
    mimeType: "image/png",
    buffer: Buffer.from(SAMPLE_PNG, "base64"),
  };
}
