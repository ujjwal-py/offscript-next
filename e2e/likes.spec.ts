import { expect, test } from "@playwright/test";
import { newTestUser, signUpViaApi } from "./helpers";

test.describe("likes", () => {
  test("likes a published post, keeps the like after reload, then unlikes it", async ({
    page,
  }) => {
    // A brand-new account has never liked anything, so the first card always
    // starts in the "Like post" state.
    await signUpViaApi(page.request, newTestUser());

    await page.goto("/home");
    await expect(page.getByRole("heading", { name: "Home Feed" })).toBeVisible();

    const cards = page.locator(
      'button[data-slot="post-dialog-trigger"]:visible'
    );
    await expect(cards.first()).toBeVisible();

    await cards.first().click();
    const dialog = page.getByRole("dialog");
    const title = await dialog.locator("h1").innerText();
    expect(title.length).toBeGreaterThan(0);

    // --- Like -----------------------------------------------------------
    await dialog.getByRole("button", { name: "Like post" }).click();
    await expect(dialog.getByRole("button", { name: "Unlike post" })).toBeVisible();
    await expect(page.getByText("Post Liked")).toBeVisible();

    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toBeHidden();

    // --- The like survives a full page load ----------------------------
    await page.reload();
    const likedCard = cards.filter({ hasText: title }).first();
    await expect(likedCard).toBeVisible();

    await likedCard.click();
    await expect(dialog.getByRole("button", { name: "Unlike post" })).toBeVisible();

    // --- Unlike ---------------------------------------------------------
    await dialog.getByRole("button", { name: "Unlike post" }).click();
    await expect(dialog.getByRole("button", { name: "Like post" })).toBeVisible();
    await expect(page.getByText("Post Unliked")).toBeVisible();

    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toBeHidden();
  });
});
