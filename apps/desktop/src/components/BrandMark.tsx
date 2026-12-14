import React from 'react'

export const BrandMark: React.FC<{ size?: number }> = ({ size = 26 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 32 32"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-label="CodeDeck"
  >
    <rect
      x="1"
      y="1"
      width="30"
      height="30"
      rx="8"
      fill="var(--bg-2)"
      stroke="var(--border-strong)"
      strokeWidth="1"
    />
    <rect x="6.5" y="7.5" width="4.5" height="17" rx="1.6" fill="#4B71FD" />
    <rect x="13.5" y="7.5" width="12" height="5" rx="1.5" fill="#8FA8FF" />
    <rect x="13.5" y="14.2" width="9.5" height="4.2" rx="1.4" fill="#4B71FD" />
    <rect x="13.5" y="20.1" width="12" height="4.4" rx="1.4" fill="var(--text-primary)" />
  </svg>
)
