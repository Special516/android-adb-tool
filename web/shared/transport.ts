/**
 * 业务逻辑与「怎么连到设备」之间的唯一接口。
 *
 * 电脑端：由 adb 可执行文件实现
 * 手机端：由 Capacitor 原生插件（dadb）实现
 * 两边的业务代码只认这个接口，所以是同一份。
 */
export interface ShellOutcome {
  stdout: string
  stderr: string
  code: number
}

export interface AdbTransport {
  /** 在设备上执行 shell 命令，等它跑完并收集全部输出 */
  shell(command: string): Promise<ShellOutcome>
  /** 执行会产生二进制输出的命令（截图、抽取 APK 内的文件），返回原始字节 */
  binary(command: string): Promise<Uint8Array>
  /**
   * 发出命令后不等待它正常结束。用于「重启」这类命令——
   * 设备一重启连接就断，等下去只会等到一个「连接关闭」的报错，但命令其实已经生效了。
   * 没有这个能力的实现可以不提供，业务代码会退化为普通 shell 并容忍连接中断。
   */
  detached?(command: string): Promise<void>
}

/** shell 单引号包裹。路径里带空格、等号、加号时不能用双引号 */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}
