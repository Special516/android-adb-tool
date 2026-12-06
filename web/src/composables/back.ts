import { onBeforeUnmount } from 'vue'

/**
 * 弹层栈，给安卓返回键用。
 *
 * 返回键的语义是「关掉最上面那一层」，而不是「退出应用」。
 * 每个弹层挂载时登记自己的关闭方法，返回键先弹栈，栈空了才轮到页面导航。
 */
const stack: Array<() => void> = []

/** 登记一个弹层，返回取消登记的函数。给条件出现的弹层用（比如下拉菜单） */
export function registerLayer(close: () => void): () => void {
  stack.push(close)
  return () => {
    const index = stack.lastIndexOf(close)
    if (index >= 0) stack.splice(index, 1)
  }
}

/** 在组件 setup 里调用：组件卸载时自动取消登记 */
export function useBackLayer(close: () => void): void {
  const unregister = registerLayer(close)
  onBeforeUnmount(unregister)
}

/** 关掉最上层的弹层。返回是否真的关了东西 */
export function dismissTopLayer(): boolean {
  const top = stack.pop()
  if (!top) return false
  top()
  return true
}
