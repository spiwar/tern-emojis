import json
import os
from pathlib import Path
import re
import stat
import sys
import tempfile
import unicodedata
from uuid import uuid4
import xml.etree.ElementTree as ET

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from pack_source import DEVICE, MAX_MANIFEST, open_pack


MARKER = '.tern-emojis-pack'
MANIFEST = 'emojis.json'


def check_name(name):
    if not re.fullmatch(r'[a-zA-Z0-9_-]{1,64}', name) or DEVICE.fullmatch(name):
        raise ValueError('Invalid pack name. Use 1-64 letters, digits, hyphens or underscores, not a device name.')
    return name


def check_code(code, codes):
    if not isinstance(code, str) or not re.fullmatch(r'[a-z0-9_-]{2,32}', code):
        raise ValueError('Shortcodes and aliases need 2-32 lowercase letters, digits, hyphens or underscores.')
    if code in codes:
        raise ValueError(f'Duplicate shortcode or alias: {code}.')
    codes.add(code)


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('Duplicate key in emojis.json.')
        result[key] = value
    return result


def normalize_manifest(data, images, codes):
    try:
        entries = json.loads(data.decode('utf-8-sig'), object_pairs_hook=unique_object)
    except (UnicodeError, json.JSONDecodeError, RecursionError):
        raise ValueError('emojis.json must contain valid UTF-8 JSON.') from None
    if not isinstance(entries, dict):
        raise ValueError('emojis.json must map shortcodes to entries.')
    claimed = set()
    for code, entry in entries.items():
        check_code(code, codes)
        if not isinstance(entry, dict) or entry.keys() - {'file', 'aliases', 'meaning'}:
            raise ValueError(f'Invalid entry for {code}. Use file, aliases and meaning only.')
        file = entry.get('file')
        if not isinstance(file, str) or file not in images:
            raise ValueError(f'{code} must reference an image at the pack root.')
        claimed.add(file)
        aliases = entry.get('aliases', [])
        if not isinstance(aliases, list):
            raise ValueError(f'Aliases for {code} must be an array.')
        for alias in aliases:
            check_code(alias, codes)
        if 'meaning' in entry:
            if not isinstance(entry['meaning'], str):
                raise ValueError(f'Meaning for {code} must be text.')
            text = ' '.join(entry['meaning'].split())
            text = ''.join(c for c in text if unicodedata.category(c) not in ('Cc', 'Cf', 'Cs')).strip()
            entry['meaning'] = text if len(text) <= 80 else text[:79] + '…'
    normalized = json.dumps(entries, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    if len(normalized) > MAX_MANIFEST:
        raise ValueError('Normalized emojis.json exceeds 1 MiB.')
    return claimed, normalized


def static_svg(data):
    try:
        text = data.decode('utf-8-sig')
        if '\x00' in text or '<!DOCTYPE' in text or '<?' in re.sub(r'^<\?xml\s+.*?\?>', '', text, count=1, flags=re.S):
            return False
        root = ET.fromstring(text)
    except (UnicodeError, ET.ParseError):
        return False
    if root.tag not in ('svg', '{http://www.w3.org/2000/svg}svg'):
        return False
    for element in root.iter():
        tag = element.tag.rsplit('}', 1)[-1].lower()
        if tag in ('script', 'foreignobject', 'iframe', 'object', 'embed', 'set') or tag.startswith('animate'):
            return False
        for attr, value in element.attrib.items():
            key = attr.rsplit('}', 1)[-1].lower()
            if key.startswith('on') or (key in ('href', 'src') and not value.startswith('#')):
                return False
    return True


def valid_image(ext, data):
    if ext in ('png', 'apng'):
        return len(data) >= 33 and data.startswith(b'\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR')
    if ext == 'gif':
        return len(data) >= 13 and data.startswith((b'GIF87a', b'GIF89a'))
    if ext in ('jpg', 'jpeg'):
        return len(data) >= 12 and data.startswith(b'\xff\xd8\xff') and b'\xff\xd9' in data
    if ext == 'webp':
        return (len(data) >= 20 and data.startswith(b'RIFF') and data[8:12] == b'WEBP'
                and data[12:16] in (b'VP8 ', b'VP8L', b'VP8X'))
    return ext == 'svg' and static_svg(data)


def validate(files):
    images = set(files) - {MANIFEST}
    codes, claimed = set(), set()
    if MANIFEST in files:
        claimed, files[MANIFEST] = normalize_manifest(files[MANIFEST], images, codes)
    for file in images:
        stem, _, ext = file.rpartition('.')
        if '..' in file:
            raise ValueError('Image filenames cannot contain consecutive dots.')
        if not valid_image(ext.lower(), files[file]):
            raise ValueError('Invalid image signature, unsupported image or unsafe SVG. Check file extensions.')
        if file not in claimed:
            check_code(stem.lower(), codes)


def unlinked(path):
    info = path.lstat()
    if stat.S_ISLNK(info.st_mode) or getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        raise ValueError('Pack folders and markers cannot be links.')
    return info


def directory(path, create=False):
    if create:
        try:
            path.mkdir()
        except FileExistsError:
            pass
    if not stat.S_ISDIR(unlinked(path).st_mode):
        raise ValueError('Expected a pack directory.')


def packs_directory(root, create=False):
    for parent in reversed(root.parents):
        directory(parent)
    directory(root, create=create)


def move_new(source, target):
    if sys.platform in ('linux', 'darwin'):
        import ctypes
        libc = ctypes.CDLL(None, use_errno=True)
        src, dst = os.fsencode(source), os.fsencode(target)
        if sys.platform == 'linux':
            AT_FDCWD, RENAME_NOREPLACE = -100, 1
            result = libc.renameat2(AT_FDCWD, src, AT_FDCWD, dst, RENAME_NOREPLACE)
        else:
            RENAME_EXCL = 4
            result = libc.renamex_np(src, dst, RENAME_EXCL)
        if result:
            error = ctypes.get_errno()
            raise OSError(error, os.strerror(error))
    else:
        if os.path.lexists(target):
            raise FileExistsError('Pack already exists.')
        source.rename(target)


def install(root, source):
    suggestion, files = open_pack(source)
    name = check_name(re.sub(r'[^a-zA-Z0-9_-]+', '-', suggestion).strip('-')[:64])
    validate(files)
    packs_directory(root, create=True)
    with tempfile.TemporaryDirectory(prefix='.install-', dir=root) as temp:
        stage = Path(temp) / name
        stage.mkdir()
        for file, data in files.items():
            with (stage / file).open('xb') as output:
                output.write(data)
        with (stage / MARKER).open('xb') as output:
            output.write(b'1')
        try:
            move_new(stage, root / name)
        except FileExistsError:
            raise ValueError(f'Pack {name} already exists. Choose another name.') from None
    return name


def uninstall(root, name):
    pack = root / check_name(name)
    packs_directory(root)
    directory(pack)
    marker = pack / MARKER
    try:
        info = unlinked(marker)
    except FileNotFoundError:
        raise ValueError('Cannot remove an unmanaged pack.') from None
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size != 1 or marker.read_bytes() != b'1':
        raise ValueError('Invalid pack marker. Nothing was removed.')
    archive = root / '.removed'
    directory(archive, create=True)
    move_new(pack, archive / f'{name}-{uuid4().hex}')
    return name


def main(args):
    removing = len(args) == 3 and args[1] == '--uninstall'
    if not removing and len(args) != 2:
        raise ValueError('Expected a packs root and a source or --uninstall NAME.')
    root = Path(args[0])
    if not root.is_absolute() or '..' in root.parts or not root.name:
        raise ValueError('Use an absolute packs directory.')
    return uninstall(root, args[2]) if removing else install(root, args[1])


if __name__ == '__main__':
    try:
        print(main(sys.argv[1:]))
    except (ValueError, OSError) as error:
        print(getattr(error, 'strerror', None) or str(error), file=sys.stderr)
        sys.exit(1)
