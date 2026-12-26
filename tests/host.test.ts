import { test } from "bun:test";
import { LuauState } from "luau-web";

const source = await Bun.file(new URL("../host.luau", import.meta.url)).text();

const harness = String.raw`
local events, picker, dirs, created, notices = {}, nil, {}, {}, {}
local inherited = { PATH = '/missing:/Bun tools', TERN_EXE = '/Tern App/tern' }
local install = '/My Plugins/tern-emojis'
local data = '/Local Data/tern-emojis'
local binary = '/Bun tools/bun'
local platform = 'linux'
local settings = {}
local tern = {
    kv = {
        get = function(key) return settings[key] end,
        set = function(key, value) settings[key] = value end,
    },
    on = function(name, callback) events[name] = callback end,
    block = { define = function(_, def) picker = def end },
    getenv = function(name) return inherited[name] end,
    log = { warn = function(message) table.insert(notices, message) end },
    fs = {
        exists = function(path) return dirs[path] ~= nil or path == binary end,
        mkdir = function(path) table.insert(created, path); dirs[path] = {} end,
        list = function(path) return assert(dirs[path]) end,
    },
    process = { run = function(_, callback) callback({status = 0}) end },
    ui = {
        text = function(label) return label end,
        span = function(label) return label end,
        el = function(tag, props) return {tag=tag, props=props} end,
        button = function(label) return label end,
        col = function(items) return items end,
        row = function(items) return items end,
    },
}
local function spawn(program, args, env)
    return events.spawn({program = program, args = args, env = env})
end
local function same(args, expected)
    assert(#args == #expected, table.concat(args, ' | '))
    for i, arg in ipairs(expected) do assert(args[i] == arg, tostring(args[i]) .. ' ~= ' .. arg) end
end
`;

async function run(checks: string, setup = "") {
  const state = await LuauState.createAsync();
  try {
    const code = [harness, setup, `
      tern.runtime = { os = platform }
      tern.plugin = { dir = install, data = data }
      do`, source, "end", checks].join("\n");
    await state.loadstring(code, "host", true)();
  } finally {
    state.destroy();
  }
}

test("an empty pack explains installation and Refresh picks up new files", () => run(String.raw`
    same(created, {data .. '/emojis'})
    local state = picker.init()
    local view = picker.view(state)
    local text = table.concat(view.main, ' ')
    assert(string.find(text, 'No emoji found.', 1, true))
    assert(string.find(text, 'optional emojis.json', 1, true))
    assert(view.dock[1] == 'Install Emoji Pack')
    same(view.dock[2], {'Open Emoji Folder', 'Refresh'})
    local copied, rendered, opened
    local cx = {copy = function(_, value) copied = value end, toast = function() end, render = function() rendered = true end}
    tern.process.run = function(args, cb) opened = args; cb({status=0}) end
    picker.event(state, {ev = 'action', act = 'folder'}, cx)
    same(opened, {'xdg-open', data .. '/emojis'})
    assert(not copied)
    dirs[opened[2]] = {'wave.png', 'notes.txt'}
    picker.event(state, {ev = 'action', act = 'refresh'}, cx)
    assert(rendered and #state.rows == 1 and state.rows[1].code == 'wave')
    picker.event(state, {ev = 'action', act = 'copy', value = 'wave'}, cx)
    assert(copied == ':wave:')
`));

