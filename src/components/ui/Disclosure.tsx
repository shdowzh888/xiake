// 折叠区 —— 高度由弹簧驱动：展开 / 收起中途再点一次，会从当前高度带着速度反向，
// 而不是等上一次过渡播完再开始。直接写 DOM style，不触发 React 重渲染。

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Spring } from '@/lib/spring'

interface DisclosureProps {
  open: boolean
  children: React.ReactNode
  className?: string
  /** 折叠态懒挂载、收起动画结束后卸载内部 DOM，避免大输出工具卡在折叠态长期占内存和排版 */
  unmountOnClose?: boolean
}

export default function Disclosure({ open, children, className = '', unmountOnClose = false }: DisclosureProps) {
  const outer = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const [spring] = useState(() => new Spring(0, { response: 0.34, dampingRatio: 1 }))
  const first = useRef(true)
  // 当 unmountOnClose 为 true 时：初始折叠不挂载，展开立即挂；
  // 弹簧高度 > 0.5 时保持挂载以播完收起动画，落回 <= 0.5 时卸载释放 DOM
  const [hasHeight, setHasHeight] = useState(open)
  const mounted = !unmountOnClose || open || hasHeight

  useEffect(() => {
    const el = outer.current
    if (!el) return
    const unsub = spring.subscribe((v) => {
      el.style.height = `${v}px`
      if (unmountOnClose) {
        setHasHeight((prev) => {
          const next = v > 0.5
          return prev === next ? prev : next
        })
      }
    })
    return () => {
      unsub()
      spring.stop()
    }
  }, [spring, unmountOnClose])

  useLayoutEffect(() => {
    if (!mounted) {
      if (first.current) {
        first.current = false
        spring.jump(0)
      }
      return
    }
    const h = inner.current?.scrollHeight ?? 0
    if (first.current) {
      first.current = false
      spring.jump(open ? h : 0)
      return
    }
    spring.setTarget(open ? h : 0)
  }, [open, mounted, children, spring])

  return (
    <div ref={outer} className={className} style={{ overflow: 'hidden', height: 0 }} aria-hidden={!open}>
      <div ref={inner}>{mounted ? children : null}</div>
    </div>
  )
}
