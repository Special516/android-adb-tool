import { onBeforeUnmount, watch, type Ref } from 'vue'

/**
 * 弹层打开时锁住页面滚动。
 *
 * 用计数而不是布尔值：确认框可以叠在应用详情面板上，
 * 关掉上面那一层时下面那层还开着，不能提前把滚动放出来。
 */
let locks = 0
let bodyOverflow = ''
let htmlOverflow = ''

function acquire() {
  if (locks === 0) {
    bodyOverflow = document.body.style.overflow
    htmlOverflow = document.documentElement.style.overflow
    document.body.style.overflow = 'hidden'
    document.documentElement.style.overflow = 'hidden'
  }
  locks += 1
}

function release() {
  if (locks === 0) return
  locks -= 1
  if (locks === 0) {
    document.body.style.overflow = bodyOverflow
    document.documentElement.style.overflow = htmlOverflow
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
