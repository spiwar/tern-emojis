import { dlopen, FFIType, ptr } from 'bun:ffi'
import { parentPort, Worker, workerData } from 'node:worker_threads'

// Bun's uv_tty reads on Windows throttle large OSC pastes. Keep blocking
// ReadFile off the proxy thread, and transfer ownership of each chunk.
if (parentPort && workerData === 'tern-emojis-stdin') {
  const { symbols } = dlopen('kernel32.dll', {
    GetStdHandle: { args: [FFIType.i32], returns: FFIType.ptr },
    ReadFile: { args: [FFIType.ptr, FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr], returns: FFIType.bool },
  })
  const handle = symbols.GetStdHandle(-10)
  const buffer = new Uint8Array(65536)
  const count = new Uint32Array(1)
  while (symbols.ReadFile(handle, ptr(buffer), buffer.length, ptr(count), null) && count[0]) {
    const chunk = buffer.slice(0, count[0])
    parentPort.postMessage(chunk, [chunk.buffer])
  }
  parentPort.postMessage(null)
}

export function startWinStdin(data: (bytes: Uint8Array) => void, end: () => void) {
  const lib = dlopen('kernel32.dll', {
    GetStdHandle: { args: [FFIType.i32], returns: FFIType.ptr },
    GetConsoleMode: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.bool },
    SetConsoleMode: { args: [FFIType.ptr, FFIType.u32], returns: FFIType.bool },
    GetConsoleCP: { args: [], returns: FFIType.u32 },
    SetConsoleCP: { args: [FFIType.u32], returns: FFIType.bool },
    CancelIoEx: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.bool },
  })
  const k = lib.symbols
  const handle = k.GetStdHandle(-10)
  const mode = new Uint32Array(1)
  const cp = k.GetConsoleCP()
  if (!handle || !k.GetConsoleMode(handle, ptr(mode)) || !k.SetConsoleMode(handle, 0x0200)) {
    lib.close()
    return undefined
  }
  k.SetConsoleCP(65001)
  let worker: Worker | undefined
  const stop = () => {
    k.CancelIoEx(handle, null)
    worker?.terminate()
    k.SetConsoleMode(handle, mode[0]!)
    if (cp) k.SetConsoleCP(cp)
    lib.close()
  }
  try {
    worker = new Worker(new URL(import.meta.url), { workerData: 'tern-emojis-stdin' })
    worker.unref()
    worker.on('message', chunk => chunk ? data(chunk) : end())
    worker.on('error', error => {
      console.error('tern-emojis: console input failed:', error)
      end()
    })
    return stop
  } catch (error) {
    stop()
    throw error
  }
}
