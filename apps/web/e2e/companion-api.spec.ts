import { expect, test } from "./fixtures";

/**
 * Mille's companion API ships dark. Without `MILLE_ENABLED` the routes must be
 * indistinguishable from paths that do not exist, whatever the method. The
 * suite's server is started with the flag explicitly empty (playwright.config).
 */
test("companion API routes answer 404 while MILLE_ENABLED is unset", async ({ request }) => {
  const responses = [
    await request.get("/api/companion/status"),
    await request.post("/api/companion/status"),
    await request.get("/api/companion/ask"),
    await request.post("/api/companion/ask", { data: { question: "Who are you?" } }),
  ];
  for (const response of responses) {
    expect(response.status()).toBe(404);
    expect(response.headers()["set-cookie"]).toBeUndefined();
  }
});
