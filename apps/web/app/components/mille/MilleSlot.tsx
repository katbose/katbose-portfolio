import { portfolio } from "../../data/portfolio";
import { ownerProfile } from "../../lib/companion/knowledge";
import { suggestedQuestions } from "../../lib/companion/suggestions";
import { MilleCat } from "./MilleCat";
import { MilleMount } from "./MilleMount.client";

/**
 * Mille's place in the layout, rendered only while `MILLE_ENABLED` is set: on
 * the right edge, a quarter of the way down, tucked away until the visitor
 * finds her tail (plan §5.2). Everything visible before the first click is
 * server HTML; the client receives only the owner's name and starter questions.
 */
export function MilleSlot() {
  const owner = ownerProfile(portfolio);
  return (
    <MilleMount
      className="group fixed top-[25vh] right-0 z-40 block h-20 w-20 rounded-l-3xl outline-none transition-[translate] duration-[600ms] ease-in-out data-[tucked=true]:translate-x-[68%] focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:data-[tucked=true]:translate-x-0 motion-reduce:transition-none"
      label={`Ask Mille about ${owner.shortName}'s work`}
      ownerName={owner.shortName}
      suggestions={suggestedQuestions(portfolio, owner)}
    >
      {/* Mirrored, so the tail points into the page while she is tucked away. */}
      <MilleCat className="h-20 w-20 -scale-x-100 text-black dark:text-white" />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 right-full mr-1 -translate-y-1/2 whitespace-nowrap rounded-full bg-gray-900 px-2.5 py-1 text-xs font-medium text-white opacity-0 transition-opacity group-focus-visible:opacity-100 group-aria-[expanded=false]:group-data-[tucked=false]:opacity-100 dark:bg-white dark:text-gray-900"
      >
        Ask Mille
      </span>
    </MilleMount>
  );
}
