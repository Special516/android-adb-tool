export function formatBytes(bytes: number | undefined | null): string {
  if (!bytes || bytes <= 0) return '—'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value >= 100 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
}

export const STATE_LABEL: Record<string, string> = {
  device: '在线',
  discovered: '待连接',
  offline: '离线',
  unauthorized: '未授权',
  'no permissions': '无权限',
  bootloader: 'Bootloader',
  recovery: 'Recovery',
  unknown: '未知',
}

export function stateLabel(state: string): string {
  return STATE_LABEL[state] ?? state
}

export function stateTone(state: string): string {
  if (state === 'device') return 'ok'
  if (state === 'discovered') return 'info'
  if (state === 'unauthorized') return 'warn'
  return 'danger'
}
