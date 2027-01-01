import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { motionStyle } from '../src/motion-style'

const root = resolve(import.meta.dir, '..')
const dist = join(root, 'dist')

const build = await Bun.build({
  entrypoints: [join(root, 'src', 'prepare.ts')],
  outdir: dist,
  target: 'bun',
  minify: true,
})
if (!build.success) {
  for (const message of build.logs) console.error(message)
  process.exit(1)
}

writeFileSync(join(dist, 'motion.css'), motionStyle())

const licenses = join(dist, 'licenses', 'imagescript')
rmSync(licenses, { recursive: true, force: true })
mkdirSync(licenses, { recursive: true })
for (const entry of ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'licenses']) {
  cpSync(join(root, 'node_modules', 'imagescript', entry), join(licenses, entry), { recursive: true })
}
