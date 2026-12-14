import React, {useId} from "react";

/**
 * The mark is a honeycomb cell, not a letter in a clip path: a honey outer wall, a darker inner
 * wall (the edge of the comb), an H cut out of the cell, and two dimmer cells behind the shoulder
 * so it reads as comb rather than as a lone hexagon. Gradient ids come from useId because the
 * mark is rendered twice in a document (header and login card).
 */
export function BrandMark({className = "brand-hex"}: {className?: string}) {
  const uid = useId().replace(/:/g, "");
  const face = `honey-face-${uid}`;
  const neighbour = `honey-neighbour-${uid}`;
  return <svg className={className} viewBox="0 0 52 48" aria-hidden="true" focusable="false">
    <defs>
      <linearGradient id={face} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#f9e3b6"/>
        <stop offset="1" stopColor="#e3b163"/>
      </linearGradient>
      <linearGradient id={neighbour} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#e6b76a" stopOpacity=".16"/>
        <stop offset="1" stopColor="#c8913f" stopOpacity=".08"/>
      </linearGradient>
    </defs>
    {/* Neighbours are outlines, not fills: a translucent honey fill turns into a grey smudge
        at 40px and stops reading as comb. */}
    <path d="M38 2 46 6.5V15.5L38 20 30 15.5V6.5z" fill={`url(#${neighbour})`} stroke="#e6b76a"
      strokeOpacity=".55" strokeWidth="1.2"/>
    <path d="M38 28 46 32.5V41.5L38 46 30 41.5V32.5z" fill={`url(#${neighbour})`} stroke="#e6b76a"
      strokeOpacity=".55" strokeWidth="1.2"/>
    <path d="M20 2 34 10v16L20 34 6 26V10z" fill={`url(#${face})`}/>
    <path d="M20 7.2 29.3 12.6v10.8L20 28.8 10.7 23.4V12.6z" fill="none"
      stroke="#a9772d" strokeOpacity=".75" strokeWidth="1.3"/>
    <path d="M16.5 12.8v9.6M23.5 12.8v9.6M16.5 17.6h7" fill="none"
      stroke="#2b2110" strokeWidth="3" strokeLinecap="round"/>
  </svg>;
}
