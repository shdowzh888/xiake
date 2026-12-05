// 极简弹簧 —— 界面「活着」的核心
//
// 与 CSS 过渡的差别：过渡从固定起点按固定时长播放，中途改目标会跳变；
// 弹簧从**当前值 + 当前速度**出发追新目标，所以任何时刻都可以被打断、可以反向，手感连续。
//
// 参数按 Apple 的两个设计师友好量来选：
//   response（响应时间，秒）→ 越小越快；damping ratio（阻尼比）→ 1 = 临界阻尼不过冲
// 这里把 (response, dampingRatio) 换算成 (stiffness, damping)：
//   stiffness = (2π / response)² · mass      damping = 4π · dampingRatio · mass / response

export interface SpringConfig {
  /** 响应时间（秒）：值到达目标的大致快慢，不是时长 */
  response?: number
  /** 阻尼比：1 = 临界阻尼（不弹），<1 会过冲 */
  dampingRatio?: number
  mass?: number
}

const DEFAULTS: Required<SpringConfig> = { response: 0.32, dampingRatio: 1, mass: 1 }

type Listener = (value: number, settled: boolean) => void

export class Spring {
  value: number
  velocity = 0
  target: number
  private raf: number | null = null
  private last = 0
  private listeners = new Set<Listener>()
  private readonly cfg: Required<SpringConfig>

  constructor(initial: number, config: SpringConfig = {}) {
    this.cfg = { ...DEFAULTS, ...config }
    this.value = initial
    this.target = initial
  }

  /** 订阅当前值；订阅时立刻回放一次，调用方不用处理初值 */
  subscribe(fn: Listener): () => void {
    this.listeners.add(fn)
    fn(this.value, true)
    return () => { this.listeners.delete(fn) }
  }

  /** 追新目标：保留当前速度，中途反复调用也不会顿 */
  setTarget(target: number): void {
    if (prefersReducedMotion()) {
      this.jump(target)
      return
    }
    this.target = target
    this.start()
  }

  /** 直接落到某值（挂载时的初始态、reduced-motion 降级） */
  jump(value: number): void {
    this.stop()
    this.value = value
    this.target = value
    this.velocity = 0
    this.emit(true)
  }

  stop(): void {
    if (this.raf !== null) {
      cancelAnimationFrame(this.raf)
      this.raf = null
    }
  }

  private start(): void {
    if (this.raf !== null) return
    this.last = performance.now()
    const tick = (now: number) => {
      // 切后台回来时 dt 会很大，夹到 1/30s 以免一次积分飞出去
      const dt = Math.min((now - this.last) / 1000, 1 / 30)
      this.last = now
      const { response, dampingRatio, mass } = this.cfg
      const stiffness = Math.pow((2 * Math.PI) / response, 2) * mass
      const damping = (4 * Math.PI * dampingRatio * mass) / response
      // 半隐式欧拉：先更新速度再更新位置，稳定且速度连续
      const acc = (-stiffness * (this.value - this.target) - damping * this.velocity) / mass
      this.velocity += acc * dt
      this.value += this.velocity * dt
      const settled =
        Math.abs(this.value - this.target) < 0.001 && Math.abs(this.velocity) < 0.01
      if (settled) {
        this.value = this.target
        this.velocity = 0
      }
      this.emit(settled)
      if (settled) {
        this.raf = null
        return
      }
      this.raf = requestAnimationFrame(tick)
    }
    this.raf = requestAnimationFrame(tick)
  }

  private emit(settled: boolean): void {
    this.listeners.forEach((fn) => fn(this.value, settled))
  }
}

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
}
