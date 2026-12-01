"use client";

import { lazy, type ReactNode, Suspense, useEffect, useRef, useState } from "react";

const loadDialog = () => import("./MilleDialog.client");
const MilleDialog = lazy(() => loadDialog().then((module) => ({ default: module.MilleDialog })));

/** How long Mille stays out once the visitor moves on, before tucking away (plan §9). */
const LINGER_MS = 3000;
/** After hydration, how long the session's first page waits before her intro. */
const INTRO_DELAY_MS = 2000;
const INTRO_KEY = "mille.intro";

/**
 * The only Mille code a page loads up front: a button around the
 * server-rendered cat, who rests tucked past the screen's edge with only her
 * tail showing (plan §5). Once per browser session, after the page settles,
 * she comes out and tucks herself away again so the tail is noticed (§5.1). A
 * mouse over the tail, or a first tap, brings her out; a click, a second tap,
 * or Enter opens the dialog, whose code downloads on that first intent.
 * Styling arrives as a prop, so its class list is server HTML rather than
 * JavaScript.
 */
export function MilleMount({
  children,
  className,
  label,
  ownerName,
  suggestions,
}: {
  children: ReactNode;
  className: string;
  label: string;
  ownerName: string;
  suggestions: string[];
}) {
  const [open, setOpen] = useState(false);
  const [wanted, setWanted] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const pointer = useRef("");
  const tuck = useRef<ReturnType<typeof setTimeout>>(undefined);

  const reveal = () => {
    clearTimeout(tuck.current);
    setRevealed(true);
    void loadDialog().then((dialog) => dialog.reportReveal());
  };
  const linger = () => {
    clearTimeout(tuck.current);
    tuck.current = setTimeout(() => setRevealed(false), LINGER_MS);
  };
  useEffect(() => {
    const intro = setTimeout(() => {
      try {
        // Skipped unseen (a background tab) without spending the session's intro.
        if (
          document.hidden ||
          trigger.current?.dataset.tucked !== "true" ||
          sessionStorage.getItem(INTRO_KEY) ||
          matchMedia("(prefers-reduced-motion: reduce)").matches
        ) {
          return;
        }
        sessionStorage.setItem(INTRO_KEY, "1");
      } catch {
        return;
      }
      setRevealed(true);
      tuck.current = setTimeout(() => setRevealed(false), LINGER_MS);
    }, INTRO_DELAY_MS);
    return () => {
      clearTimeout(intro);
      clearTimeout(tuck.current);
    };
  }, []);

  return (
    <>
      <button
        ref={trigger}
        type="button"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-tucked={!revealed && !open}
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse") reveal();
        }}
        onPointerLeave={(event) => {
          if (event.pointerType === "mouse" && !open) linger();
        }}
        onPointerDown={(event) => {
          pointer.current = event.pointerType;
        }}
        onFocus={loadDialog}
        onClick={() => {
          const touch = pointer.current === "touch" || pointer.current === "pen";
          pointer.current = "";
          // Without hover, the first tap only brings her out (plan §5.5).
          if (touch && !revealed) {
            reveal();
            linger();
            return;
          }
          setWanted(true);
          setOpen(true);
        }}
        className={className}
      >
        {children}
      </button>
      {wanted && (
        <Suspense fallback={null}>
          <MilleDialog
            open={open}
            onClose={() => {
              setOpen(false);
              setRevealed(true);
              trigger.current?.focus();
              linger();
            }}
            ownerName={ownerName}
            suggestions={suggestions}
          />
        </Suspense>
      )}
    </>
  );
}
