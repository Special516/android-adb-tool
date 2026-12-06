import { describe, expect, it } from 'vitest'
import { scoreLocale } from '../shared/appmeta/arsc'

function score(language: string, country: string) {
  return scoreLocale({ language, country })
}

describe('资源语言选择的优先级', () => {
  it('简体中文高于繁体中文', () => {
    expect(score('zh', 'CN')).toBeGreaterThan(score('zh', 'TW'))
    expect(score('zh', 'CN')).toBeGreaterThan(score('zh', 'HK'))
  })

  it('默认资源高于其他中文地区（否则讯飞会显示成繁体）', () => {
    expect(score('', '')).toBeGreaterThan(score('zh', 'TW'))
    expect(score('', '')).toBeGreaterThan(score('zh', 'HK'))
  })

  it('仅语言的中文高于默认资源', () => {
    expect(score('zh', '')).toBeGreaterThan(score('', ''))
  })

  it('其他语言排在最后', () => {
    expect(score('zh', 'TW')).toBeGreaterThan(score('en', ''))
    expect(score('ja', '')).toBe(1)
  })

  it('指定设备语言时完全匹配最高', () => {
    expect(scoreLocale({ language: 'zh', country: 'TW' }, { language: 'zh', country: 'TW' })).toBeGreaterThan(
      score('zh', 'CN'),
    )
  })
})
