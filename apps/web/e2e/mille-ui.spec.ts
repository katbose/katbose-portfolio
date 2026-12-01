import type { Locator, Page, Route } from "@playwright/test";
import { expect, test, waitForHydration } from "./fixtures";

/**
 * Mille's dialog, end to end in a real browser. The cat is rendered only by
 * builds made with `MILLE_ENABLED` set, so this spec skips otherwise. The API
 * is mocked here, which keeps these tests independent of the runtime flag (the
 * suite's server keeps it off; companion-api.spec.ts checks that side).
 */

const TRIGGER = 'button[aria-haspopup="dialog"]';

const status = (remaining: number, challengeSiteKey: string | null = null) => ({
  enabled: true,
  available: true,
  identified: remaining < 3,
  limit: 3,
  remaining,
  resetAt: "2026-12-01T00:00:00.000Z",
  challengeSiteKey,
});

const ndjson = (events: object[]) => events.map((event) => `${JSON.stringify(event)}\n`).join("");

interface AskBody {
  question: string;
  contextToken?: string;
  visitorId?: string;
  turnstileToken?: string;
}

async function mockCompanion(
  page: Page,
  answer: (body: AskBody) => object[],
  remaining = 3,
  challengeSiteKey: string | null = null,
) {
  const asked: string[] = [];
  await page.route("**/api/companion/status", (route: Route) =>
    route.fulfill({ json: status(remaining, challengeSiteKey) }),
  );
  await page.route("**/api/companion/ask", (route: Route) => {
    const body = route.request().postDataJSON() as AskBody;
    asked.push(body.question);
    return route.fulfill({
      status: 200,
      contentType: "application/x-ndjson; charset=utf-8",
      body: ndjson(answer(body)),
    });
  });
  return asked;
}

const answered = (text: string): object[] => [
  { type: "start", remaining: 2 },
  { type: "delta", text: text.slice(0, 10) },
  { type: "delta", text: text.slice(10) },
  {
    type: "done",
    status: "answer",
    remaining: 2,
    links: [{ label: "Projects", href: "/projects" }],
    contextToken: "v1.mock.token",
  },
];

/** The visible strip of the tucked cat: her tail, at the left of the button. */
const TAIL = { position: { x: 10, y: 40 } };

/**
 * Loads the home page with Mille. Unless `intro` is asked for, the session's
 * intro (plan §5.1) counts as already seen, so she starts and stays tucked.
 */
async function findMille(page: Page, { intro = false } = {}) {
  if (!intro) await page.addInitScript(() => sessionStorage.setItem("mille.intro", "1"));
  await page.goto("/");
  await waitForHydration(page);
  const trigger = page.locator(TRIGGER);
  test.skip((await trigger.count()) === 0, "built without MILLE_ENABLED");
  return trigger;
}

/** The quota badge (plan §10.2): just the number, explained by its name. */
const badge = (dialog: Locator, remaining: number) =>
  dialog.getByRole("button", { name: `${remaining} of 3 questions left today` });

async function openMille(page: Page) {
  const trigger = await findMille(page);
  await expect(page.locator("dialog")).toHaveCount(0);
  await trigger.hover(TAIL);
  await expect(trigger).toHaveAttribute("data-tucked", "false");
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Mille" });
  await expect(dialog).toBeVisible();
  return { trigger, dialog };
}

/** Whether the element lies wholly inside the viewport. */
async function onScreen(page: Page, selector: string): Promise<boolean> {
  return page.evaluate((s) => {
    const box = document.querySelector(s)?.getBoundingClientRect();
    return !!box && box.left >= 0 && box.right <= window.innerWidth + 0.5;
  }, selector);
}

