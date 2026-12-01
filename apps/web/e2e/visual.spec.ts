import type { Page } from "@playwright/test";
import { expect, portfolio, test, waitForHydration } from "./fixtures";

/**
 * Visual baselines for the server-first refactor.
 *
 * WHY THIS SUITE EXISTS
 * ---------------------
 * The refactor's whole premise is "same pixels, less JavaScript". Every other
 * test in this directory checks behaviour — headings exist, links point
 * somewhere, modes swap — and all of them would still pass if a section lost its
 * spacing, a gradient inverted, or dark mode stopped applying to one card. These
 * screenshots are the only thing that makes "nothing changed visually" a claim
 * rather than an assertion of good intent.
 *
 * HOW THESE STAY DETERMINISTIC
 * ----------------------------
 * Four sources of nondeterminism, handled deliberately:
 *
 *   - The clock. Masked via `data-testid="local-time"`.
 *   - WebGL. The water shaders paint a new frame forever, so every `<canvas>` is
 *     masked. Their *layout* is still covered, since the mask occupies the same
 *     box.
 *   - CSS animation. `animations: "disabled"` in the Playwright config settles
 *     the marquee and the reveal transitions at their end state.
 *   - Third-party images. Already blocked by the shared fixture, so remote logos
 *     and the contributions graph fail the same way on every run.
 *
 * RUNNING THEM
 *   bun run test:visual                  # compare against local baselines
 *   bun run test:visual -- --update-snapshots
 *
 * Baselines are platform-specific. See the note in `playwright.config.ts`.
 */

/** Regions of the page whose pixels legitimately differ between runs. */
function pageRegions(page: Page) {
  return [
    page.getByTestId("local-time"),
    // Every water shader surface. Masked as a group so adding or removing an
    // instance does not silently stop masking one.
    page.locator("canvas"),
    // The touch-device CSS surface occupies the same navbar decoration box.
    page.getByTestId("water-overlay"),
    // Deferred shaders have the same visual region before their canvas mounts.
    page.getByTestId("water-image"),
  ];
}

/** Mille's trigger, in builds made with MILLE_ENABLED; her own tests cover her. */
const MILLE = { name: /^Ask Mille/ } as const;

/** Unstable regions plus Mille, for the generic page baselines (Mille plan §62). */
function unstableRegions(page: Page) {
  return [...pageRegions(page), page.getByRole("button", MILLE)];
}

// Mille's once-a-session intro would otherwise bring her out mid-screenshot.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("mille.intro", "1"));
});

/**
 * Settle the page: hydrated, fonts loaded, reveal transitions finished, and
 * count-up animations at their final values.
 *
 * The count-up statistics are driven by requestAnimationFrame rather than CSS,
 * so `animations: "disabled"` does not finish them — they need real time.
 */
async function settle(page: Page): Promise<void> {
  await waitForHydration(page);
  await page.evaluate(() => document.fonts.ready);
  await page.mouse.move(0, 0);
  await page.waitForTimeout(2500);
}

/** Scroll the whole page so every lazy/reveal-gated section has been triggered. */
async function scrollThrough(page: Page): Promise<void> {
  await page.evaluate(async () => {
    // Overlap the observer's inset viewport so a short counter row cannot
    // fall between scroll positions without ever becoming intersecting.
    const step = window.innerHeight / 2;
    for (let y = 0; y < document.body.scrollHeight; y += step) {
      window.scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 120));
    }
    window.scrollTo(0, 0);
  });
  await page.waitForTimeout(800);
  for (const section of await page.locator("main > div").all()) {
    await expect(section).toHaveCSS("opacity", "1");
  }
  for (const section of portfolio.sections) {
    if (section.type !== "project") continue;
    for (const stat of section.data.stats ?? []) {
      await expect(page.getByText(stat.label, { exact: true }).locator("..")).toContainText(
        stat.value,
      );
    }
  }
}

async function setTheme(page: Page, theme: "light" | "dark"): Promise<void> {
  await page.goto(`/?theme=${theme}`);
  await settle(page);
  await expect
    .poll(async () => page.evaluate(() => document.documentElement.classList.contains("dark")), {
      timeout: 5000,
    })
    .toBe(theme === "dark");
}

test.describe("human mode", () => {
  for (const theme of ["light", "dark"] as const) {
    test(`full page in ${theme} mode`, async ({ page }) => {
      await setTheme(page, theme);
      await scrollThrough(page);

      await expect(page).toHaveScreenshot(`human-${theme}.png`, {
        fullPage: true,
        mask: unstableRegions(page),
      });
    });
  }

  test("hero is pixel-stable", async ({ page }) => {
    // Tighter than the full-page shot: the hero is the first thing anyone sees,
    // and a full-page diff can absorb a small regression here inside its budget.
    await setTheme(page, "light");

    // Clipped at the page level rather than shot from a locator: the hero
    // renders as a fragment with no wrapping element of its own, and `clip` is
    // only accepted for page screenshots.
    await expect(page).toHaveScreenshot("hero-light.png", {
      mask: unstableRegions(page),
      clip: { x: 0, y: 0, width: 900, height: 700 },
    });
  });
});

test.describe("agent mode", () => {
  test("markdown view renders identically", async ({ page }) => {
    await setTheme(page, "light");
    await page.getByRole("switch").click();
    await expect(page.locator("main pre")).toHaveCount(1);
    await page.waitForTimeout(600);

    await expect(page).toHaveScreenshot("agent-light.png", {
      fullPage: true,
      mask: unstableRegions(page),
    });
  });
});

