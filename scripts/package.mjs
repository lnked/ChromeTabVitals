import { readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs'
import { zipSync } from 'fflate'
const files = {}
for (const item of readdirSync('dist', { recursive: true, withFileTypes: true })) {
  if (!item.isFile()) continue
  const name = item.parentPath.replaceAll('\\', '/').replace(/^dist\/?/, '')
  const key = name ? name + '/' + item.name : item.name
  files[key] = readFileSync('dist/' + key)
}
const { version } = JSON.parse(files['manifest.json'])
mkdirSync('artifacts', { recursive: true })
const output = 'artifacts/ChromeTabVitals-' + version + '.zip'
writeFileSync(output, zipSync(files, { mtime: new Date(2020, 0, 1) }))
console.log(output)
