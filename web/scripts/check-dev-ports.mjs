import net from 'node:net'

// vite.config.ts 里 /api 固定代理到 3001，前端固定在 5173。
// 两个端口被上一次没退干净的 dev 进程占用时，新起的一端会静默失败，
// 页面就会继续连着旧的后端（扫描接口返回旧结果）。启动时先挡一道。
const ports = [
  { port: 3001, name: '后端 API' },
  { port: 5173, name: '前端 Vite' },
]

function isFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer()
    server.once('error', () => resolve(false))
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)))
  })
}

const occupied = []
for (const item of ports) {
  if (!(await isFree(item.port))) occupied.push(item)
}

if (occupied.length) {
  const list = occupied.map((item) => `  - ${item.port} (${item.name})`).join('\n')
  console.error(`\n端口已被占用，npm run dev 不会覆盖旧进程：\n${list}\n`)
  console.error('请先在旧终端按 Ctrl+C 退出上一次 dev，或结束占用端口的 node 进程后重试。\n')
  process.exit(1)
}
