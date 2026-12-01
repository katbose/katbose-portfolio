"use client";

import { ChevronDown, ChevronUp } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { enterPanel, reducedMotion } from "../animations";

/**
 * The tech stack's only interactive parts: the marquee/grid disclosure and the
 * deferred icon loading. Both panels are rendered on the server and passed in,
 * so their markup never ships as JavaScript.
 */
export function TechStackDisclosure({ marquee, grid }: { marquee: ReactNode; grid: ReactNode }) {
  const container = useRef<HTMLDivElement>(null);
  const marqueePanel = useRef<HTMLDivElement>(null);
  const gridPanel = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);
  const mounted = useRef(false);

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    if (!("IntersectionObserver" in window)) {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "200px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // The icons (one CDN request each) load only once the section is near the viewport.
  useEffect(() => {
    if (!visible) return;
    for (const image of container.current?.querySelectorAll("img") ?? []) {
      if (image.dataset.src) image.src = image.dataset.src;
    }
  }, [visible]);

  useLayoutEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    const element = isExpanded ? gridPanel.current : marqueePanel.current;
    if (!element || reducedMotion()) return;
    const animation = isExpanded
      ? element.animate(
          [
            { opacity: 0, height: "0px" },
            { opacity: 1, height: `${element.scrollHeight}px` },
          ],
          { duration: 400, easing: "cubic-bezier(0, 0.55, 0.45, 1)" },
        )
      : enterPanel(element, 300);
    return () => animation?.cancel();
  }, [isExpanded]);

  return (
    <div ref={container} data-visible={visible} className="w-full space-y-4">
      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => setIsExpanded(!isExpanded)}
          aria-expanded={isExpanded}
          className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.2em] text-gray-500 dark:text-gray-400 hover:text-black dark:hover:text-white transition-all duration-300"
        >
          {isExpanded ? "Show Less" : "View Full Stack"}
          {isExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
        </button>
      </div>
      <div ref={marqueePanel} hidden={isExpanded}>
        {marquee}
      </div>
      <div ref={gridPanel} hidden={!isExpanded} className="overflow-hidden">
        {grid}
      </div>
    </div>
  );
}
