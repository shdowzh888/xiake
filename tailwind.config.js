/** @type {import('tailwindcss').Config} */

// 实色令牌走「通道三元组」：只有 rgb(var(--x-rgb) / <alpha-value>) 这种形式才能写
// bg-mc-error/10、border-mc-border/50 等透明度变体；直接写 var(--x) 时这类写法会被 Tailwind 静默丢弃。
// 半透明令牌（rgba）本身自带透明度，只能原样使用。
const rgb = (name) => `rgb(var(--${name}-rgb) / <alpha-value>)`

export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        // OpenClaw 风设计 token — CSS variables 驱动主题（取值见 globals.css）
        mc: {
          chrome: rgb('bg-chrome'),
          bg: rgb('bg-base'),
          surface: rgb('bg-surface'),
          elevated: rgb('bg-elevated'),
          hover: 'var(--bg-hover)',
          'bg-active': 'var(--bg-active)',
          border: rgb('border-default'),
          'border-subtle': 'var(--border-subtle)',
          'border-hover': 'var(--border-hover)',
          'border-focus': rgb('border-focus'),
          separator: 'var(--separator)',
          fill: 'var(--fill)',
          'material-bar': 'var(--material-bar)',
          'overlay-scrim': 'var(--overlay-scrim)',
          text: rgb('text-primary'),
          'text-secondary': rgb('text-secondary'),
          'text-muted': rgb('text-muted'),
          'text-accent': rgb('text-accent'),
          accent: rgb('accent'),
          'accent-hover': rgb('accent-hover'),
          brand: rgb('brand'),
          'brand-hover': rgb('brand-hover'),
          'brand-soft': 'var(--brand-soft)',
          'brand-text': rgb('brand-text'),
          'user-bubble': 'var(--user-bubble)',
          'user-bubble-text': rgb('user-bubble-text'),
          'assistant-bubble': rgb('assistant-bubble'),
          success: rgb('success'),
          error: rgb('error'),
          warning: rgb('warning'),
        },
      },
      fontFamily: {
        sans: ['Inter', '-apple-system', 'BlinkMacSystemFont', '"PingFang SC"', '"Microsoft YaHei UI"', '"Segoe UI"', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono"', '"Fira Code"', '"Cascadia Code"', 'Consolas', 'monospace'],
      },
      // 字号全部用 rem：设置页的「界面字号」改的是 <html> 的 font-size
      fontSize: {
        '2xs': ['0.6875rem', { lineHeight: '1rem' }],    // 11px
        xs: ['0.75rem', { lineHeight: '1rem' }],         // 12px
        sm: ['0.8125rem', { lineHeight: '1.25rem' }],    // 13px
        base: ['0.875rem', { lineHeight: '1.5rem' }],    // 14px
        lg: ['1rem', { lineHeight: '1.5rem' }],          // 16px
        xl: ['1.25rem', { lineHeight: '1.75rem' }],      // 20px
        '2xl': ['1.5rem', { lineHeight: '2rem' }],       // 24px
        '3xl': ['1.875rem', { lineHeight: '2.5rem' }],   // 30px
      },
      letterSpacing: {
        // 大字号收紧、小字号放宽（见 .mc-label）
        heading: '-0.02em',
        'caption': '0.01em',
      },
      spacing: {
        sidebar: '52px',
        'sidebar-expanded': '220px',
        'conv-list': '220px',
      },
      borderRadius: {
        // 桌面工具的克制口径：卡片 9–10px、控件 5–7px，不再走「大圆角」
        sm: '3px',
        md: '5px',
        lg: '7px',
        xl: '9px',
        '2xl': '11px',
        '3xl': '14px',
      },
      borderWidth: {
        '1': '1px',
      },
      boxShadow: {
        // 与 globals.css 的分层阴影一一对应
        'mc-card': 'var(--shadow-card)',
        'mc-float': 'var(--shadow-float)',
        'mc-popover': 'var(--shadow-popover)',
      },
      animation: {
        'fade-in': 'fadeIn 0.2s ease-out',
        'slide-up': 'slideUp 0.24s cubic-bezier(0.2, 0.8, 0.2, 1)',
        'slide-down-out': 'slideDownOut 0.12s ease-in forwards',
        'pulse-subtle': 'pulseSubtle 2s ease-in-out infinite',
      },
      keyframes: {
        fadeIn: {
          '0%': { opacity: '0' },
          '100%': { opacity: '1' },
        },
        slideUp: {
          '0%': { opacity: '0', transform: 'translateY(6px) scale(0.98)' },
          '100%': { opacity: '1', transform: 'translateY(0) scale(1)' },
        },
        // chip 删除时的出场：与 slideUp 镜像 + 轻微缩放，告诉视觉"它正在离开"
        slideDownOut: {
          '0%': { opacity: '1', transform: 'translateY(0) scale(1)' },
          '100%': { opacity: '0', transform: 'translateY(4px) scale(0.95)' },
        },
        pulseSubtle: {
          '0%, 100%': { opacity: '1' },
          '50%': { opacity: '0.7' },
        },
      },
    },
  },
  plugins: [],
}
