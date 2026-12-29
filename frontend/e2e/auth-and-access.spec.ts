import { expect, test } from "@playwright/test";

const protectedRoutes = [
  "/",
  "/home",
  "/chatbot?source=annam&view=dashboard&user=all",
  "/pae-expert",
  "/audit",
];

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

  test("shows validation error for an invalid email format", async ({ page }) => {
    await page.goto("/auth");

    await page.getByLabel("Email Address").fill("not-an-email");
    await page.getByLabel("Password").fill("somepassword123");
    await page.waitForTimeout(300);
    await page.getByRole("button", { name: /sign in/i }).click();
    await page.waitForTimeout(1000);

    await expect(page).toHaveURL(/\/auth$/);
  });

  test("shows the forgot password link", async ({ page }) => {
    await page.goto("/auth");

    await expect(page.getByRole("button", { name: /forgot password/i })).toBeVisible();
  });

  test("switches to the sign-up view", async ({ page }) => {
    await page.goto("/auth");

    await page.getByRole("button", { name: /switch to signup/i }).click();

    await expect(page.getByText(/create account|sign up/i)).toBeVisible();
  });

  for (const route of protectedRoutes) {
    test(`protects ${route} from unauthenticated access`, async ({ page }) => {
      await page.goto(route);

      await expect(page).toHaveURL(/\/auth$/);
      await expect(page.getByText("Welcome Back", { exact: true })).toBeVisible();
    });
  }
});
