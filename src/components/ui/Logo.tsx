// 品牌标记：提示符 chevron + 荧光绿光标块
// 与 build/icon.svg / build/generate_icon.py 是同一套几何，只是缩到 24 网格里。
// chevron 走 currentColor（品牌块把它设成 --logo-on），光标块固定用 --logo-accent。

interface LogoProps {
  size?: number
  className?: string
}

export default function Logo({ size = 16, className = '' }: LogoProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M5.8 6.4 L11.6 12 L5.8 17.6"
        stroke="currentColor"
        strokeWidth={2.5}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <rect x={13.4} y={15.1} width={6.2} height={3.7} rx={1.1} fill="var(--logo-accent, #4ADE80)" />
    </svg>
  )
}
