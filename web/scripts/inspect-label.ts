import { readFileSync } from 'node:fs'
import { parseAxml } from '../shared/appmeta/axml'
import { createArscResolver, inspectResource } from '../shared/appmeta/arsc'

const manifestPath = process.argv[2] ?? '/tmp/m2.bin'
const arscPath = process.argv[3] ?? '/tmp/a2.bin'

const manifest = parseAxml(readFileSync(manifestPath))
console.log('包名 =', manifest.packageName, '| 版本 =', manifest.versionName)

if (manifest.label?.type !== 'ref') {
  console.log('label 不是资源引用：', manifest.label)
  process.exit(0)
}

const arscBuffer = readFileSync(arscPath)
console.log('label 资源 ID = 0x' + manifest.label.id.toString(16))

console.log('\n所有配置块：')
for (const row of inspectResource(arscBuffer, manifest.label.id)) {
  console.log(`  lang=${row.language || '(默认)'} country=${row.country || '-'} score=${row.score} value=${row.value}`)
}

console.log('\n按 zh-CN 选择 =>', createArscResolver(arscBuffer, { language: 'zh', country: 'CN' })(manifest.label.id))
console.log('不指定语言   =>', createArscResolver(arscBuffer)(manifest.label.id))
