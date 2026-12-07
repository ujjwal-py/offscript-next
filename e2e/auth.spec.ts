import { expect, test } from "@playwright/test";
import {
  newTestUser,
  signOutViaApi,
  signUpViaApi,
} from "./helpers";

test.describe("authentication", () => {
  test("signs up through the form and lands on the feed", async ({ page }) => {
    const user = newTestUser();

    await page.goto("/auth");
    await expect(page.getByText("Create an account")).toBeVisible();

    await page.getByLabel("Username").fill(user.username);
    await page.getByLabel("Email").fill(user.email);
    await page.getByLabel("Password").fill(user.password);
    await page.getByRole("button", { name: "Sign up", exact: true }).click();

    await expect(page).toHaveURL(/\/home$/);
    await expect(page.getByRole("heading", { name: "Home Feed" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Profile" })).toBeVisible();
  });

  test("signs in with an existing account", async ({ page }) => {
    const user = newTestUser();
    await signUpViaApi(page.request, user);
    await signOutViaApi(page.request);

    await page.goto("/auth");
    await page.getByRole("button", { name: "Already registered? Sign in" }).click();
    await expect(page.getByText("Welcome back")).toBeVisible();

    await page.getByLabel("Email").fill(user.email);
    await page.getByLabel("Password").fill(user.password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();

    await expect(page).toHaveURL(/\/home$/);
    await expect(page.getByRole("heading", { name: "Home Feed" })).toBeVisible();
  });

  test("signs out from the profile page", async ({ page }) => {
    const user = newTestUser();
    await signUpViaApi(page.request, user);

    await page.goto("/profile");
    await expect(page.getByText(`Welcome, ${user.username}`)).toBeVisible();

    await page.getByRole("button", { name: "Logout" }).click();
    await expect(page).toHaveURL(/\/auth$/);
  });

  test("redirects a signed-out visitor away from protected pages", async ({ page }) => {
    await page.goto("/my-posts");
    await expect(page).toHaveURL(/\/auth$/);

    await page.goto("/profile");
    await expect(page).toHaveURL(/\/auth$/);
  });
});