test.describe("Mille's tail (plan §5)", () => {
  test("rests tucked past the right edge, its tail wiggling every five seconds", async ({
    page,
  }) => {
    const trigger = await findMille(page);
    await expect(trigger).toHaveAttribute("data-tucked", "true");
    expect(await onScreen(page, TRIGGER)).toBe(false);
    const box = await trigger.boundingBox();
    expect(box && box.x < (page.viewportSize()?.width ?? 0)).toBe(true);
    const cycles = await trigger.evaluate((element) =>
      element.getAnimations({ subtree: true }).map((a) => a.effect?.getTiming().duration),
    );
    expect(cycles).toContain(5000);
  });

  test("a mouse on her tail brings her out; she tucks away after it leaves", async ({ page }) => {
    const trigger = await findMille(page);
    await trigger.hover(TAIL);
    await expect(trigger).toHaveAttribute("data-tucked", "false");
    await expect.poll(() => onScreen(page, TRIGGER)).toBe(true);
    await page.mouse.move(10, 10);
    await expect(trigger).toHaveAttribute("data-tucked", "true", { timeout: 6000 });
  });

  test("the keyboard opens her directly", async ({ page }) => {
    const trigger = await findMille(page);
    await trigger.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog", { name: "Mille" })).toBeVisible();
  });

  test("with reduced motion, nothing moves", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const trigger = await findMille(page);
    const motion = await trigger.evaluate((element) => ({
      running: element.getAnimations({ subtree: true }).length,
      transition: getComputedStyle(element).transitionProperty,
    }));
    expect(motion).toEqual({ running: 0, transition: "none" });
  });

  test("comes out once a session after the page settles, then tucks away (plan §5.1)", async ({
    page,
  }) => {
    const trigger = await findMille(page, { intro: true });
    await expect(trigger).toHaveAttribute("data-tucked", "true");
    await expect(trigger).toHaveAttribute("data-tucked", "false", { timeout: 5000 });
    await expect(trigger).toHaveAttribute("data-tucked", "true", { timeout: 6000 });

    await page.reload();
    await waitForHydration(page);
    await page.waitForTimeout(3000);
    await expect(trigger).toHaveAttribute("data-tucked", "true");
  });

  test("her dialog's code downloads only once she is wanted (plan §65)", async ({ page }) => {
    const scripts: string[] = [];
    page.on("request", (request) => {
      if (request.resourceType() === "script") scripts.push(request.url());
    });
    const trigger = await findMille(page);
    await page.waitForLoadState("networkidle");
    const atLoad = scripts.length;
    await trigger.hover(TAIL);
    await expect.poll(() => scripts.length).toBeGreaterThan(atLoad);
    await page.waitForTimeout(500);
    // One chunk, which scripts/bundle-report.ts holds to Mille's lazy budget.
    expect(scripts.length).toBe(atLoad + 1);
    await expect(page.locator("dialog")).toHaveCount(0);
  });
});

test.describe("Mille on a phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test("the first tap brings her out, the second opens her", async ({ page }) => {
    const trigger = await findMille(page);
    await trigger.tap(TAIL);
    await expect(trigger).toHaveAttribute("data-tucked", "false");
    await expect(page.locator("dialog")).toHaveCount(0);
    await expect.poll(() => onScreen(page, TRIGGER)).toBe(true);
    await trigger.tap();
    await expect(page.getByRole("dialog", { name: "Mille" })).toBeVisible();
  });

  test("her dialog is a floating card that stays usable (plan §10.1, §63)", async ({ page }) => {
    await mockCompanion(page, () => answered("Ada wrote the first published algorithm."));
    const trigger = await findMille(page);
    await trigger.tap(TAIL);
    await trigger.tap();
    const dialog = page.getByRole("dialog", { name: "Mille" });
    await expect(dialog).toBeVisible();

    // The viewport's width less 12 px a side, resting 12 px above the bottom.
    const card = await dialog.boundingBox();
    expect(card?.x).toBe(12);
    expect(card?.width).toBe(390 - 24);
    expect((card?.y ?? 0) + (card?.height ?? 0)).toBeCloseTo(844 - 12, 0);

    const close = dialog.getByRole("button", { name: "Close Mille" });
    expect((await close.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await dialog.getByRole("listitem").first().getByRole("button").tap();
    await expect(dialog.getByText("Ada wrote the first published algorithm.")).toBeVisible();
    expect(await onScreen(page, "dialog")).toBe(true);
    await close.tap();
    await expect(dialog).toBeHidden();
  });
});

