import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  build: {
    // 交付运行时由 Axum 服务提供打包页面：构建产物直接落在后端静态目录，
    // 浏览器始终从同一来源读取页面和操作接口。
    outDir: '../backend/static',
    emptyOutDir: true,
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api/': {
        target: 'http://127.0.0.1:18787',
        changeOrigin: true,
        // Only translate the fixed local dev origin. Never turn a foreign Origin into a local one.
        configure(proxy) {
          proxy.on('proxyReq', (outgoing, incoming) => {
            if (incoming.headers.origin === 'http://127.0.0.1:5173') {
              outgoing.setHeader('origin', 'http://127.0.0.1:18787')
            }
          })
        },
      },
    },
  },
})
