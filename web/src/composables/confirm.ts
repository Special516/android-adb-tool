import { reactive, readonly } from 'vue'

/**
 * 应用内的确认弹窗。
 *
 * 不用 window.confirm：在 Android WebView 里它渲染出来是系统原生的弹窗，
 * 和应用画风完全脱节，也没法表达「这是危险操作」。
 */

export interface ConfirmOptions {
  title: string
  /** 支持 \n 换行 */
  message: string
  confirmText?: string
  cancelText?: string
  /** 危险操作（卸载、清除数据）确认键用红色 */
  danger?: boolean
}

interface Pending {
  title: string
  message: string
  confirmText: string
  cancelText: string
  danger: boolean
  settle: (confirmed: boolean) => void
}

const state = reactive<{ current: Pending | null }>({ current: null })

/** 弹出确认框，返回用户是否点了确认 */
export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  // 同时只留一个。前一个还没回答就来了新的，前一个按「取消」处理
  state.current?.settle(false)

  return new Promise((resolve) => {
    state.current = {
      title: options.title,
      message: options.message,
      confirmText: options.confirmText ?? '确定',
      cancelText: options.cancelText ?? '取消',
      danger: options.danger ?? false,
      settle: resolve,
    }
  })
}

function settle(result: boolean): void {
  const current = state.current
  state.current = null
  current?.settle(result)
}

export function useConfirm() {
  return { state: readonly(state), settle }
}
