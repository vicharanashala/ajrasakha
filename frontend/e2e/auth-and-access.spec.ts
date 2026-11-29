import { expect, test } from "@playwright/test";

test.describe("ACE public access", () => {
  test("renders the sign-in form", async ({ page }) => {
    await page.goto("/auth");

    await expect(page).toHaveTitle(/Ajrasakha - Review system/i);
    await expect(page.getByText("Welcome Back", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Email Address")).toBeVisible();
    await expect(page.getByLabel("Password")).toBeVisible();
    await expect(page.getByRole("button", { name: /sign in/i })).toBeVisible();
  });

  test("shows validation errors for an empty sign-in request", async ({ page }) => {
    await page.goto("/auth");
    await page.getByRole("button", { name: /sign in/i }).click();

    await expect(page.getByText(/email is required/i)).toBeVisible();
    await expect(page.getByText(/password is required/i)).toBeVisible();
  });

  test("protects chatbot analytics from unauthenticated access", async ({ page }) => {
    await page.goto("/chatbot?source=annam&view=dashboard&user=all");

    await expect(page).toHaveURL(/\/auth$/);
    await expect(page.getByText("Welcome Back", { exact: true })).toBeVisible();
  });
});
