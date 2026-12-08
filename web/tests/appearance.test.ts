import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8')

const css = read('src/style.css')
const styles = read('../android/app/src/main/res/values/styles.xml')
const colors = read('../android/app/src/main/res/values/colors.xml')
const activity = read('../android/app/src/main/java/com/funtal/adbtool/MainActivity.java')

describe('顶部导航与原生状态栏', () => {
  it('手机端顶栏更高，而且背景不透明', () => {
    const mobile = css.slice(css.indexOf('@media (max-width: 720px)'))
    const topbar = /\.topbar\s*\{([\s\S]*?)\}/.exec(mobile)?.[1] ?? ''

    expect(topbar).toMatch(/min-height:\s*64px/)
    expect(topbar).toMatch(/background:\s*var\(--panel\)/)
    expect(topbar).toMatch(/padding:\s*calc\(18px \+ env\(safe-area-inset-top\)\)/)
  })

  it('状态栏颜色跟顶栏一样，导航栏颜色跟页面底色一样', () => {
    const panel = /--panel:\s*(#[0-9a-f]{6})/i.exec(css)?.[1]
    const bg = /--bg:\s*(#[0-9a-f]{6})/i.exec(css)?.[1]
    const status = /adbtool_status_bar">\s*(#[0-9a-f]{6})/i.exec(colors)?.[1]
    const nav = /adbtool_nav_bar">\s*(#[0-9a-f]{6})/i.exec(colors)?.[1]

    expect(panel).toBeTruthy()
    expect(status?.toUpperCase()).toBe(panel?.toUpperCase())
    expect(nav?.toUpperCase()).toBe(bg?.toUpperCase())

    expect(styles).toContain('@color/adbtool_status_bar')
    expect(styles).toContain('android:windowLightStatusBar')
    expect(activity).toContain('setStatusBarColor')
    expect(read('index.html')).toContain(`content="${panel}"`)
  })
})

describe('ADB 命令页输入框', () => {
  const input = /\.cmd-input\s*\{([\s\S]*?)\}/.exec(css)?.[1] ?? ''

  it('渲染成代码输入框，且不允许手动拖动调整大小', () => {
    expect(input).toMatch(/resize:\s*none/)
    expect(input).toMatch(/background:\s*var\(--bg\)/)
    expect(input).toMatch(/border:\s*1px solid var\(--line\)/)
    expect(input).toMatch(/border-radius:\s*10px/)
    expect(input).toMatch(/color:\s*var\(--text\)/)
  })

  it('聚焦时用主题色描边，不出现浏览器默认焦点框', () => {
    expect(input).toMatch(/outline:\s*none/)
    expect(css).toMatch(/\.cmd-input:focus\s*\{[\s\S]*border-color:\s*var\(--accent\)/)
  })
})

describe('启动页', () => {
  it('启动图居中显示，不被系统按屏幕比例拉伸', () => {
    const launch = /<style name="AppTheme\.NoActionBarLaunch"[^>]*>([\s\S]*?)<\/style>/.exec(styles)?.[1] ?? ''
    const splashBg = read('../android/app/src/main/res/drawable/splash_bg.xml')

    expect(launch).toMatch(/android:windowBackground">@drawable\/splash_bg</)
    expect(splashBg).toMatch(/android:drawable="@color\/adbtool_splash_bg"/)
    expect(splashBg).toMatch(/<bitmap[\s\S]*android:gravity="center"/)
  })
})
