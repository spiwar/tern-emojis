import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { image } from './expected-image'

const src = join(import.meta.dir, '../src')

test('PTY child gets Tern state and raw input, streams assistant Markdown, and returns its exit code', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'emoji terminal '))
  try {
    const webp = 'UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA=='
    const rendered = `Hi ${image(':wave:', `data:image/webp;base64,${webp}`)}`
    writeFileSync(join(dir, 'wave.webp'), Buffer.from(webp, 'base64'))
    const frame = { sf: 'acp', s: 1, ops: [
      ['add', 'reply', 'acp', null, { id: 'reply', k: 'md', p: { role: 'omp.assistant', text: 'Hi :wave:' } }],
    ] }
    const fixture = join(dir, 'child.ts')
    writeFileSync(fixture, `
      if (!process.stdin.isTTY || !process.stdout.isTTY || !process.stderr.isTTY) process.exit(2)
      if (process.env.TERN_PANE !== 'smoke-pane' || process.env.TERN_TSP !== '1') process.exit(3)
      process.stdin.setRawMode(true)
      process.stdin.once('data', bytes => {
        if (bytes.toString() !== 'x') process.exit(4)
        process.stdout.write(${JSON.stringify(`\x1b_tsp;f;${JSON.stringify(frame)}\x1b\\`)}, () => process.exit(23))
      })
      process.stdout.write('READY')
    `)
    const runner = `
      import { runTerminal } from ${JSON.stringify(join(src, 'transport.ts'))}
      import { loadEmojiPack } from ${JSON.stringify(join(src, 'emoji-pack.ts'))}
      process.exitCode = await runTerminal([process.execPath, ${JSON.stringify(fixture)}], process.env,
        loadEmojiPack(${JSON.stringify(dir)}))
    `
    const wrapper = Bun.spawn([process.execPath, '-e', runner], {
      env: { ...process.env, TERN_PANE: 'smoke-pane', TERN_TSP: '1' },
      stdin: 'pipe', stdout: 'pipe', stderr: 'pipe', timeout: 7000,
    })
    try {
      const errors = new Response(wrapper.stderr).text()
      let output = '', sent = false
      for await (const chunk of wrapper.stdout) {
        output += Buffer.from(chunk).toString('latin1')
        if (!sent && output.includes('READY')) {
          sent = true
          wrapper.stdin.write('x')
          await wrapper.stdin.flush()
        }
      }
      expect(await wrapper.exited, await errors).toBe(23)
      expect(output).toContain(JSON.stringify(rendered))
      expect(output).not.toContain('wave.webp')
    } finally {
      if (wrapper.exitCode === null) wrapper.kill()
      await wrapper.exited
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 10000)
