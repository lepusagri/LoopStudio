/** LoopStudio mark: a loop arrow around three level bars. */
export function BrandLogo({ size = 38 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true">
      <rect width="40" height="40" rx="10" fill="#1c222b" />
      <path
        d="M29.5 14.5A11 11 0 1 0 31 22"
        fill="none"
        stroke="#f5a524"
        strokeWidth="3"
        strokeLinecap="round"
      />
      <path
        d="M26.5 10.5l3.4 4.3-5.3 1.2"
        fill="none"
        stroke="#f5a524"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <rect x="14" y="16" width="2.6" height="8" rx="1.3" fill="#4cc9f0" />
      <rect x="18.7" y="12.5" width="2.6" height="15" rx="1.3" fill="#4cc9f0" />
      <rect x="23.4" y="17.5" width="2.6" height="5" rx="1.3" fill="#4cc9f0" />
    </svg>
  );
}

/** Illustration for the empty practice room. */
export function EmptyStageIllustration() {
  const bars = [10, 18, 30, 22, 40, 28, 16, 34, 46, 30, 20, 12, 26, 38, 22, 14, 8];
  return (
    <svg className="empty-illustration" width="220" height="150" viewBox="0 0 220 150" aria-hidden="true">
      <rect x="20" y="30" width="180" height="100" rx="14" fill="#1c222b" stroke="#29313d" strokeWidth="2" />
      <path d="M20 58h180" stroke="#29313d" strokeWidth="2" />
      <circle cx="38" cy="44" r="4" fill="#29313d" />
      <circle cx="52" cy="44" r="4" fill="#29313d" />
      <g fill="#3a4352">
        {bars.map((h, i) => (
          <rect key={i} x={40 + i * 9} y={94 - h / 2} width="5" height={h} rx="2.5" />
        ))}
      </g>
      <rect x="92" y="70" width="44" height="48" fill="#f5a524" opacity="0.18" />
      <circle cx="176" cy="34" r="22" fill="#f5a524" />
      <path d="M176 24v20M166 34h20" stroke="#1b1203" strokeWidth="3.5" strokeLinecap="round" />
    </svg>
  );
}
