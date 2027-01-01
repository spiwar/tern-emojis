import http.client
import io
import os
import re
import stat
import unicodedata
import zipfile
import zlib
from contextlib import closing, contextmanager
from pathlib import Path


MAX_BYTES = 32 * 1024 * 1024
MAX_IMAGE = 512 * 1024
MAX_MANIFEST = 1024 * 1024
MAX_IMAGES = 512
IMAGE = re.compile(r".+\.(?:jpe?g|webp|png|apng|gif|svg)", re.ASCII | re.IGNORECASE | re.DOTALL)
GITHUB = re.compile(
    r"https://github\.com/([a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?)/([a-z0-9_.-]{1,100})/?",
    re.ASCII | re.IGNORECASE,
)
DEVICE = re.compile(r"(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])", re.IGNORECASE)


def _check_name(name):
    if (not name or name.endswith((".", " ")) or len(name.encode("utf-8", "replace")) > 255
            or re.search(r'[<>:"/\\|?*\x00-\x1f\x7f-\x9f\ud800-\udfff]', name)
            or DEVICE.fullmatch(name.partition(".")[0].rstrip())):
        raise ValueError("The pack contains an unsafe file name.")


def _wanted(name):
    return name == "emojis.json" or IMAGE.fullmatch(name)


def _collect(entries):
    files = {}
    names = set()
    remaining = MAX_BYTES
    images = 0
    for name, size, stream in entries:
        key = unicodedata.normalize("NFC", name).casefold()
        if key in names:
            raise ValueError("The pack contains duplicate file names.")
        names.add(key)
        if name == "emojis.json":
            if size > MAX_MANIFEST:
                raise ValueError("emojis.json exceeds 1 MiB.")
        else:
            images += 1
            if images > MAX_IMAGES:
                raise ValueError("A pack can contain at most 512 images.")
            if not 0 < size <= MAX_IMAGE:
                raise ValueError("Images must be nonempty and at most 512 KiB each.")
        remaining -= size
        if remaining < 0:
            raise ValueError("The pack exceeds 32 MiB.")
        data = stream.read(size + 1)
        if len(data) != size:
            raise ValueError("A pack file changed or is incomplete.")
        files[name] = data
    if not images:
        raise ValueError("No images found at the pack root.")
    return files


def _local_stat(path):
    info = path.lstat()
    if (getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
            or not (stat.S_ISREG(info.st_mode) or stat.S_ISDIR(info.st_mode))):
        raise ValueError("Packs cannot contain links or special files.")
    return info


@contextmanager
def _regular(path, info):
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    with os.fdopen(os.open(path, flags), "rb") as stream:
        current = os.fstat(stream.fileno())
        if not stat.S_ISREG(current.st_mode) or not os.path.samestat(info, current):
            raise ValueError("A pack file changed while opening it.")
        yield stream


def _folder_entries(root):
    for path in root.iterdir():
        info = _local_stat(path)
        if stat.S_ISREG(info.st_mode) and _wanted(path.name):
            _check_name(path.name)
            with _regular(path, info) as stream:
                yield path.name, info.st_size, stream


def _zip_entries(archive):
    parent = None
    total = 0
    selected = []
    for entry in archive.infolist():
        path = entry.orig_filename.removesuffix("/")
        parts = path.split("/")
        for part in parts:
            _check_name(part)
        if entry.flag_bits & (1 | 64):
            raise ValueError("Encrypted ZIP files are not supported.")
        kind = stat.S_IFMT(entry.external_attr >> 16)
        expected = stat.S_IFDIR if entry.is_dir() else stat.S_IFREG
        if kind not in (0, expected) or entry.external_attr & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise ValueError("ZIP files cannot contain links or special files.")
        total += entry.file_size
        if total > MAX_BYTES:
            raise ValueError("The uncompressed ZIP exceeds 32 MiB.")
        if entry.is_dir() or not _wanted(parts[-1]):
            continue
        if len(parts) > 2 or (parent is not None and parent != parts[:-1]):
            raise ValueError("Keep all images and emojis.json together at the ZIP root or in one folder.")
        parent = parts[:-1]
        if entry.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
            raise ValueError("Use a stored or deflated ZIP file.")
        selected.append((parts[-1], entry))
    for name, entry in selected:
        with archive.open(entry) as stream:
            yield name, entry.file_size, stream


def _zip(stream):
    data = stream.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise ValueError("The ZIP exceeds 32 MiB.")
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive, closing(_zip_entries(archive)) as entries:
            return _collect(entries)
    except (zipfile.BadZipFile, NotImplementedError, EOFError, UnicodeError, zlib.error) as error:
        raise ValueError("Invalid or unsupported ZIP file.") from error


def _github(owner, repo):
    connection = http.client.HTTPSConnection("codeload.github.com", timeout=20)
    try:
        connection.request("GET", f"/{owner}/{repo}/zip/HEAD")
        with connection.getresponse() as response:
            if response.status != 200:
                raise ValueError(f"GitHub returned HTTP {response.status}. Check the public repository URL.")
            return _zip(response)
    except (OSError, http.client.HTTPException) as error:
        raise ValueError("Could not download the pack from GitHub.") from error
    finally:
        connection.close()


def open_pack(source: str):
    match = GITHUB.fullmatch(source)
    if match:
        owner, repo = match.groups()
        repo = repo.removesuffix(".git")
        if not repo.strip("."):
            raise ValueError("Invalid GitHub repository name.")
        return repo, _github(owner, repo)
    path = Path(source)
    if not path.is_absolute() or source.startswith(("//", "\\\\")) or "\x00" in source:
        raise ValueError("Choose an absolute folder or ZIP path, or https://github.com/owner/repo.")
    try:
        info = _local_stat(path)
        if stat.S_ISDIR(info.st_mode):
            with closing(_folder_entries(path)) as entries:
                return path.name, _collect(entries)
        if path.suffix.lower() != ".zip":
            raise ValueError("Choose a folder or a ZIP file.")
        with _regular(path, info) as stream:
            return path.stem, _zip(stream)
    except OSError as error:
        raise ValueError("Could not read the pack. Check the path and permissions.") from error