test("a pack is selected only after successful import; switching and removal preserve personal files", () => run(String.raw`
    local packs = data .. '/packs'
    local personal = data .. '/emojis'
    dirs[personal] = {'personal.png'}
    local state = picker.init()
    local cx = {render=function() end, toast=function() end}
    local function action(act, value) picker.event(state, {ev='action', act=act, value=value}, cx) end
    local pending, argv
    tern.process.run = function(args, opts, cb) argv, pending = args, cb end
    action('addpack')
    action('install')
    assert(state.error and not pending)
    action('directory')
    assert(argv[#argv]=='directory')
    pending({status=0, stdout='/My Downloads/Reactions\n'})
    assert(state.source=='/My Downloads/Reactions')
    action('install')
    assert(argv[#argv-1]==packs and argv[#argv]==state.source)
    assert(state.busy and spawn('omp').env.TERN_EMOJI_PACK==personal)
    pending({status=1, stderr='Invalid pack\n'})
    assert(not state.busy and state.error=='Invalid pack' and not settings.activePack)
    picker.event(state, {ev='change',value='"https://github.com/owner/Reactions"'}, cx)
    action('install')
    assert(argv[#argv]=='https://github.com/owner/Reactions')
    local dir = packs .. '/Reactions'
    dirs[packs] = {'Reactions','.removed','unmanaged'}
    dirs[dir] = {'smile.png'}
    dirs[dir .. '/.tern-emojis-pack'] = {}
    pending({status=0, stdout='Reactions\r\n'})
    assert(settings.activePack=='Reactions' and spawn('omp').env.TERN_EMOJI_PACK==dir)
    assert(state.rows[1].code=='smile' and not state.source)
    same(state.managed, {'Reactions'})
    action('manage')
    action('disable','Reactions')
    assert(not settings.activePack and spawn('omp').env.TERN_EMOJI_PACK==personal)
    action('manage')
    action('enable','../outside')
    assert(not settings.activePack)
    action('enable','Reactions')
    action('manage')
    action('remove','Reactions')
    action('cancel')
    assert(not state.remove and settings.activePack=='Reactions')
    action('remove','Reactions')
    action('uninstall')
    assert(argv[#argv-1]=='--uninstall' and argv[#argv]=='Reactions')
    dirs[dir .. '/.tern-emojis-pack'] = nil
    pending({status=0, stdout='Reactions\n'})
    assert(not settings.activePack and state.path==personal and state.rows[1].code=='personal')
`));

test("saved pack is active on restart and opens directly in Explorer", () => run(String.raw`
    local state = picker.init()
    assert(spawn('omp').env.TERN_EMOJI_PACK==data .. '/packs/Local')
    local opened
    tern.process.run = function(args, cb) opened = args; cb({status=1}) end
    picker.event(state, {ev='action',act='folder'}, {})
    same(opened, {'explorer.exe', [[C:\My Data\packs\Local]]})
`, String.raw`
    platform = 'windows'
    data = 'C:/My Data'
    settings.activePack = 'Local'
    dirs[data .. '/packs'] = {'Local'}
    dirs[data .. '/packs/Local/.tern-emojis-pack'] = {}
    dirs[data .. '/packs/Local'] = {'ok.webp'}
`));

test("a stale selection falls back to the personal folder and a failed dialog leaves paste available", () => run(String.raw`
    local state = picker.init()
    assert(state.path==data .. '/emojis')
    local cx = {render=function() end}
    tern.process.run = function() error('interpreter missing') end
    picker.event(state, {ev='action',act='addpack'}, cx)
    picker.event(state, {ev='action',act='zip'}, cx)
    assert(state.error and not state.busy and state.source=='')
    picker.event(state, {ev='action',act='escape'}, cx)
    assert(not state.source)
`, `settings.activePack = 'gone'`));

test("an existing external pack is shared with the picker; only absolute per-pane overrides win", () => run(String.raw`
    assert(#created == 0 and picker.init().rows[1].code == 'hello')
    assert(spawn('omp').env.TERN_EMOJI_PACK == '/My Pack')
    assert(spawn('omp', {}, {TERN_EMOJI_PACK = 'relative'}).env.TERN_EMOJI_PACK == '/My Pack')
    assert(spawn('omp', {}, {TERN_EMOJI_PACK = '/Other'}).env.TERN_EMOJI_PACK == '/Other')
`, `inherited.TERN_EMOJI_PACK = '/My Pack'; dirs['/My Pack'] = {'hello.webp'}`));

