import React from "react";

/**
 * The Taskoora logo: a rounded outline shape with an underline and a small rounded triangle,
 * drawn in the current text colour (white on the dark sidebar, black on light pages).
 * The wordmark is shown next to it unless compact.
 */
export const BrandMark = ({ compact = false, tone = "light", size = "md", className = "" }) => (
  <span className={`tk-brand tk-brand--${tone} tk-brand--${size} ${className}`.trim()}>
    <svg aria-hidden="true" className="tk-brand__glyph" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 272 176">
      <path d="M22 42C38 17 76 7 110 9c40 3 62 34 58 76-3 27-26 37-66 37-40 0-76-3-88-27C6 76 10 58 22 42Z" strokeWidth="15" />
      <path d="M206 101c6-9 17-9 23 0l29 39c6 8 2 13-8 13h-66c-10 0-14-5-8-13Z" strokeWidth="12" />
      <path d="M10 166h126" strokeWidth="11" />
    </svg>
    {compact ? null : <span className="tk-brand__word">taskoora</span>}
  </span>
);

export default BrandMark;
