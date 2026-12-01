import type { CSSProperties } from "react";
import styles from "./MilleCat.module.css";

export type CatMood =
  | "idle"
  | "thinking"
  | "talking"
  | "happy"
  | "confused"
  | "puzzled"
  | "sorry"
  | "sleepy";

/**
 * Mille: an original purple cat, drawn as one layered SVG whose parts CSS
 * animates per mood. No animation runtime, no image requests, and every pose
 * stays readable with reduced motion. The forehead "M" and the notched left ear
 * are her signature marks. `--motion` (in `style`) scales how much she moves.
 *
 * Shared by the server-rendered trigger and the lazily loaded dialog; it has no
 * hooks, so it renders on either side.
 */
export function MilleCat({
  mood = "idle",
  className = "",
  style,
}: {
  mood?: CatMood;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <svg
      viewBox="0 0 160 160"
      className={`${styles.cat} ${className}`}
      style={style}
      data-mood={mood}
      aria-hidden="true"
      focusable="false"
    >
      <ellipse className={styles.shadow} cx="80" cy="151" rx="40" ry="5" />
      <g className={styles.figure}>
        <g className={styles.tail}>
          <path
            className={styles.tailFur}
            d="M104 138 C 134 142 152 116 142 94 C 136 81 120 82 122 95"
          />
          <path className={styles.tailTip} d="M131 84 C 124 82 120 88 122 95" />
        </g>
        <path className={styles.fur} d="M50 143 C 42 117 52 90 80 90 C 108 90 118 117 110 143 Z" />
        <ellipse className={styles.light} cx="80" cy="124" rx="16" ry="17" />
        <ellipse className={styles.light} cx="66" cy="143" rx="11" ry="6" />
        <ellipse className={styles.light} cx="94" cy="143" rx="11" ry="6" />
        <g className={styles.head}>
          <g className={styles.earLeft}>
            <path className={styles.fur} d="M41 58 L 45 19 L 53 26 L 56 17 L 74 41 Z" />
            <path className={styles.inner} d="M48 50 L 50 30 L 66 43 Z" />
          </g>
          <g className={styles.earRight}>
            <path className={styles.fur} d="M119 58 L 113 17 L 86 41 Z" />
            <path className={styles.inner} d="M112 50 L 110 30 L 94 43 Z" />
          </g>
          <ellipse className={styles.fur} cx="80" cy="66" rx="42" ry="35" />
          <path className={styles.mark} d="M68 42 L 72 35 L 80 43 L 88 35 L 92 42" />
          <ellipse className={styles.blush} cx="55" cy="77" rx="7" ry="4" />
          <ellipse className={styles.blush} cx="105" cy="77" rx="7" ry="4" />
          <g className={styles.eyesOpen}>
            <ellipse className={styles.ink} cx="63" cy="63" rx="7" ry="9" />
            <ellipse className={styles.ink} cx="97" cy="63" rx="7" ry="9" />
            <circle className={styles.shine} cx="65.5" cy="59" r="2.6" />
            <circle className={styles.shine} cx="99.5" cy="59" r="2.6" />
          </g>
          <path className={styles.eyesHappy} d="M56 65 Q 63 55 70 65 M90 65 Q 97 55 104 65" />
          <path className={styles.eyesClosed} d="M56 63 Q 63 68 70 63 M90 63 Q 97 68 104 63" />
          <path className={styles.nose} d="M76 73 L 84 73 L 80 78 Z" />
          <path className={styles.mouth} d="M80 78 Q 77 83 72 81 M80 78 Q 83 83 88 81" />
          <ellipse className={styles.mouthOpen} cx="80" cy="83" rx="4.5" ry="3.5" />
          <path
            className={styles.whiskers}
            d="M50 74 L 30 70 M50 79 L 31 81 M110 74 L 130 70 M110 79 L 129 81"
          />
        </g>
      </g>
      <g className={styles.dots}>
        <circle cx="126" cy="28" r="3.5" />
        <circle cx="137" cy="28" r="3.5" />
        <circle cx="148" cy="28" r="3.5" />
      </g>
      <path className={styles.zzz} d="M124 24 h10 l-10 10 h10 M141 9 h7 l-7 7 h7" />
      <text className={styles.puzzle} x="130" y="38">
        ?
      </text>
    </svg>
  );
}
