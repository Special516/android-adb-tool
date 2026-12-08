import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { helperNeedsPush } from '../server/appmeta/helper'

const read = (relative: string) => readFileSync(resolve(process.cwd(), relative), 'utf8')

describe('helper 部署探测', () => {
  const sha = 'd4b7312b8d4b608f2e7ebf15d8800535d0cd5cd0'

  it('设备端没有文件或没有 sha1sum 时推送', () => {
    expect(helperNeedsPush(sha, '')).toBe(true)
  })

  it('哈希不同时推送，即使文件大小没变也能覆盖旧版本 helper', () => {
    expect(helperNeedsPush(sha, '0000000000000000000000000000000000000000  /data/local/tmp/adbtool/adbhelper-server.apk')).toBe(true)
  })

  it('哈希一致时直接执行，不重复推送', () => {
    expect(helperNeedsPush(sha, `${sha}  /data/local/tmp/adbtool/adbhelper-server.apk\n`)).toBe(false)
    expect(helperNeedsPush(sha, ` ${sha.toUpperCase()} `)).toBe(false)
  })

  it('电脑端整目录拉取 helper 图标，避免每个应用一次 adb pull', () => {
    const helper = read('server/appmeta/helper.ts')
    const index = read('server/appmeta/index.ts')

    expect(helper).toMatch(/pullHelperIcons/)
    expect(helper).toMatch(/'pull', `\$\{helperRoot\}\/icons`, localParent/)
    // adb pull 会在已存在的本地目录下再建一层 icons，图标要到这一层去找
    expect(helper).toMatch(/path\.join\(localParent, 'icons'\)/)
    expect(index).toMatch(/helperIconDirs/)
    expect(index).toMatch(/pullHelperIcons\(serial, parent\)/)
    expect(index).toMatch(/rmSync\(parent, \{ recursive: true, force: true \}\)/)
    expect(index).toMatch(/helperLoading/)
    expect(index).toMatch(/loadHelperRows\(serial\)/)
  })
})
