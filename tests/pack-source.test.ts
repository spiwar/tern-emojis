import { expect, test } from 'bun:test'
import { join } from 'node:path'

function fixture(script: string) {
  const python = process.env.TERN_EMOJI_PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
  const run = Bun.spawnSync([python, '-I', '-B', '-c', String.raw`
import io, os, stat, sys, tempfile, unittest, zipfile
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0, sys.argv[1])
from pack_source import open_pack

def load(source):
    return open_pack(str(source))

def reject(source, message):
    with unittest.TestCase().assertRaisesRegex(ValueError, message):
        load(source)

def archive(entries):
    data = io.BytesIO()
    with zipfile.ZipFile(data, 'w', zipfile.ZIP_DEFLATED) as z:
        for name, contents in entries:
            z.writestr(name, contents)
    return data.getvalue()

with tempfile.TemporaryDirectory() as folder:
    root = Path(folder)
    path = root / 'My Pack.ZIP'
${script.split('\n').map(line => '    ' + line).join('\n')}
`, join(import.meta.dir, '../src')], { timeout: 8000 })
  expect(run.exitCode, run.stderr.toString()).toBe(0)
}

test('folders include direct images and manifest only, and reject links and special files', () => {
  fixture(`
pack = root / 'My Pack'
pack.mkdir()
reject(pack, 'No images')
files = {'wave.' + ext: b'image' for ext in ('PNG', 'Jpg', 'jpeg', 'GIF', 'WebP', 'svg')}
files['emojis.json'] = b'{}'
for name, contents in files.items():
    (pack / name).write_bytes(contents)
(pack / 'README.md').write_bytes(b'unrelated')
(pack / 'nested').mkdir()
(pack / 'nested' / 'hidden.png').write_bytes(b'ignored')
assert load(pack) == ('My Pack', files)
if hasattr(os, 'mkfifo'):
    os.mkfifo(pack / 'pipe.png')
    reject(pack, 'special files')
    (pack / 'pipe.png').unlink()
try:
    (pack / 'link.png').symlink_to(pack / 'wave.PNG')
except OSError:
    if os.name != 'nt': raise
else:
    reject(pack, 'links')
`)
})

test('flat and wrapped ZIPs preserve names and bytes without extracting repository files', () => {
  fixture(`
files = {'wave.PNG': b'image', 'emojis.json': b'{}'}
for prefix in ('', 'pack-main/'):
    entries = [(prefix + name, data) for name, data in files.items()]
    entries.extend([(prefix + 'docs/', b''), (prefix + 'docs/help.md', b'ignore')])
    path.write_bytes(archive(entries))
    assert load(path) == ('My Pack', files)
    assert list(root.iterdir()) == [path]
`)
})

test('ZIPs reject unsafe paths, links, devices, encryption, corruption and conflicting roots', () => {
  fixture(String.raw`
for name in ('../outside.txt', '/wave.png', 'C:/wave.png', 'a//wave.png', 'a/./wave.png',
             'a\\wave.png', 'wave:ads.png', 'con.png', 'aux .png', 'a./wave.png', 'x\n.png'):
    raw = archive([('ok.gif', b'ok'), (name, b'bad')])
    path.write_bytes(raw.replace(b'a/wave.png', b'a\\wave.png'))
    reject(path, 'unsafe')
for kind in (stat.S_IFLNK, stat.S_IFIFO, stat.S_IFCHR):
    item = zipfile.ZipInfo('bad.png')
    item.create_system = 3
    item.external_attr = (kind | 0o644) << 16
    path.write_bytes(archive([(item, b'target')]))
    reject(path, 'links or special')
for names in [('one/a.png', 'two/b.gif'), ('a.png', 'one/b.png'), ('a/b/c.png',), ('emojis.json', 'one/a.png')]:
    path.write_bytes(archive((name, b'x') for name in names))
    reject(path, 'together')
path.write_bytes(archive([('wave.png', b'a'), ('WAVE.PNG', b'b')]))
reject(path, 'duplicate')
raw = bytearray(archive([('wave.png', b'a')]))
raw[raw.index(b'PK\x01\x02') + 8] |= 1
path.write_bytes(raw)
reject(path, 'Encrypted')
path.write_bytes(raw[:12])
reject(path, 'Invalid')
`)
})

test('enforces per-file, count, compressed and expanded limits', () => {
  fixture(`
image = root / 'wave.png'
image.write_bytes(b'')
reject(root, 'nonempty')
image.write_bytes(bytes(512 * 1024))
assert load(root)[1]['wave.png'] == bytes(512 * 1024)
(root / 'emojis.json').write_bytes(bytes(1024 * 1024 + 1))
reject(root, '1 MiB')
path.write_bytes(archive([('wave.png', bytes(512 * 1024 + 1))]))
reject(path, '512 KiB')
path.write_bytes(archive((str(n) + '.gif', b'x') for n in range(513)))
reject(path, '512 images')
chunk = bytes(512 * 1024)
path.write_bytes(archive((str(n) + '.png', chunk) for n in range(65)))
reject(path, 'uncompressed ZIP exceeds 32 MiB')
with path.open('wb') as f:
    f.truncate(32 * 1024 * 1024 + 1)
reject(path, 'ZIP exceeds 32 MiB')
`)
})

test('only public GitHub repository URLs reach codeload; redirects are not followed', () => {
  fixture(String.raw`
with patch('http.client.HTTPSConnection') as connect:
    base = 'https://github.com/org/repo'
    for source in ('relative/path', 'http://github.com/org/repo', 'https://github.com.evil/org/repo',
                   'https://github.com@evil/org/repo', 'https://token@github.com/org/repo',
                   'https://github.com/org/..', 'https://github.com/org/%2F', 'https://github.com:443/org/repo',
                   base + '/tree/main', base + '#fragment', base + '?ref=x', base + '\n'):
        reject(source, 'GitHub|github')
    connect.assert_not_called()
    connection = connect.return_value
    response = io.BytesIO(archive([('repo-main/wave.png', b'image')]))
    response.status = 200
    connection.getresponse.return_value = response
    assert load(base + '/') == ('repo', {'wave.png': b'image'})
    assert connect.call_args.args == ('codeload.github.com',)
    connection.request.assert_called_once_with('GET', '/org/repo/zip/HEAD')
    assert response.closed
    connection.close.assert_called_once()
    connection.reset_mock()
    redirect = io.BytesIO()
    redirect.status = 302
    redirect.headers = {'Location': 'https://example.org/elsewhere'}
    connection.getresponse.return_value = redirect
    reject(base, 'HTTP 302')
    assert connection.request.call_count == 1
    assert redirect.closed
    connection.getresponse.side_effect = TimeoutError()
    reject(base, 'download')
`)
})
