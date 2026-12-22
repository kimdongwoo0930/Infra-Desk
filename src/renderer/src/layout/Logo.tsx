/** 연한 바탕 위의 큰 로고. 첫 실행과 정보 화면 */
export function LogoTile() {
  return (
    <span className="flex size-12 flex-none items-center justify-center rounded-lg bg-accent-soft">
      <Logo size={24} />
    </span>
  )
}

export function Logo({ size = 18 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="flex-none stroke-accent"
      aria-hidden="true"
    >
      <rect x="3" y="4" width="18" height="7" rx="2" />
      <rect x="3" y="13" width="18" height="7" rx="2" />
      <path d="M7 7.5h.01M7 16.5h.01" />
    </svg>
  )
}
