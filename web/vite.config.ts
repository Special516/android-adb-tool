import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'
import { flexGapFallback } from './scripts/postcss/flex-gap'

export default defineConfig({
  plugins: [vue()],
  css: {
    postcss: {
      // 把 flex 的 gap 换成 Chrome 83 也能认的外边距，见 scripts/postcss/flex-gap.ts
      plugins: [flexGapFallback()],
    },
  },
  build: {
    // 手机端 WebView 实测是 Chrome 83。Vite 默认目标是 Chrome 87，
    // 高于 83 时 esbuild 会原样保留 ??= / &&= 这类语法，在手机上直接语法错误。
    target: ['chrome83', 'safari14'],
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3001',
        changeOrigin: true,
      },
    },
  },
})