test("direct launches keep argv intact when orchestration decorates the resulting Bun spawn", () => run(String.raw`
    local function later(spec)
        local env = spec.env
        env.TERN_ORCH_BUN = '/Other Bun/bun'
        env.TERN_ORCH_CLI = '/Other Plugin/src/cli.ts'
        env.TERN_ORCH_BROKER = '/Other Data/broker.json'
        env.TERN_ORCH_REAL_TERN = env.TERN_EXE
        if spec.program == 'omp' or spec.program == 'tern' then env.TERN_ORCH_TSP_WRAPPED = '1' end
        return spec
    end
    local s = later(spawn('omp', {'--model', 'read', 'a prompt with spaces', ''}, {
        TERN_EXE = inherited.TERN_EXE, TERN_OMP_BIN = '/Agent tools/omp', KEEP = 'yes',
    }))
    assert(s.program == binary and s.env.TERN_EMOJI_BUN == binary and s.env.KEEP == 'yes')
    assert(s.env.TERN_EMOJI_PACK == data .. '/emojis' and s.env.TERN_ORCH_BROKER)
    assert(not s.env.TERN_ORCH_TSP_WRAPPED and not s.env.TERN_EMOJI_WRAPPED)
    same(s.args, {'run', install .. '/src/launch.ts', '--', '/Agent tools/omp', '--model', 'read', 'a prompt with spaces', ''})
    for _, args in ipairs({
        {'acp', '--typed=claude', '--resume', 'some name'}, {'acp', '--resume', 'codex:session id'},
        {'acp', '--typed=codex', '-m', 'review', 'hello world'},
        {'acp', '--fork=codex:id', '--handoff', 'token'}, {'acp', '--restore', 'agent:restored'},
        {'acp', '--model', 'some model', 'custom', '--effort', 'high', '--prompt', 'here we go'},
    }) do
        local chat = later(spawn('tern', args, {TERN_ORCH_NO_WRAP_AGENTS = 'codex'}))
        assert(chat.program == binary and not chat.env.TERN_ORCH_TSP_WRAPPED)
        same(chat.args, {'run', install .. '/src/launch.ts', '--', inherited.TERN_EXE, table.unpack(args)})
    end
`));

test("only literal shell commands unwrap; login shells retain earlier path entries once", () => run(String.raw`
    local s = spawn('/bin/bash', {'-lc', [['/my path/omp' --cwd '/tmp/a b' "hello world" '']]})
    assert(s.program == binary)
    same(s.args, {'run', install .. '/src/launch.ts', '--', '/my path/omp', '--cwd', '/tmp/a b', 'hello world', ''})
    local shell = spawn('/bin/zsh', {'-l'}, {TERN_ACP = '/Tern App/tern', TERN_PATH_PREPEND = '/first:' .. install .. '/shims/:/second'})
    assert(shell.program == '/bin/zsh' and shell.env.TERN_ACP == install .. '/shims/tern')
    assert(shell.env.TERN_PATH_PREPEND == install .. '/shims:/first:/second')
    assert(shell.env.TERN_EMOJI_REAL_TERN == '/Tern App/tern')
    assert(not spawn('/bin/bash', {}).env.TERN_ACP)
    for _, cmd in ipairs({'omp | cat', 'omp && echo next', 'omp "$HOME"', 'omp *.txt', 'omp > out', 'omp\nfalse', 'sandbox -k omp'}) do
        local child = spawn('bash', {'-c', cmd})
        assert(child.program == 'bash' and child.args[2] == cmd)
    end
`));

