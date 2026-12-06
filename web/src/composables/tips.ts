import { ref } from 'vue'

/**
 * 说明文字要留出「向左滚动一轮 + 停一下」的时间，间隔太短会滚到一半就换下一条。
 */
export const TIP_INTERVAL_MS = 7000

/** 切换说明时先淡出再淡入，每段各占一半时间。 */
export const TIP_FADE_MS = 180

/** 无缝滚动时，同一段文字末尾到下一次开头之间的空白。 */
export const TIP_GAP_PX = 48

/**
 * 一行放不下的说明走无缝跑马灯：滚过「一段文字 + 间隔」后回到原点，
 * 第二份文字正好接在第一份原来的位置，看上去就是连续循环。
 * 返回一轮的距离和时长（毫秒）；一行放得下时返回 null。
 */
export function tipMarquee(textWidth: number, viewportWidth: number, gapPx = TIP_GAP_PX) {
  // 两三个像素的溢出肉眼看不出来，不值得动一下
  if (!Number.isFinite(textWidth) || !Number.isFinite(viewportWidth) || textWidth <= viewportWidth + 2) return null
  const gap = Number.isFinite(gapPx) ? Math.max(0, Math.round(gapPx)) : 0
  const distance = Math.ceil(textWidth) + gap
  // 距离越长滚得越久，但封顶 6 秒，保证在轮播间隔内至少滚完一轮
  const durationMs = Math.min(6000, Math.max(1200, Math.round(distance * 36)))
  return { distance, durationMs }
}

/**
 * 一次只显示一条说明时的轮播下标。
 *
 * 单独抽出来，是为了能不挂载整个详情页就测到「定时换下一条」——
 * 详情页挂载会牵扯设备轮询、应用列表一堆异步，fake timer 下很难稳定。
 */
export function createTipRotator(count: () => number, intervalMs = TIP_INTERVAL_MS) {
  const index = ref(0)
  let timer: ReturnType<typeof setInterval> | undefined

  // 说明条数会随能力变化（比如没有「发送文件」时只剩两条），别让下标越界
  const total = () => Math.max(1, count())

  function next() {
    index.value = (index.value + 1) % total()
  }

  function go(i: number) {
    const n = total()
    index.value = ((i % n) + n) % n
  }

  function start() {
    stop()
    timer = setInterval(next, intervalMs)
  }

  function stop() {
    if (timer === undefined) return
    clearInterval(timer)
    timer = undefined
  }

  return { index, next, go, start, stop }
}
