import { test, expect } from "@playwright/test";
import type { APIRequestContext } from "@playwright/test";
import { loginAs } from "../helpers/auth";

/**
 * Contract tests for Settings > Branding (integrations.manage -- owner
 * only). Real shapes read from source (never modified):
 *   apps/web/src/app/api/settings/branding/route.ts             (PATCH -- name/tagline/opacity)
 *   apps/web/src/app/api/settings/branding/logo/route.ts        (POST multipart, DELETE -- max 1MB, png/jpg/webp/gif)
 *   apps/web/src/app/api/settings/branding/background/route.ts  (POST multipart, DELETE -- max 5MB, png/jpg/webp/gif)
 *
 * A minimal 1x1 transparent PNG is used as a real, valid image fixture
 * (67-byte standard PNG) rather than a fabricated "image" -- it is genuinely
 * decodable image bytes, just not a photo.
 */

const ONE_PX_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

test.describe("Branding endpoints (unauthenticated)", () => {
  test("PATCH /api/settings/branding requires auth", async ({ request }) => {
    const res = await request.patch("/api/settings/branding", { data: { app_name: "x" } });
    expect(res.status()).toBe(401);
  });

  test("POST /api/settings/branding/logo requires auth", async ({ request }) => {
    const res = await request.post("/api/settings/branding/logo", {
      multipart: { file: { name: "logo.png", mimeType: "image/png", buffer: ONE_PX_PNG } },
    });
    expect(res.status()).toBe(401);
  });
});

test.describe("Branding mutations (owner -- integrations.manage)", () => {
  test.skip(
    !process.env.TEST_OWNER_EMAIL && !process.env.TEST_MANAGER_EMAIL,
    "Requires TEST_OWNER_EMAIL/PASSWORD (or TEST_MANAGER_EMAIL/PASSWORD if that account is also an owner) -- see tests/.env.example.",
  );

  let ownerRequest: APIRequestContext;

  test.beforeAll(async ({ playwright, baseURL }) => {
    const email = process.env.TEST_OWNER_EMAIL ?? process.env.TEST_MANAGER_EMAIL!;
    const password = process.env.TEST_OWNER_PASSWORD ?? process.env.TEST_MANAGER_PASSWORD!;
    const browser = await playwright.chromium.launch();
    ownerRequest = await loginAs(browser, baseURL, email, password);
    await browser.close();
  });

  test.afterAll(async () => {
    await ownerRequest?.dispose();
  });

  test("PATCH rejects an empty app_name", async () => {
    const res = await ownerRequest.patch("/api/settings/branding", { data: { app_name: "" } });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error?.code).toBe("VALIDATION_ERROR");
  });

  test("PATCH rejects a tagline over 120 chars", async () => {
    const res = await ownerRequest.patch("/api/settings/branding", {
      data: { app_name: "QA Audit Co", app_tagline: "x".repeat(121) },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error?.code).toBe("VALIDATION_ERROR");
  });

  test("POST logo rejects a non-image file (BAD_TYPE)", async () => {
    const res = await ownerRequest.post("/api/settings/branding/logo", {
      multipart: { file: { name: "logo.txt", mimeType: "text/plain", buffer: Buffer.from("not an image") } },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error?.code).toBe("BAD_TYPE");
  });

  test("POST logo rejects a file over 1MB (TOO_LARGE)", async () => {
    const oversized = Buffer.concat([ONE_PX_PNG, Buffer.alloc(1024 * 1024 + 1)]);
    const res = await ownerRequest.post("/api/settings/branding/logo", {
      multipart: { file: { name: "logo.png", mimeType: "image/png", buffer: oversized } },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error?.code).toBe("TOO_LARGE");
  });

  test("POST background rejects an SVG (deliberately excluded -- XSS risk per route comment)", async () => {
    const res = await ownerRequest.post("/api/settings/branding/background", {
      multipart: {
        file: { name: "bg.svg", mimeType: "image/svg+xml", buffer: Buffer.from("<svg></svg>") },
      },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error?.code).toBe("BAD_TYPE");
  });

  test("POST background rejects a file over 5MB (TOO_LARGE)", async () => {
    const oversized = Buffer.concat([ONE_PX_PNG, Buffer.alloc(5 * 1024 * 1024 + 1)]);
    const res = await ownerRequest.post("/api/settings/branding/background", {
      multipart: { file: { name: "bg.png", mimeType: "image/png", buffer: oversized } },
    });

    // Two legitimate outcomes, depending on where the request is served from:
    //   400 TOO_LARGE -- the route's own size guard ran (local/self-hosted).
    //   413           -- the platform rejected the body at the edge before the
    //                    handler was ever invoked. Vercel caps a serverless
    //                    request body at ~4.5MB, which is BELOW this route's
    //                    own 5MB limit, so on Vercel the 400 path is
    //                    unreachable for a payload this size.
    // Either way the oversized upload is refused, which is what this asserts.
    expect([400, 413]).toContain(res.status());

    if (res.status() === 400) {
      const body = await res.json();
      expect(body.error?.code).toBe("TOO_LARGE");
    }
  });

  test("POST logo with no file field is rejected (NO_FILE)", async () => {
    const res = await ownerRequest.post("/api/settings/branding/logo", {
      multipart: { not_file: "irrelevant" },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(["NO_FILE", "INVALID_FORM"]).toContain(body.error?.code);
  });
});

test.describe("Branding write is denied to a view-only account", () => {
  test.skip(!process.env.TEST_USER_EMAIL, "Requires TEST_USER_EMAIL/TEST_USER_PASSWORD -- see tests/.env.example.");

  let authedRequest: APIRequestContext;

  test.beforeAll(async ({ playwright, baseURL }) => {
    const browser = await playwright.chromium.launch();
    authedRequest = await loginAs(browser, baseURL, process.env.TEST_USER_EMAIL!, process.env.TEST_USER_PASSWORD!);
    await browser.close();
  });

  test.afterAll(async () => {
    await authedRequest?.dispose();
  });

  test("PATCH /api/settings/branding is 403 for a non-owner (integrations.manage)", async () => {
    const res = await authedRequest.patch("/api/settings/branding", { data: { app_name: "Should be denied" } });
    expect(res.status()).toBe(403);
    const body = await res.json();
    expect(body.error?.code).toBe("FORBIDDEN");
  });
});
