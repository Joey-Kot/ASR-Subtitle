import { createHash } from 'node:crypto'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { zipSync, unzipSync } from 'fflate'
import { archiveFiles, archiveName } from './files.mjs'
const content = {}
for (const file of archiveFiles) content[file] = new Uint8Array(await readFile('dist/' + file))
const zip = zipSync(content, { level: 9, mtime: new Date(2021, 0, 1) })
const extracted = unzipSync(zip)
for (const [k, v] of Object.entries(content)) if (!Buffer.from(v).equals(extracted[k])) throw Error(k)
const version = JSON.parse(Buffer.from(content['manifest.json']).toString()).version
const name = archiveName(version)
const dest = 'artifacts/' + name
const digest = createHash('sha256').update(zip).digest('hex')
await mkdir('artifacts', { recursive: true })
await writeFile(dest, zip)
await writeFile(dest + '.sha256', digest + '  ' + name + '\n')
console.log(dest, archiveFiles.length + ' files', zip.length + ' bytes')
console.log(digest + '  ' + name)
