import { onBeforeUnmount, watch, type Ref } from 'vue'

/**
 * 弹层打开时拦住背景滚动，但不碰 html/body 的样式。
 *
 * 之前把滚动容器设成 overflow:hidden（或 position:fixed）都会在手机 WebView 上
 * 改动滚动位置：要么背景弹回顶部，要么整页偏移。现在只拦手势，滚动位置原样保留。
 * 弹层内部（.sheet / .shot-modal）的滚动要放行，否则详情太长时没法看。
 *
 * 用计数而不是布尔值：确认框可以叠在应用详情面板上，
 * 关掉上面那一层时下面那层还开着，不能提前把滚动放出来。
 */
let locks = 0
let listening = false

function inDialogScrollArea(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  return Boolean(target.closest('.sheet, .shot-modal'))
}

function blockScroll(event: Event) {
  if (inDialogScrollArea(event.target)) return
  event.preventDefault()
}

const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ', 'Spacebar'])

function blockKeys(event: KeyboardEvent) {
  if (inDialogScrollArea(event.target)) return
  if (SCROLL_KEYS.has(event.key)) event.preventDefault()
}

function acquire() {
  if (locks === 0) {
    document.addEventListener('touchmove', blockScroll, { passive: false })
    document.addEventListener('wheel', blockScroll, { passive: false })
    document.addEventListener('keydown', blockKeys)
    listening = true
  }
  locks += 1
}

function release() {
  if (locks === 0) return
  locks -= 1
  if (locks === 0 && listening) {
    document.removeEventListener('touchmove', blockScroll)
    document.removeEventListener('wheel', blockScroll)
    document.removeEventListener('keydown', blockKeys)
    listening = false
  }
}

/**
 * 组件存活期间锁滚动；传 ref 时按开关锁（给一直挂载着的确认框用）。
 */
export function useScrollLock(active?: Ref<boolean>): void {
  let held = false

  const sync = () => {
    const on = active ? active.value : true
    if (on && !held) {
      acquire()
      held = true
    } else if (!on && held) {
      release()
      held = false
    }
  }

  if (active) watch(active, sync, { immediate: true })
  else sync()

  onBeforeUnmount(() => {
    if (held) {
      release()
      held = false
    }
  })
}
