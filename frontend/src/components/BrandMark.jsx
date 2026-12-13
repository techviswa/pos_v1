import React from "react";

/** The Taskoora mark: a saffron tile with a "t", plus the wordmark unless compact. */
export const BrandMark = ({ compact = false, tone = "light", size = "md", className = "" }) => (
  <span className={`tk-brand tk-brand--${tone} tk-brand--${size} ${className}`.trim()}>
    <svg aria-hidden="true" className="tk-brand__glyph" viewBox="0 0 32 32">
      <defs>
        <linearGradient id="tk-brand-fill" x1="0" x2="1" y1="0" y2="1">
          <stop offset="0" stopColor="#FCD34D" />
          <stop offset="0.55" stopColor="#F59E0B" />
          <stop offset="1" stopColor="#D97706" />
        </linearGradient>
      </defs>
      <rect fill="url(#tk-brand-fill)" height="32" rx="9" width="32" />
      <path
        d="M13.4 7.5h4.1v5h5.2v3.8h-5.2v5.4c0 1.3.7 1.9 2 1.9h3.2v3.9h-3.9c-3.6 0-5.4-1.8-5.4-5.4v-5.8h-3.1v-3.8h3.1z"
        fill="#0C1226"
      />
    </svg>
    {compact ? null : <span className="tk-brand__word">taskoora</span>}
  </span>
);

export default BrandMark;