test("non-interactive commands, disabled TSP and previous wrappers are not relaunched", () => run(String.raw`
    for _, row in ipairs({
        {'omp', {'-p', 'hello'}}, {'omp', {'--mode=json'}}, {'omp', {'--model', 'model', 'config'}},
        {'omp', {'--version'}}, {'omp', {}, {PI_TUI_NATIVE = '0'}}, {'omp', {}, {TERN_EMOJI_WRAPPED = '1'}},
        {'tern', {'acp', 'custom'}, {TERN_ORCH_TSP_WRAPPED = '1'}}, {'tern', {'acp', '--typed=codex', 'exec'}},
        {'tern', {'acp', '--typed=claude', '--print', 'hi'}}, {'tern', {'acp', '--help'}}, {'tern', {'plugin', 'list'}},
        {'tern', {'acp', 'codex', '--help'}}, {'tern', {'acp', '--typed=codex', '-m', 'model', 'exec'}},
        {'bun', {'run', 'cli.ts', 'tsp-wrap', '--', 'omp'}}, {'sandbox', {'-k', 'omp'}}, {'other', {}},
    }) do
        local s = spawn(table.unpack(row))
        assert(s.program == row[1] and s.args == row[2] and not s.env.TERN_PATH_PREPEND)
    end
    inherited.TERN_TSP = '0'
    assert(spawn('omp').program == 'omp')
    local s = spawn('bash', {}, {TERN_ACP = '/real/tern'})
    assert(s.env.TERN_ACP == '/real/tern' and not s.env.TERN_PATH_PREPEND)
    assert(not events.reopen({command = 'omp', shell = 'bash'}))
`));

test("reopen quotes literals once and leaves the actual session suffix to Tern", () => run(String.raw`
    local ev = {agent = 'acp', command = 'tern acp', session = 'agent:session id', shell = '/bin/bash'}
    local line = events.reopen(ev)
    assert(line == [['/Bun tools/bun' 'run' '/My Plugins/tern-emojis/src/launch.ts' '--' '/Tern App/tern' 'acp']])
    ev.command = line
    assert(not events.reopen(ev))
    ev.command = [[omp --model 'some model' "what's next"]]
    ev.agent = 'omp'
    assert(events.reopen(ev) == [['/Bun tools/bun' 'run' '/My Plugins/tern-emojis/src/launch.ts' '--' 'omp' '--model' 'some model' 'what'\''s next']])
    ev.command = 'sandbox -k omp'
    assert(not events.reopen(ev))
`));

test("Windows uses the console executable and a .cmd shell shim, including paths with spaces", () => run(String.raw`
    local real = [[C:\Program Files\Tern\tern.com]]
    local shell = spawn('pwsh.exe', {}, {TERN_ACP = inherited.TERN_EXE, TERN_PATH_PREPEND = 'C:/plugins here/shims;C:/tools'})
    assert(shell.env.TERN_EMOJI_REAL_TERN == real)
    assert(shell.env.TERN_ACP == [[C:\Plugins Here\shims\tern.cmd]])
    assert(shell.env.TERN_PATH_PREPEND == [[C:\Plugins Here\shims;C:/tools]])
    local s = spawn('pwsh.exe', {'-NoProfile', '-Command', [[& 'C:\Program Files\Tern\tern.exe' acp --typed=claude 'let''s go']]})
    assert(s.program == binary)
    same(s.args, {'run', [[C:\Plugins Here\src\launch.ts]], '--', real, 'acp', '--typed=claude', "let's go"})
    local line = events.reopen({shell = 'pwsh.exe', command = 'tern acp', agent = 'acp', session = 'claude:s'})
    assert(line == [[& 'C:\Bun Tools\bun.exe' 'run' 'C:\Plugins Here\src\launch.ts' '--' 'C:\Program Files\Tern\tern.com' 'acp']])
`, String.raw`
    platform = 'windows'
    binary = [[C:\Bun Tools\bun.exe]]
    inherited.TERN_EMOJI_BUN = binary
    inherited.TERN_EXE = [[C:\Program Files\Tern\tern.exe]]
    install = 'C:/Plugins Here'
`));

test("missing Bun leaves chat, shell and reopen commands alone but keeps the picker available", () => run(`
    assert(spawn('omp').program == 'omp')
    assert(not spawn('bash').env.TERN_PATH_PREPEND)
    assert(not events.reopen({shell = 'bash', command = 'omp'}))
    assert(#notices == 1 and #picker.init().rows == 0)
`, 'binary = nil'));
