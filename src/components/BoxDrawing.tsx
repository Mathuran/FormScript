/** A dimensioned line drawing of the starter model: an open box. */
export function BoxDrawing() {
  return (
    <svg
      viewBox="0 0 420 320"
      role="img"
      aria-label="Line drawing of an open box, dimensioned for width, depth, height and wall."
      className="h-auto w-full"
    >
      <g fill="none" stroke="var(--bp-text)" strokeWidth="1.5" strokeLinejoin="round">
        {/* Rim, outer and inner */}
        <path d="M60 130 L220 190 L350 120 L190 60 Z" />
        <path d="M80 130 L220 182 L330 122 L190 70 Z" />
        {/* Walls */}
        <path d="M60 130 V210 L220 270 L350 200 V120 M220 190 V270" />
        {/* Inside corner and floor */}
        <path d="M190 70 V135 L150.8 156.4 M190 135 L259 160.7" />
      </g>
      {/* Dimension lines with end ticks */}
      <g stroke="var(--bp-text-muted)" strokeWidth="1">
        <path d="M48 228 L208 288 M44 222 L52 234 M204 282 L212 294" />
        <path d="M234 290 L364 220 M230 284 L238 296 M360 214 L368 226" />
        <path d="M376 120 V200 M370 120 H382 M370 200 H382" />
      </g>
      <g fill="var(--bp-text)" className="font-mono text-sm">
        <text x="92" y="278">
          width
        </text>
        <text x="306" y="276">
          depth
        </text>
        <text x="384" y="165">
          h
        </text>
      </g>
      {/* Wall callout */}
      <path d="M205 66 L262 34 H300" fill="none" stroke="var(--bp-accent)" strokeWidth="1.5" />
      <circle cx="205" cy="66" r="3" fill="var(--bp-accent)" />
      <text x="304" y="38" fill="var(--bp-accent)" className="font-mono text-sm">
        wall = 2
      </text>
    </svg>
  );
}
