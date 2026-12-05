// 开关 —— 滑块位置由弹簧驱动：快速连点时不会跳变，而是带着速度追过去

import { useEffect, useRef, useState } from 'react'
import { Spring } from '@/lib/spring'

interface SwitchProps {
  checked: boolean
  onChange: (next: boolean) => void
  disabled?: boolean
  label?: string
}

const TRAVEL = 16 // 滑块从左到右的位移（px）

export default function Switch({ checked, onChange, disabled, label }: SwitchProps) {
  const springRef = useRef<Spring | null>(null)
  if (!springRef.current) springRef.current = new Spring(checked ? 1 : 0, { response: 0.28, dampingRatio: 1 })
  const [pos, setPos] = useState(checked ? 1 : 0)

  useEffect(() => {
    const spring = springRef.current!
    const unsub = spring.subscribe((v) => setPos(v))
    return () => { unsub(); spring.stop() }
  }, [])

  useEffect(() => {
    springRef.current?.setTarget(checked ? 1 : 0)
  }, [checked])

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`mc-press relative w-[42px] h-[26px] rounded-full shrink-0 cursor-pointer transition-colors duration-200 disabled:opacity-40 disabled:cursor-not-allowed ${
        checked ? 'bg-mc-brand' : 'bg-mc-fill'
      }`}
    >
      <span
        className="absolute top-[3px] left-[3px] w-5 h-5 rounded-full bg-white"
        style={{
          transform: `translateX(${pos * TRAVEL}px)`,
          boxShadow: '0 1px 3px rgba(0, 0, 0, 0.28), 0 0 0 0.5px rgba(0, 0, 0, 0.06)',
        }}
      />
    </button>
  )
}
