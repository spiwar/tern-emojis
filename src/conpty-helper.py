import ctypes as c
from ctypes import wintypes as wt
import os
import subprocess
import threading


kernel = c.WinDLL('kernel32', use_last_error=True)
# Prefer the same OpenConsole build as Tern for APC passthrough.
tern = os.environ.get('TERN_EXE') or os.environ.get('TERN_EMOJI_REAL_TERN')
tern_dir = os.path.dirname(tern) if tern else os.path.join(os.environ['LOCALAPPDATA'], 'Programs', 'Tern')
dll = os.path.join(tern_dir, 'conpty.dll')
console = c.WinDLL(dll) if os.path.isabs(dll) and os.path.isfile(dll) else kernel


class Coord(c.Structure):
    _fields_ = [('X', c.c_short), ('Y', c.c_short)]


class StartupInfoEx(c.Structure):
    _fields_ = [
        ('cb', wt.DWORD), ('lpReserved', wt.LPWSTR), ('lpDesktop', wt.LPWSTR), ('lpTitle', wt.LPWSTR),
        ('dwX', wt.DWORD), ('dwY', wt.DWORD), ('dwXSize', wt.DWORD), ('dwYSize', wt.DWORD),
        ('dwXCountChars', wt.DWORD), ('dwYCountChars', wt.DWORD), ('dwFillAttribute', wt.DWORD),
        ('dwFlags', wt.DWORD), ('wShowWindow', wt.WORD), ('cbReserved2', wt.WORD),
        ('lpReserved2', c.c_void_p), ('hStdInput', wt.HANDLE), ('hStdOutput', wt.HANDLE),
        ('hStdError', wt.HANDLE), ('lpAttributeList', c.c_void_p),
    ]


class ProcessInfo(c.Structure):
    _fields_ = [('process', wt.HANDLE), ('thread', wt.HANDLE), ('pid', wt.DWORD), ('tid', wt.DWORD)]


def check(result):
    if not result:
        raise c.WinError(c.get_last_error())


def pipe():
    r, w = wt.HANDLE(), wt.HANDLE()
    check(kernel.CreatePipe(c.byref(r), c.byref(w), None, 0))
    return r, w


def launch(argv, hpc):
    size = c.c_size_t()
    kernel.InitializeProcThreadAttributeList(None, 1, 0, c.byref(size))
    attrs = c.create_string_buffer(size.value)
    check(kernel.InitializeProcThreadAttributeList(attrs, 1, 0, c.byref(size)))
    check(kernel.UpdateProcThreadAttribute(attrs, 0, 0x20016, hpc, c.sizeof(hpc), None, None))
    startup = StartupInfoEx(cb=c.sizeof(StartupInfoEx), dwFlags=0x100, lpAttributeList=c.cast(attrs, c.c_void_p))
    cmd = subprocess.list2cmdline(argv)
    if os.path.basename(argv[0]).lower() == 'tern.com' or argv[0].lower().endswith(('.bat', '.cmd')):
        # tern.com needs a console parent. Expand only after cmd parses metacharacters.
        os.environ['TERN_EMOJI_CONPTY_PROGRAM'] = argv[0]
        os.environ['TERN_EMOJI_CONPTY_ARGS'] = subprocess.list2cmdline(argv[1:])
        cmd = 'cmd.exe /d /s /v:on /c ""!TERN_EMOJI_CONPTY_PROGRAM!" !TERN_EMOJI_CONPTY_ARGS!"'
    pi = ProcessInfo()
    check(kernel.CreateProcessW(None, c.create_unicode_buffer(cmd), None, None, False, 0x80000,
                                None, None, c.byref(startup), c.byref(pi)))
    kernel.DeleteProcThreadAttributeList(attrs)
    kernel.CloseHandle(wt.HANDLE(pi.thread))
    return wt.HANDLE(pi.process)


def run(argv, cols, rows, pump, write):
    in_r, in_w = pipe()
    out_r, out_w = pipe()
    hpc = wt.HANDLE()
    hr = console.CreatePseudoConsole(Coord(cols, rows), in_r, out_w, 0, c.byref(hpc))
    if hr:
        raise c.WinError(hr)
    process = launch(argv, hpc)
    kernel.CloseHandle(in_r)
    kernel.CloseHandle(out_w)
    shutdown = threading.Event()
    lock = threading.Lock()

    def send(data):
        with lock:
            while data:
                n = wt.DWORD()
                if not kernel.WriteFile(in_w, data, len(data), c.byref(n), None) or not n.value:
                    raise EOFError
                data = data[n.value:]

    def output():
        startup = True
        buf = c.create_string_buffer(65536)
        got = wt.DWORD()
        try:
            while kernel.ReadFile(out_r, buf, len(buf), c.byref(got), None) and got.value:
                data = buf[:got.value]
                if startup and b'_tsp;' in data:
                    startup = False
                # OpenConsole waits for DA1 before starting the child. Leave TSP probes alone.
                if startup and b'\x1b[c' in data:
                    startup = False
                    send(b'\x1b[?1;0c')
                    probe = b'\x1b[1t\x1b[c\x1b[?1004h\x1b[?9001h'
                    data = data.replace(probe if probe in data else b'\x1b[c', b'', 1)
                write(1, data)
        except (OSError, EOFError):
            pass
        finally:
            kernel.CloseHandle(out_r)
            shutdown.set()

    def resize(width, height):
        if not shutdown.is_set():
            hr = console.ResizePseudoConsole(hpc, Coord(width, height))
            if hr:
                raise c.WinError(hr)

    reader = threading.Thread(target=output, daemon=True)
    reader.start()
    threading.Thread(target=pump, args=(send, resize, shutdown.set), daemon=True).start()
    while not shutdown.is_set() and kernel.WaitForSingleObject(process, 50) == 258:
        pass
    shutdown.set()
    console.ClosePseudoConsole(hpc)
    reader.join(timeout=1)
    if kernel.WaitForSingleObject(process, 1000) == 258:
        check(kernel.TerminateProcess(process, 1))
        kernel.WaitForSingleObject(process, 1000)
    code = wt.DWORD()
    check(kernel.GetExitCodeProcess(process, c.byref(code)))
    kernel.CloseHandle(process)
    return c.c_int32(code.value).value