test.describe("Mille dialog", () => {
  test("opens from the cat with starter questions and focus in the input", async ({ page }) => {
    await mockCompanion(page, () => []);
    const { dialog, trigger } = await openMille(page);
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(dialog.getByRole("textbox", { name: /your question/i })).toBeFocused();
    await expect(badge(dialog, 3)).toHaveText("3");
    await expect(dialog.getByRole("listitem").first()).toBeVisible();
    expect(await dialog.getByRole("listitem").count()).toBeLessThanOrEqual(3);

    // A card 320–360 px wide, opening to the left of the cat (plan §10.1).
    const card = await dialog.boundingBox();
    const cat = await trigger.boundingBox();
    expect(card?.width).toBeGreaterThanOrEqual(320);
    expect(card?.width).toBeLessThanOrEqual(360);
    expect((card?.x ?? 0) + (card?.width ?? 0)).toBeLessThanOrEqual(cat?.x ?? 0);

    // The badge explains itself on a tap or click.
    await badge(dialog, 3).click();
    await expect(
      dialog.getByText("3 of 3 questions left today. More after 00:00 UTC."),
    ).toBeVisible();
  });

  test("streams an answer with trusted links and spends one question", async ({ page }) => {
    const asked = await mockCompanion(page, () =>
      answered("Ada wrote the first published algorithm."),
    );
    const { dialog } = await openMille(page);
    await dialog.getByRole("listitem").first().getByRole("button").click();

    await expect(dialog.getByText("Ada wrote the first published algorithm.")).toBeVisible();
    await expect(dialog.getByRole("link", { name: /projects/i })).toHaveAttribute(
      "href",
      "/projects",
    );
    await expect(badge(dialog, 2)).toBeVisible();
    await expect(dialog.locator('svg[data-mood="happy"]')).toHaveCount(1);
    expect(asked).toHaveLength(1);

    // Follow-ups carry the signed context token from the previous answer.
    const followUp = page.waitForRequest("**/api/companion/ask");
    await dialog.getByRole("textbox").fill("Tell me more");
    await dialog.getByRole("textbox").press("Enter");
    expect((await followUp).postDataJSON()).toEqual({
      question: "Tell me more",
      contextToken: "v1.mock.token",
    });
  });

  test("shows a refusal in Mille's words without spending a question", async ({ page }) => {
    await mockCompanion(page, () => [
      {
        type: "done",
        status: "off_topic",
        remaining: 3,
        links: [],
        code: "OFF_TOPIC",
        message: "I only know about this portfolio.",
      },
    ]);
    const { dialog } = await openMille(page);
    await dialog.getByRole("textbox").fill("Explain quantum mechanics.");
    await dialog.getByRole("button", { name: /send question/i }).click();
    await expect(dialog.getByText("I only know about this portfolio.")).toBeVisible();
    await expect(badge(dialog, 3)).toBeVisible();
    await expect(dialog.locator('svg[data-mood="confused"]')).toHaveCount(1);
  });

  test("counts down 3, 2, 1, 0 and then takes no fourth question (plan §65)", async ({ page }) => {
    let remaining = 3;
    const asked = await mockCompanion(page, () => {
      remaining -= 1;
      return [
        { type: "start", remaining },
        { type: "delta", text: `Answered, ${remaining} left.` },
        { type: "done", status: "answer", remaining, links: [], contextToken: "v1.mock.token" },
      ];
    });
    const { dialog } = await openMille(page);
    const input = dialog.getByRole("textbox");
    for (const left of [2, 1, 0]) {
      await expect(badge(dialog, left + 1)).toBeVisible();
      await input.fill(`Question ${3 - left}?`);
      await input.press("Enter");
      await expect(dialog.getByText(`Answered, ${left} left.`)).toBeVisible();
    }
    await expect(badge(dialog, 0)).toHaveText("0");
    await expect(input).toBeDisabled();
    await expect(input).toHaveAttribute("placeholder", /00:00 UTC/);
    expect(asked).toHaveLength(3);
  });

  test("a failed request ends in Mille's own words, ears lowered (plan §55)", async ({ page }) => {
    await mockCompanion(page, () => []);
    await page.route("**/api/companion/ask", (route: Route) =>
      route.fulfill({ status: 500, contentType: "text/plain", body: "redis: ECONNRESET" }),
    );
    const { dialog } = await openMille(page);
    await dialog.getByRole("textbox").fill("What did Ada build?");
    await dialog.getByRole("textbox").press("Enter");
    await expect(dialog.getByText(/resting right now/)).toBeVisible();
    await expect(dialog.getByText(/ECONNRESET/)).toHaveCount(0);
    await expect(dialog.locator('svg[data-mood="sorry"]')).toHaveCount(1);
    await expect(badge(dialog, 3)).toBeVisible();
    await expect(dialog.getByRole("textbox")).toBeEnabled();
  });

  test("a press outside the card closes it; a selection dragged out does not (plan §10.3)", async ({
    page,
  }) => {
    await mockCompanion(page, () => []);
    const { dialog, trigger } = await openMille(page);
    const input = dialog.getByRole("textbox");
    await input.fill("A question being selected");
    const field = await input.boundingBox();
    await page.mouse.move((field?.x ?? 0) + 10, (field?.y ?? 0) + 10);
    await page.mouse.down();
    await page.mouse.move(40, 40, { steps: 5 });
    await page.mouse.up();
    await expect(dialog).toBeVisible();

    await page.mouse.click(40, 40);
    await expect(dialog).toBeHidden();
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  test("reports plan §51's events and never the question", async ({ page }) => {
    await page.addInitScript(() => {
      const events: unknown[] = [];
      Object.assign(window, { milleEvents: events, va: (...args: unknown[]) => events.push(args) });
    });
    await mockCompanion(page, () => answered("Ada wrote the first published algorithm."));
    const { dialog } = await openMille(page);
    await dialog.getByRole("textbox").fill("What did Ada build?");
    await dialog.getByRole("textbox").press("Enter");
    await expect(dialog.getByText("Ada wrote the first published algorithm.")).toBeVisible();

    const events = await page.evaluate(
      () => (window as unknown as { milleEvents: [string, { name: string }][] }).milleEvents,
    );
    expect(events.map(([, event]) => event.name).sort()).toEqual([
      "answer_success",
      "cat_revealed",
      "dialog_opened",
      "question_submitted",
    ]);
    expect(JSON.stringify(events)).not.toContain("Ada");
  });

  test("keeps today's conversation through a reload (plan §49)", async ({ page }) => {
    await mockCompanion(page, () => answered("Ada wrote the first published algorithm."));
    const { dialog } = await openMille(page);
    await dialog.getByRole("textbox").fill("What did Ada build?");
    await dialog.getByRole("textbox").press("Enter");
    await expect(dialog.getByText("Ada wrote the first published algorithm.")).toBeVisible();

    const reopened = await openMille(page);
    await expect(reopened.dialog.getByText("What did Ada build?")).toBeVisible();
    await expect(
      reopened.dialog.getByText("Ada wrote the first published algorithm."),
    ).toBeVisible();
  });

  test("forgets a previous day's conversation", async ({ page }) => {
    await page.addInitScript(() => {
      const turn = {
        question: "Old question?",
        answer: "Old answer.",
        status: "answer",
        links: [],
      };
      localStorage.setItem(
        "mille.history.v1",
        JSON.stringify({ date: "2000-01-01", turns: [turn], contextToken: null }),
      );
    });
    await mockCompanion(page, () => []);
    const { dialog } = await openMille(page);
    await expect(dialog.getByText("Old question?")).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem("mille.history.v1"))).toBeNull();
  });

  test("rests when the day's questions are spent", async ({ page }) => {
    await mockCompanion(page, () => [], 0);
    const { dialog } = await openMille(page);
    await expect(dialog.getByRole("textbox")).toBeDisabled();
    await expect(dialog.getByRole("textbox")).toHaveAttribute("placeholder", /00:00 UTC/);
    await expect(dialog.locator('svg[data-mood="sleepy"]')).toHaveCount(1);
  });

  test("answers a Turnstile challenge, then asks the same question again", async ({ page }) => {
    // Cloudflare's script, replaced by a stub that passes the check at once.
    let scriptRequests = 0;
    await page.route("https://challenges.cloudflare.com/**", (route: Route) => {
      scriptRequests++;
      return route.fulfill({
        contentType: "text/javascript",
        body: 'window.turnstile = { render(el, o) { setTimeout(() => o.callback("stub-token"), 0); return "w1"; }, remove() {} };',
      });
    });
    const bodies: AskBody[] = [];
    await mockCompanion(
      page,
      (body) => {
        bodies.push(body);
        return body.turnstileToken
          ? answered("Ada wrote the first published algorithm.")
          : [
              {
                type: "done",
                status: "challenge_required",
                remaining: 3,
                links: [],
                code: "CHALLENGE_REQUIRED",
                message: "Quick check before I answer.",
              },
            ];
      },
      3,
      "1x00000000000000000000AA",
    );
    const { dialog } = await openMille(page);
    expect(scriptRequests).toBe(0);

    await dialog.getByRole("textbox").fill("What did Ada build?");
    await dialog.getByRole("textbox").press("Enter");
    await expect(dialog.getByText("Ada wrote the first published algorithm.")).toBeVisible();
    expect(scriptRequests).toBe(1);
    expect(bodies).toEqual([
      { question: "What did Ada build?", visitorId: expect.stringMatching(/^[A-Za-z0-9]{16,64}$/) },
      { question: "What did Ada build?", turnstileToken: "stub-token" },
    ]);
    // The retry reopened the challenged turn rather than adding a second one.
    await expect(dialog.getByText("What did Ada build?")).toHaveCount(1);
  });

  test("Escape closes it and returns focus to the cat", async ({ page }) => {
    await mockCompanion(page, () => []);
    const { dialog, trigger } = await openMille(page);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
  });
});

