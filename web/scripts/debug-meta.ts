import { readFileSync } from 'node:fs'
import { parseAxml } from '../shared/appmeta/axml'
import { createArscResolver } from '../shared/appmeta/arsc'

const manifestBuffer = readFileSync('/tmp/manifest.bin')
const arscBuffer = readFileSync('/tmp/arsc.bin')

const manifest = parseAxml(manifestBuffer)
console.log('manifest =', JSON.stringify(manifest, null, 2))

if (manifest.label?.type === 'ref') {
  const resolve = createArscResolver(arscBuffer)
  console.log('label 解出 =', resolve(manifest.label.id))
}
if (manifest.icon?.type === 'ref') {
  const resolve = createArscResolver(arscBuffer)
  console.log('icon 解出 =', resolve(manifest.icon.id))
}
