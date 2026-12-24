import errno
import os
import runpy
import signal
import struct
import sys
import threading


def write(fd, data):
    pending = memoryview(data)
    while pending:
        n = os.write(fd, pending)
        if not n:
            raise EOFError
        pending = pending[n:]


def read_exact(size):
    # Unbuffered reads let the relay exit while its input thread is blocked.
    data = os.read(0, size)
    if len(data) == size:
        return data
    parts = [data]
    size -= len(data)
    while size:
        part = os.read(0, size)
        if not part:
            raise EOFError
        parts.append(part)
        size -= len(part)
    return b''.join(parts)


def pump(send, resize, disconnect):
    # Only the private pipe is framed; terminal input itself is never escaped.
    try:
        while True:
            size, = struct.unpack('<I', read_exact(4))
            if size:
                send(read_exact(size))
            else:
                resize(*struct.unpack('<HH', read_exact(4)))
    except (EOFError, BrokenPipeError):
        pass
    except OSError as error:
        if error.errno != errno.EIO:
            raise
    finally:
        disconnect()


def posix(argv, cols, rows):
    import fcntl
    import pty
    import termios
    import tty

    def resize(fd, width, height):
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', height, width, 0, 0))

    pid, master = pty.fork()
    if pid == 0:
        tty.setraw(0)
        resize(0, cols, rows)
        os.execvp(argv[0], argv)

    exited = threading.Event()

    def disconnect():
        if exited.is_set():
            return
        try:
            os.killpg(pid, signal.SIGHUP)
            if not exited.wait(1):
                os.killpg(pid, signal.SIGKILL)
        except ProcessLookupError:
            pass

    def output():
        try:
            while data := os.read(master, 65536):
                write(1, data)
        except BrokenPipeError:
            disconnect()
        except OSError as error:
            if error.errno != errno.EIO:  # Linux reports slave closure as EIO.
                raise

    reader = threading.Thread(target=output, daemon=True)
    reader.start()
    threading.Thread(target=pump, args=(lambda data: write(master, data),
                                       lambda w, h: resize(master, w, h), disconnect), daemon=True).start()
    _, status = os.waitpid(pid, 0)
    exited.set()
    # A background descendant can still have the slave open.
    reader.join(timeout=1)
    os.close(master)
    return os.WEXITSTATUS(status) if os.WIFEXITED(status) else 128 + os.WTERMSIG(status)


if __name__ == '__main__':
    cols, rows = map(int, sys.argv[1:3])
    argv = sys.argv[3:]
    if os.name == 'nt':
        windows = runpy.run_path(os.path.join(os.path.dirname(__file__), 'conpty-helper.py'))
        sys.exit(windows['run'](argv, cols, rows, pump, write))
    sys.exit(posix(argv, cols, rows))
