import { readFileSync, writeFileSync } from 'node:fs'

const [, , serial, listPath = '/tmp/pkgs.txt', outPath = '/tmp/labels.txt'] = process.argv
const base = 'http://127.0.0.1:3001'

const packages = readFileSync(listPath, 'utf8')
  .split('\n')
  .map((line) => line.trim())
  .filter(Boolean)

const results: Array<[string, string]> = []
let cursor = 0

async function worker() {
  while (cursor < packages.length) {
    const pkg = packages[cursor]
    cursor += 1
    try {
      const response = await fetch(`${base}/api/devices/${encodeURIComponent(serial)}/apps/${encodeURIComponent(pkg)}/meta`)
      const data = (await response.json()) as { label?: string; packageName?: string }
      results.push([data.label ?? '', pkg])
    } catch {
      results.push(['<失败>', pkg])
    }
  }
}

await Promise.all(Array.from({ length: 5 }, () => worker()))

results.sort((a, b) => a[0].localeCompare(b[0]))
writeFileSync(outPath, results.map(([label, pkg]) => `${label}\t${pkg}`).join('\n'))
console.log(`完成 ${results.length} 个`)
