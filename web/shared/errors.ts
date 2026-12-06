/**
 * 把 adb / 系统返回的原始报错翻译成用户看得懂的话。
 * 电脑端和手机端共用：两边拿到的都是设备原样输出的文本，规则完全一致。
 */
const RULES: Array<[RegExp, string]> = [
  [/Connection refused/i, '目标设备没有开放调试端口，或端口号不对（默认 5555）'],
  [/failed to connect|unable to connect|cannot connect/i, '连接失败：确认设备已开启网络调试，且地址填写正确'],
  [/timed? ?out/i, '连接超时：确认两台设备在同一网络，或数据线接触不良'],
  [/device (?:')?unauthorized(?:')?/i, '设备未授权：请在目标设备屏幕上点「允许调试」，然后重新连接'],
  [/device (?:')?offline(?:')?/i, '设备已离线：请重新插拔数据线，或重新连接网络调试'],
  [/no permissions/i, '没有设备访问权限：macOS 需重新插拔数据线，或在系统设置中允许终端访问'],
  [/more than one (?:device|emulator)/i, '连接了多台设备，请先指定要操作哪一台'],
  [/device (?:')?[^\s']+(?:')? not found|no devices\/emulators found|error: no devices/i, '设备未连接：请检查数据线或网络连接'],
  [/INSTALL_FAILED_INSUFFICIENT_STORAGE/i, '设备存储空间不足，请先清理'],
  [/INSTALL_FAILED_UPDATE_INCOMPATIBLE/i, '签名不一致：设备上已装的版本来自不同来源，请先卸载旧版'],
  [/INSTALL_FAILED_VERSION_DOWNGRADE/i, '版本低于已安装版本：需允许降级安装'],
  [/INSTALL_FAILED_OLDER_SDK/i, '这个 App 要求更高的 Android 版本，当前设备达不到'],
  [/INSTALL_FAILED_NEWER_SDK/i, '这个 App 不支持当前设备较低的 Android 版本'],
  [/INSTALL_FAILED_USER_RESTRICTED/i, '设备禁止安装第三方应用，请先在系统设置里放开限制'],
  [/INSTALL_FAILED_ALREADY_EXISTS/i, '应用已存在，请先卸载再装'],
  [/INSTALL_FAILED_INVALID_APK/i, 'APK 文件无效或已损坏'],
  [/INSTALL_FAILED_TEST_ONLY/i, '这是调试版 APK，设备拒绝安装'],
  [/INSTALL_PARSE_FAILED/i, 'APK 解析失败，文件可能不完整'],
  [/INSTALL_FAILED_NO_MATCHING_ABIS/i, '设备 CPU 架构不匹配，装不了这个包'],
  [/DELETE_FAILED_INTERNAL_ERROR|DELETE_FAILED_USER_RESTRICTED|DELETE_FAILED_OWNER_BLOCKED/i, '系统预装应用无法直接卸载，请改用「停用」或 --user 0 方式'],
  [/not installed for/i, '该应用在当前用户下不存在'],
  [/Unknown package/i, '找不到这个包名'],
  [/Permission Denial/i, '权限不足：该操作需要设备已 root'],
  [/closed|broken pipe|connection reset/i, '连接中断：设备可能已断开'],
]

export function humanize(raw: string): string {
  const text = (raw || '').trim()
  if (!text) return '操作失败，且没有返回任何信息'

  for (const [re, msg] of RULES) {
    if (re.test(text)) return msg
  }

  const failure = /Failure \[([A-Z_]+)\]/.exec(text)
  if (failure) return `安装失败：${failure[1]}`

  const tail = text.split('\n').filter(Boolean).slice(-3).join(' ').trim()
  return tail.length > 160 ? `${tail.slice(0, 160)}…` : tail
}
