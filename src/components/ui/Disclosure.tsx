// 折叠区 —— 高度由弹簧驱动：展开 / 收起中途再点一次，会从当前高度带着速度反向，
// 而不是等上一次过渡播完再开始。直接写 DOM style，不触发 React 重渲染。

import { useEffect, useLayoutEffect, useRef } from 'react'
import { Spring } from '@/lib/spring'

interface DisclosureProps {
  open: boolean
  children: React.ReactNode
  className?: string
}

export default function Disclosure({ open, children, className = '' }: DisclosureProps) {
  const outer = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const springRef = useRef<Spring | null>(null)
  if (!springRef.current) springRef.current = new Spring(0, { response: 0.34, dampingRatio: 1 })
  const first = useRef(true)

  useEffect(() => {
    const el = outer.current
    const spring = springRef.current!
    if (!el) return
    const unsub = spring.subscribe((v) => { el.style.height = `${v}px` })
    return () => { unsub(); spring.stop() }
  }, [])

  useLayoutEffect(() => {
    const spring = springRef.current
    if (!spring) return
    const h = inner.current?.scrollHeight ?? 0
    if (first.current) {
      first.current = false
      spring.jump(open ? h : 0)
      return
    }
    spring.setTarget(open ? h : 0)
  }, [open, children])

  return (
    <div ref={outer} className={className} style={{ overflow: 'hidden', height: 0 }} aria-hidden={!open}>
      <div ref={inner}>{children}</div>
    </div>
  )
}