test.describe("interactive states", () => {
  test("tech stack expanded into category groups", async ({ page }) => {
    await setTheme(page, "light");

    const toggle = page.getByRole("button", { name: /view full stack/i });
    await toggle.scrollIntoViewIfNeeded();
    await toggle.click();
    // Settle the expanded layout, then reveal the whole page. A screenshot
    // taken at the click's scroll position depends on scroll anchoring and can
    // capture invisible sections, a hovered skill and moving mask coordinates.
    await page.waitForTimeout(1200);
    await page.mouse.move(0, 0);
    await scrollThrough(page);

    await expect(page).toHaveScreenshot("techstack-expanded.png", {
      fullPage: true,
      mask: unstableRegions(page),
    });
  });

  test("QR dialog", async ({ page }) => {
    await setTheme(page, "light");
    await page.getByRole("button", { name: /show qr code/i }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.waitForTimeout(400);

    await expect(page.getByRole("dialog")).toHaveScreenshot("qr-dialog.png");
  });
});

/**
 * Mille's own baselines (her plan §62), in builds made with MILLE_ENABLED. Her
 * API answers from fixed data, and the day is pinned because the dialog's
 * starter questions rotate daily.
 */
test.describe("Mille", () => {
  const done = (status: string, extra: object = {}) => ({
    type: "done",
    status,
    remaining: 2,
    links: [],
    ...extra,
  });
  const OUTCOMES: Record<string, object[]> = {
    "What has Ada built?": [
      { type: "start", remaining: 2 },
      {
        type: "delta",
        text: "Ada wrote the first published algorithm, for the Analytical Engine.",
      },
      done("answer", { links: [{ label: "Projects", href: "/projects" }], contextToken: "v1.t" }),
    ],
    "What is the capital of France?": [
      done("off_topic", { code: "OFF_TOPIC", message: "I only know about Ada's portfolio." }),
    ],
    "What is Ada's favourite food?": [
      done("portfolio_unknown", {
        code: "PORTFOLIO_UNKNOWN",
        message: "I couldn't find that in Ada's published portfolio.",
      }),
    ],
    "Is the engine running?": [
      done("error", { code: "PROVIDER_ERROR", message: "Mille is resting right now." }),
    ],
    "One more?": [
      done("quota_reached", {
        remaining: 0,
        code: "QUOTA_REACHED",
        message: "I've answered my 3 questions for today.",
      }),
    ],
  };

  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(new Date("2026-12-01T09:00:00Z"));
    await page.route("**/api/companion/status", (route) =>
      route.fulfill({
        json: { enabled: true, available: true, identified: true, limit: 3, remaining: 2 },
      }),
    );
    await page.route("**/api/companion/ask", (route) => {
      const { question } = route.request().postDataJSON() as { question: string };
      const events = OUTCOMES[question] ?? [];
      return route.fulfill({
        contentType: "application/x-ndjson; charset=utf-8",
        body: events.map((event) => `${JSON.stringify(event)}\n`).join(""),
      });
    });
  });

  /** Brings her out the way the device would: a hover, or a first tap. */
  async function bringOut(page: Page) {
    const trigger = page.getByRole("button", MILLE);
    test.skip((await trigger.count()) === 0, "built without MILLE_ENABLED");
    if (test.info().project.use.hasTouch) await trigger.tap({ position: { x: 10, y: 40 } });
    else await trigger.hover({ position: { x: 10, y: 40 } });
    await expect(trigger).toHaveAttribute("data-tucked", "false");
    await page.waitForTimeout(700);
    return trigger;
  }

  async function openDialog(page: Page) {
    const trigger = await bringOut(page);
    if (test.info().project.use.hasTouch) await trigger.tap();
    else await trigger.click();
    const dialog = page.getByRole("dialog", { name: "Mille" });
    await expect(dialog.getByRole("button", { name: "2 of 3 questions left today" })).toBeVisible();
    return dialog;
  }

  async function ask(page: Page, question: string) {
    const dialog = page.getByRole("dialog", { name: "Mille" });
    await dialog.getByRole("textbox").fill(question);
    await dialog.getByRole("textbox").press("Enter");
    await expect(dialog.getByText(question)).toBeVisible();
    await expect(dialog.getByRole("log")).toHaveAttribute("aria-busy", "false");
  }

  test("tucked at the edge, and brought out", async ({ page }) => {
    await setTheme(page, "light");
    const trigger = page.getByRole("button", MILLE);
    test.skip((await trigger.count()) === 0, "built without MILLE_ENABLED");
    const box = await trigger.boundingBox();
    const width = page.viewportSize()?.width ?? 0;
    const clip = { x: width - 200, y: (box?.y ?? 0) - 30, width: 200, height: 140 };

    await expect(page).toHaveScreenshot("mille-tucked.png", { clip, mask: pageRegions(page) });
    await bringOut(page);
    await expect(page).toHaveScreenshot("mille-revealed.png", { clip, mask: pageRegions(page) });
  });

  test("her dialog, then an answer", async ({ page }) => {
    await setTheme(page, "light");
    const dialog = await openDialog(page);
    await expect(dialog).toHaveScreenshot("mille-dialog.png");

    await ask(page, "What has Ada built?");
    await expect(dialog).toHaveScreenshot("mille-answer.png");
  });

  test("her reactions to refusals and failures (plan §6.1)", async ({ page }) => {
    await setTheme(page, "light");
    const dialog = await openDialog(page);
    const moods: [string, string][] = [
      ["What is the capital of France?", "confused"],
      ["What is Ada's favourite food?", "puzzled"],
      ["Is the engine running?", "sorry"],
      ["One more?", "sleepy"],
    ];
    for (const [question, mood] of moods) {
      await ask(page, question);
      await expect(dialog.locator(`svg[data-mood="${mood}"]`)).toHaveCount(1);
      await expect(dialog.locator("header")).toHaveScreenshot(`mille-mood-${mood}.png`);
    }
  });
});