test.describe("Mille's identity (plan §13)", () => {
  /** Opens her after the page has settled, counting the scripts fetched since. */
  async function openCounting(page: Page) {
    const scripts: string[] = [];
    page.on("request", (request) => {
      if (request.resourceType() === "script") scripts.push(request.url());
    });
    const trigger = await findMille(page);
    await page.waitForLoadState("networkidle");
    const atLoad = scripts.length;
    await trigger.hover(TAIL);
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "Mille" });
    await expect(dialog).toBeVisible();
    return { dialog, fetchedSince: () => scripts.length - atLoad };
  }

  test("without a cookie, the first question carries a FingerprintJS id", async ({ page }) => {
    const toFingerprint: string[] = [];
    page.on("request", (request) => {
      if (/openfpcdn|fpapi|fingerprint\.com/.test(new URL(request.url()).hostname)) {
        toFingerprint.push(request.url());
      }
    });
    const bodies: AskBody[] = [];
    await mockCompanion(page, (body) => {
      bodies.push(body);
      return answered("Ada wrote the first published algorithm.");
    });
    const { dialog, fetchedSince } = await openCounting(page);
    await dialog.getByRole("textbox").fill("What did Ada build?");
    await dialog.getByRole("textbox").press("Enter");
    await expect(dialog.getByText("Ada wrote the first published algorithm.")).toBeVisible();
    // The answer set the cookie, so a follow-up goes without the id.
    await dialog.getByRole("textbox").fill("Tell me more");
    await dialog.getByRole("textbox").press("Enter");
    await expect.poll(() => bodies.length).toBe(2);

    expect(bodies[0]?.visitorId).toMatch(/^[A-Za-z0-9]{16,64}$/);
    expect(bodies[1]).not.toHaveProperty("visitorId");
    // The dialog's chunk and the library's, and no usage report to FingerprintJS.
    expect(fetchedSince()).toBe(2);
    expect(toFingerprint).toEqual([]);
  });

  test("with a cookie, FingerprintJS is never fetched", async ({ page }) => {
    const bodies: AskBody[] = [];
    await mockCompanion(
      page,
      (body) => {
        bodies.push(body);
        return answered("Ada wrote the first published algorithm.");
      },
      2,
    );
    const { dialog, fetchedSince } = await openCounting(page);
    await dialog.getByRole("textbox").fill("What did Ada build?");
    await dialog.getByRole("textbox").press("Enter");
    await expect(dialog.getByText("Ada wrote the first published algorithm.")).toBeVisible();
    expect(bodies[0]).not.toHaveProperty("visitorId");
    expect(fetchedSince()).toBe(1);
  });
});
