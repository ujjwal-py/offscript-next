import { expect, test, type Page } from "@playwright/test";
import {
  newTestUser,
  sampleImage,
  signUpViaApi,
} from "./helpers";

const POST_RESPONSE_PATH = "/v1/post";

/** The full-screen post form rendered inside the Base UI dialog. */
function postDialog(page: Page) {
  return page.getByRole("dialog");
}

/** The button that a feed/draft card is wrapped in (it opens the dialog). */
function postCard(page: Page, title: string) {
  return page
    .locator('button[data-slot="post-dialog-trigger"]:visible')
    .filter({ hasText: title });
}

test.describe("posts", () => {
  test.beforeEach(async ({ page }) => {
    // Every test gets its own account, so the drafts list starts empty.
    await signUpViaApi(page.request, newTestUser());
    await page.goto("/my-posts");
    await expect(page.getByRole("heading", { name: "Drafted Posts" })).toBeVisible();
  });

  test("creates a draft with an image, edits it, then deletes it", async ({
    page,
  }) => {
    const title = `e2e draft ${Date.now()}`;
    const editedTitle = `${title} edited`;

    await page.getByRole("button", { name: "Create New Post" }).click();
    const dialog = postDialog(page);
    await expect(dialog.getByText("Create Post", { exact: true })).toBeVisible();

    await dialog.locator("#post-title").fill(title);
    await dialog.locator("#post-description").fill("A post created by the e2e suite.");
    await dialog.locator("#post-tags").fill("e2e");
    await dialog.locator("#post-tags").press("Enter");
    await dialog.locator("#post-tags").fill("happy-path");
    await dialog.locator("#post-tags").press("Enter");
    await expect(dialog.getByText("#e2e", { exact: true })).toBeVisible();
    await expect(dialog.getByText("#happy-path", { exact: true })).toBeVisible();

    await dialog.locator("#post-image").setInputFiles(sampleImage());
    await expect(dialog.getByText("sample.png")).toBeVisible();

    const createResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === POST_RESPONSE_PATH
    );
    await dialog.getByRole("button", { name: "Save draft", exact: true }).click();

    const createdResponse = await createResponse;
    expect(createdResponse.ok()).toBeTruthy();
    const created = (await createdResponse.json()) as {
      id: string;
      title: string;
      status: string;
      tags: string[];
      imageUrl: string;
    };

    expect(created.title).toBe(title);
    expect(created.status).toBe("DRAFT");
    expect(created.tags).toEqual(expect.arrayContaining(["e2e", "happy-path"]));
    expect(created.imageUrl).toMatch(/^\/uploads\/[0-9a-f-]+\.webp$/);

    await expect(page.getByText("Post created Successfully")).toBeVisible();
    await expect(dialog).toBeHidden();

    const card = postCard(page, title);
    await expect(card).toBeVisible();
    await expect(card.getByText("DRAFT", { exact: true })).toBeVisible();

    // The upload is served from disk and re-encoded as WebP.
    const image = await page.request.get(created.imageUrl);
    expect(image.status()).toBe(200);
    expect(image.headers()["content-type"]).toContain("image/webp");

    // --- Update ---------------------------------------------------------
    await card.click();
    await expect(dialog.getByText("Update Post", { exact: true })).toBeVisible();
    await expect(dialog.locator("#post-title")).toHaveValue(title);

    await dialog.locator("#post-title").fill(editedTitle);
    await dialog
      .locator("#post-description")
      .fill("The description was changed by the e2e suite.");
    await dialog.getByRole("button", { name: "Save draft", exact: true }).click();

    await expect(dialog).toBeHidden();
    const editedCard = postCard(page, editedTitle);
    await expect(editedCard).toBeVisible();

    // --- Delete ---------------------------------------------------------
    await editedCard.click();
    await expect(dialog.locator("#post-title")).toHaveValue(editedTitle);
    await expect(dialog.locator("#post-description")).toHaveValue(
      "The description was changed by the e2e suite."
    );
    await dialog.getByRole("button", { name: "Delete", exact: true }).click();

    await expect(page.getByText("post has been deleted")).toBeVisible();
    await expect(dialog).toBeHidden();
    await expect(postCard(page, editedTitle)).toHaveCount(0);
    await expect(page.getByText("No drafts or pending posts found.")).toBeVisible();

    // Deleting the post also deletes its image from disk.
    const deletedImage = await page.request.get(created.imageUrl);
    expect(deletedImage.status()).toBe(404);
  });

  test("submits a post for review", async ({ page }) => {
    const title = `e2e pending ${Date.now()}`;

    await page.getByRole("button", { name: "Create New Post" }).click();
    const dialog = postDialog(page);
    await dialog.locator("#post-title").fill(title);
    await dialog.locator("#post-description").fill("A post submitted for review.");

    await dialog.getByRole("radio", { name: "Submit for review" }).click();
    await dialog
      .getByRole("button", { name: "Submit for review", exact: true })
      .click();

    await expect(page.getByText("Post created Successfully")).toBeVisible();
    await expect(dialog).toBeHidden();

    const card = postCard(page, title);
    await expect(card).toBeVisible();
    await expect(card.getByText("PENDING", { exact: true })).toBeVisible();
  });

  test("search finds a draft by title", async ({ page }) => {
    const title = `e2e searchable ${Date.now()}`;

    await page.getByRole("button", { name: "Create New Post" }).click();
    const dialog = postDialog(page);
    await dialog.locator("#post-title").fill(title);
    await dialog.locator("#post-description").fill("A draft used by the search test.");
    await dialog.getByRole("button", { name: "Save draft", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(postCard(page, title)).toBeVisible();

    await page.getByPlaceholder("Search drafts...").fill(title);

    await expect(page).toHaveURL(/[?&]q=/);
    await expect(postCard(page, title)).toBeVisible();
  });
});
