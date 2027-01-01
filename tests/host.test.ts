import { test } from "bun:test";
import { LuauState } from "luau-web";

const source = await Bun.file(new URL("../host.luau", import.meta.url)).text();

const harness = String.raw`
local events, picker, dirs, created, notices = {}, nil, {}, {}, {}
local files, manifests, reads = {}, {}, {}
local buttonProps = {}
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
    json = {
        decode = function(text)
            local value = manifests[text]
            if value == nil then error('invalid json') end
            return value
        end,
    },
    base64 = { encode = function(value) return value end },
    fs = {
        exists = function(path) return dirs[path] ~= nil or files[path] ~= nil or path == binary end,
        mkdir = function(path) table.insert(created, path); dirs[path] = {} end,
        list = function(path) return assert(dirs[path]) end,
        read = function(path, limit)
            table.insert(reads, path)
            local content = files[path]
            if content == nil then error('cannot read ' .. path) end
            if limit and #content > limit then error('file too large') end
            return content
        end,
    },
    process = { run = function(args, opts, cb) local callback = cb or opts; callback({status = 0, stdout = ''}) end },
    ui = {
        text = function(label) return label end,
        span = function(label) return label end,
        md = function(value) return value end,
        el = function(tag, props) return {tag=tag, props=props} end,
        node = function(kind, props, children) return {kind=kind, props=props or {}, children=children or {}} end,
        button = function(label, props) table.insert(buttonProps, {label=label, props=props or {}}); return label end,
        col = function(items) return items end,
        row = function(items) return items end,
    },
}
local function setManifest(pack, entries)
    local path = pack .. '/emojis.json'
    local text = 'json:' .. path
    files[path] = text
    manifests[text] = entries
end
local function contains(text, part)
    return string.find(text, part, 1, true) ~= nil
end
local function noGuidance(value)
    return value == nil or value == ''
end
local function spawn(program, args, env)
    return events.spawn({program = program, args = args, env = env})
end
local function same(args, expected)
    assert(#args == #expected, table.concat(args, ' | '))
    for i, arg in ipairs(expected) do assert(args[i] == arg, tostring(args[i]) .. ' ~= ' .. arg) end
end
local function flatten(items)
    local out = {}
    for _, item in ipairs(items) do
        if type(item) == 'table' then
            for _, part in ipairs(flatten(item)) do table.insert(out, part) end
        else
            table.insert(out, tostring(item))
        end
    end
    return out
end
local function findNodes(items, kind, out)
    out = out or {}
    for _, item in ipairs(items) do
        if type(item) == 'table' then
            if item.kind ~= nil then
                if item.kind == kind then table.insert(out, item) end
                findNodes(item.children or {}, kind, out)
            else
                findNodes(item, kind, out)
            end
        end
    end
    return out
end
local preps = {}
local function capturePreps()
    preps = {}
    tern.process.run = function(args, opts, cb)
        local callback = cb or opts
        if args[1] == binary and args[2] == 'run' then
            table.insert(preps, {args = args, opts = cb and opts or {}, cb = callback})
        else
            callback({status = 0, stdout = ''})
        end
    end
end
local function warmPrep(index, hex)
    dirs[data .. '/cache/' .. hex] = {}
    preps[index].cb({status = 0, stdout = hex .. '\n'})
end
local function buttonFor(role)
    for i = #buttonProps, 1, -1 do
        local item = buttonProps[i]
        if item.props.role == role then return item end
    end
end
local function addSmile()
    local personal = data .. '/emojis'
    dirs[personal] = {'smile.webp', 'emojis.json'}
    setManifest(personal, {smile = {file = 'smile.webp', meaning = 'looks good'}})
end
local function assertMode(state, expected)
    local view = picker.view(state)
    assert(buttonFor('emoji.mode.default').props.on == (expected == 'default'))
    assert(buttonFor('emoji.mode.expressive').props.on == (expected == 'expressive'))
    return view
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
    local text = table.concat(flatten(view.main), ' ')
    assert(string.find(text, 'No emoji found.', 1, true))
    assert(string.find(text, 'optional emojis.json', 1, true))
    assert(view.dock[1] == 'Install Emoji Pack')
    same(view.dock[2], {'Open Emoji Folder', 'Refresh'})
    assert(noGuidance(spawn('omp').env.TERN_EMOJI_GUIDANCE))
    local copied, rendered, opened
    local cx = {copy = function(_, value) copied = value end, toast = function() end, render = function() rendered = true end}
    tern.process.run = function(args, cb) opened = args; cb({status=0}) end
    picker.event(state, {ev = 'action', act = 'folder'}, cx)
    same(opened, {'xdg-open', data .. '/emojis'})
    assert(not copied)
    dirs[opened[2]] = {'wave.png', 'notes.txt'}
    picker.event(state, {ev = 'action', act = 'refresh'}, cx)
    assert(rendered and #state.rows == 1 and state.rows[1].code == 'wave')
    assert(contains(spawn('omp').env.TERN_EMOJI_GUIDANCE, ':wave:'))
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
    assert(contains(spawn('omp').env.TERN_EMOJI_GUIDANCE, ':smile:'))
    assert(state.rows[1].code=='smile' and not state.source)
    same(state.managed, {'Reactions'})
    action('manage')
    action('disable','Reactions')
    assert(not settings.activePack and spawn('omp').env.TERN_EMOJI_PACK==personal)
    assert(contains(spawn('omp').env.TERN_EMOJI_GUIDANCE, ':personal:'))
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
    local guidance = spawn('omp').env.TERN_EMOJI_GUIDANCE
    assert(contains(guidance, ':hello: (a friendly greeting)') and not contains(guidance, ':hi:'))
    assert(spawn('omp').env.TERN_EMOJI_PACK == '/My Pack')
    assert(spawn('omp', {}, {TERN_EMOJI_PACK = 'relative'}).env.TERN_EMOJI_PACK == '/My Pack')
    local overridden = spawn('omp', {}, {TERN_EMOJI_PACK = '/Other'})
    assert(overridden.env.TERN_EMOJI_PACK == '/Other')
    assert(contains(overridden.env.TERN_EMOJI_GUIDANCE, ':smile: (looks good)'))
`, String.raw`
    inherited.TERN_EMOJI_PACK = '/My Pack'
    dirs['/My Pack'] = {'hello.webp', 'emojis.json'}
    setManifest('/My Pack', {hello = {file = 'hello.webp', meaning = 'a friendly greeting', aliases = {'hi'}}})
    dirs['/Other'] = {'smile.webp', 'emojis.json'}
    setManifest('/Other', {smile = {file = 'smile.webp', meaning = 'looks good'}})
`));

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
    assert(noGuidance(s.env.TERN_EMOJI_GUIDANCE))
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
        assert(noGuidance(chat.env.TERN_EMOJI_GUIDANCE))
        same(chat.args, {'run', install .. '/src/launch.ts', '--', inherited.TERN_EXE, table.unpack(args)})
    end
`));

test("only literal shell commands unwrap; login shells retain earlier path entries once", () => run(String.raw`
    local s = spawn('/bin/bash', {'-lc', [['/my path/omp' --cwd '/tmp/a b' "hello world" '']]})
    assert(s.program == binary)
    assert(noGuidance(s.env.TERN_EMOJI_GUIDANCE))
    same(s.args, {'run', install .. '/src/launch.ts', '--', '/my path/omp', '--cwd', '/tmp/a b', 'hello world', ''})
    local shell = spawn('/bin/zsh', {'-l'}, {TERN_ACP = '/Tern App/tern', TERN_PATH_PREPEND = '/first:' .. install .. '/shims/:/second'})
    assert(shell.program == '/bin/zsh' and shell.env.TERN_ACP == install .. '/shims/tern')
    assert(shell.env.TERN_PATH_PREPEND == install .. '/shims:/first:/second')
    assert(shell.env.TERN_EMOJI_REAL_TERN == '/Tern App/tern')
    assert(noGuidance(shell.env.TERN_EMOJI_GUIDANCE))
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
        assert(s.program == row[1] and s.args == row[2] and not s.env.TERN_PATH_PREPEND and noGuidance(s.env.TERN_EMOJI_GUIDANCE))
        assert(s.env.TERN_EMOJI_PACK == data .. '/emojis')
    end
    inherited.TERN_TSP = '0'
    local disabled = spawn('omp')
    assert(disabled.program == 'omp' and not disabled.env.TERN_PATH_PREPEND and noGuidance(disabled.env.TERN_EMOJI_GUIDANCE))
    local s = spawn('bash', {}, {TERN_ACP = '/real/tern'})
    assert(s.env.TERN_ACP == '/real/tern' and not s.env.TERN_PATH_PREPEND and noGuidance(s.env.TERN_EMOJI_GUIDANCE))
    assert(not events.reopen({command = 'omp', shell = 'bash'}))
    assert(#reads == 0)
`, String.raw`
    addSmile()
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
    assert(noGuidance(shell.env.TERN_EMOJI_GUIDANCE))
    local s = spawn('pwsh.exe', {'-NoProfile', '-Command', [[& 'C:\Program Files\Tern\tern.exe' acp --typed=claude 'let''s go']]})
    assert(s.program == binary)
    assert(noGuidance(s.env.TERN_EMOJI_GUIDANCE))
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

test("missing Bun leaves chat, shell and reopen commands alone but keeps the picker available", () => run(String.raw`
    local chat = spawn('omp')
    assert(chat.program == 'omp' and noGuidance(chat.env.TERN_EMOJI_GUIDANCE) and chat.env.TERN_EMOJI_PACK == data .. '/emojis')
    local shell = spawn('bash')
    assert(not shell.env.TERN_PATH_PREPEND and noGuidance(shell.env.TERN_EMOJI_GUIDANCE) and shell.env.TERN_EMOJI_PACK == data .. '/emojis')
    assert(not events.reopen({shell = 'bash', command = 'omp'}))
    assert(#reads == 0)
    local state = picker.init()
    assert(#notices == 1 and #state.rows == 1 and state.rows[1].code == 'smile')
    local view = picker.view(state)
    assert(contains(table.concat(flatten(view.main), ' '), ':smile:'))
    local copyButton
    for i = #buttonProps, 1, -1 do
        local item = buttonProps[i]
        if item.props.actions and item.props.actions.click == 'copy=smile' then
            copyButton = item
            break
        end
    end
    assert(copyButton and copyButton.label == ':smile:')
    local copied, toastMessage
    local cx = {
        copy = function(_, value) copied = value end,
        toast = function(_, _, message) toastMessage = message end,
    }
    picker.event(state, {ev = 'action', act = 'copy', value = 'smile'}, cx)
    assert(copied == copyButton.label and toastMessage == 'Copied :smile:')
`, String.raw`
    binary = nil
    addSmile()
    files[data .. '/emojis/smile.webp'] = 'smile-bytes'
`));

test("Default mode shows native toggle roles and current copy", () => run(String.raw`
    local state = picker.init()
    local view = picker.view(state)
    local default = buttonFor('emoji.mode.default')
    local expressive = buttonFor('emoji.mode.expressive')
    assert(default and expressive)
    assert(default.label == 'Default' and expressive.label == 'Expressive')
    assert(default.props.role ~= expressive.props.role)
    assert(default.props.on == true and expressive.props.on == false)
    assert(default.props.actions.click == 'mode=default' and expressive.props.actions.click == 'mode=expressive')
    local text = table.concat(flatten(view.main), ' ')
    assert(contains(text, 'Emoji usage'))
    assert(contains(text, 'Use emojis naturally when the tone fits.'))
    assert(contains(text, 'Applies to new chats.'))
    assert(contains(text, 'Personal folder') and contains(text, '0 emoji'))
`));

test("saved exact expressive selects Expressive and exports its guidance to fresh launches", () => run(String.raw`
    local state = picker.init()
    local view = assertMode(state, 'expressive')
    local text = table.concat(flatten(view.main), ' ')
    assert(contains(text, 'Encourage regular, varied reactions in conversation.'))
    local guidance = spawn('omp').env.TERN_EMOJI_GUIDANCE
    assert(contains(guidance, 'expressive custom emojis') and contains(guidance, 'Vary your choices'))
    assert(contains(guidance, ':smile: (looks good)'))
    assert(spawn('/bin/bash', {'-l'}).env.TERN_EMOJI_GUIDANCE == guidance)
`, String.raw`
    addSmile()
    settings.emojiMode = 'expressive'
`));

test("re-rendering a picker shows the latest shared mode changed by another picker", () => run(String.raw`
    local first = picker.init()
    local second = picker.init()
    local cx = {render = function() end, toast = function() end}
    assertMode(first, 'default')
    assertMode(second, 'default')
    picker.event(first, {ev = 'action', act = 'mode', value = 'expressive'}, cx)
    assertMode(first, 'expressive')
    assertMode(second, 'expressive')
    assert(contains(spawn('omp').env.TERN_EMOJI_GUIDANCE, 'expressive custom emojis'))
    picker.event(second, {ev = 'action', act = 'mode', value = 'default'}, cx)
    assertMode(second, 'default')
    assertMode(first, 'default')
    assert(contains(spawn('omp').env.TERN_EMOJI_GUIDANCE, 'Use custom emojis naturally'))
`, String.raw`
    addSmile()
`));

test("invalid saved mode and invalid actions stay default without writing", () => run(String.raw`
    local state = picker.init()
    assertMode(state, 'default')
    local defaultGuidance = spawn('omp').env.TERN_EMOJI_GUIDANCE
    assert(contains(defaultGuidance, 'Use custom emojis naturally'))
    local writes, toasts, renders = 0, 0, 0
    tern.kv.set = function(key, value) writes += 1; settings[key] = value end
    local cx = {toast = function() toasts += 1 end, render = function() renders += 1 end}
    picker.event(state, {ev = 'action', act = 'mode', value = 'Expressive'}, cx)
    picker.event(state, {ev = 'action', act = 'mode', value = 'invalid'}, cx)
    picker.event(state, {ev = 'action', act = 'mode'}, cx)
    assert(writes == 0 and toasts == 0 and renders == 0)
    assert(settings.emojiMode == 'Expressive')
    assertMode(state, 'default')
    assert(spawn('omp').env.TERN_EMOJI_GUIDANCE == defaultGuidance)
`, String.raw`
    addSmile()
    settings.emojiMode = 'Expressive'
`));

test("a failed mode write shows an error toast and leaves the selection unchanged", () => run(String.raw`
    local state = picker.init()
    local defaultGuidance = spawn('omp').env.TERN_EMOJI_GUIDANCE
    local toasts, renders = {}, 0
    local cx = {
        toast = function(_, level, message) table.insert(toasts, {level = level, message = message}) end,
        render = function() renders += 1 end,
    }
    tern.kv.set = function() error('disk full') end
    picker.event(state, {ev = 'action', act = 'mode', value = 'expressive'}, cx)
    assert(not settings.emojiMode)
    assertMode(state, 'default')
    assert(spawn('omp').env.TERN_EMOJI_GUIDANCE == defaultGuidance)
    assert(renders == 0 and #toasts == 1)
    assert(toasts[1].level == 'error' and toasts[1].message == 'Cannot save emoji usage')
`, String.raw`
    addSmile()
`));

test("mode selection preserves page and survives refresh and pack switching", () => run(String.raw`
    local state = picker.init()
    assert(state.page == 1)
    local cx = {render = function() end, toast = function() end}
    picker.event(state, {ev = 'action', act = 'next'}, cx)
    assert(state.page == 2)
    local writes = {}
    tern.kv.set = function(key, value) table.insert(writes, {key, value}); settings[key] = value end
    picker.event(state, {ev = 'action', act = 'mode', value = 'expressive'}, cx)
    assert(#writes == 1 and writes[1][1] == 'emojiMode' and writes[1][2] == 'expressive')
    assert(state.page == 2 and not state.notice)
    local guidance = spawn('omp').env.TERN_EMOJI_GUIDANCE
    assert(contains(guidance, 'expressive custom emojis') and contains(guidance, ':a01:'))
    picker.event(state, {ev = 'action', act = 'refresh'}, cx)
    assert(state.page == 1)
    local view = assertMode(state, 'expressive')
    assert(contains(table.concat(flatten(view.main), ' '), 'Encourage regular, varied reactions in conversation.'))
    local dir = data .. '/packs/Reactions'
    dirs[data .. '/packs'] = {'Reactions'}
    dirs[dir] = {'smile.png', 'emojis.json'}
    setManifest(dir, {smile = {file = 'smile.png', meaning = 'grin'}})
    dirs[dir .. '/.tern-emojis-pack'] = {}
    picker.event(state, {ev = 'action', act = 'manage'}, cx)
    picker.event(state, {ev = 'action', act = 'enable', value = 'Reactions'}, cx)
    assert(settings.activePack == 'Reactions' and state.path == dir)
    local fresh = spawn('omp')
    assert(fresh.env.TERN_EMOJI_PACK == dir and contains(fresh.env.TERN_EMOJI_GUIDANCE, ':smile: (grin)'))
    assert(contains(fresh.env.TERN_EMOJI_GUIDANCE, 'expressive custom emojis') and not contains(fresh.env.TERN_EMOJI_GUIDANCE, ':a01:'))
    picker.event(state, {ev = 'action', act = 'mode', value = 'default'}, cx)
    assert(settings.emojiMode == 'default' and not state.notice)
    local back = spawn('omp').env.TERN_EMOJI_GUIDANCE
    assert(contains(back, 'Use custom emojis naturally') and contains(back, ':smile: (grin)'))
    view = assertMode(state, 'default')
    assert(contains(table.concat(flatten(view.main), ' '), 'Use emojis naturally when the tone fits.'))
`, String.raw`
    local personal = data .. '/emojis'
    dirs[personal] = {'a01.png', 'a02.png', 'a03.png', 'a04.png', 'a05.png', 'a06.png', 'a07.png', 'a08.png', 'a09.png', 'a10.png', 'a11.png', 'a12.png', 'a13.png'}
`));

test("fresh wrappers and shells receive current guidance while existing launches keep their environment", () => run(String.raw`
    local existing = spawn('omp')
    local existingShell = spawn('/bin/bash', {'-l'})
    local existingChat = spawn('tern', {'acp', '--typed=claude'})
    local defaultGuidance = existing.env.TERN_EMOJI_GUIDANCE
    assert(contains(defaultGuidance, 'Use custom emojis naturally') and contains(defaultGuidance, ':smile: (looks good)'))
    assert(existingShell.env.TERN_EMOJI_GUIDANCE == defaultGuidance)
    assert(existingChat.env.TERN_EMOJI_GUIDANCE == defaultGuidance)
    local stale = spawn('omp', {}, {TERN_EMOJI_GUIDANCE = 'stale'})
    assert(stale.env.TERN_EMOJI_GUIDANCE == defaultGuidance)
    local state = picker.init()
    local cx = {render = function() end, toast = function() end}
    picker.event(state, {ev = 'action', act = 'mode', value = 'expressive'}, cx)
    assert(existing.env.TERN_EMOJI_GUIDANCE == defaultGuidance)
    assert(existingShell.env.TERN_EMOJI_GUIDANCE == defaultGuidance)
    assert(existingChat.env.TERN_EMOJI_GUIDANCE == defaultGuidance)
    local fresh = spawn('omp')
    assert(fresh.program == binary)
    local expressiveGuidance = fresh.env.TERN_EMOJI_GUIDANCE
    assert(contains(expressiveGuidance, 'expressive custom emojis') and contains(expressiveGuidance, ':smile: (looks good)'))
    assert(expressiveGuidance ~= defaultGuidance)
    local shell = spawn('/bin/bash', {'-l'})
    assert(shell.program == '/bin/bash' and shell.env.TERN_EMOJI_GUIDANCE == expressiveGuidance)
    local chat = spawn('tern', {'acp', '--typed=claude'})
    assert(chat.program == binary and chat.env.TERN_EMOJI_GUIDANCE == expressiveGuidance)
    assert(spawn('omp', {}, {TERN_EMOJI_GUIDANCE = 'Default'}).env.TERN_EMOJI_GUIDANCE == expressiveGuidance)
    local readCount = #reads
    local passive = spawn('omp', {'--version'})
    assert(passive.program == 'omp' and noGuidance(passive.env.TERN_EMOJI_GUIDANCE) and passive.env.TERN_EMOJI_PACK == data .. '/emojis')
    assert(#reads == readCount)
`, String.raw`
    addSmile()
`));

test("an empty pack supplies empty guidance to fresh interactive launches only", () => run(String.raw`
    assert(noGuidance(spawn('omp').env.TERN_EMOJI_GUIDANCE))
    assert(noGuidance(spawn('/bin/bash', {'-l'}).env.TERN_EMOJI_GUIDANCE))
    assert(noGuidance(spawn('tern', {'acp', '--typed=claude'}).env.TERN_EMOJI_GUIDANCE))
    local readCount = #reads
    local passive = spawn('omp', {'--version'})
    local unrelated = spawn('other')
    assert(noGuidance(passive.env.TERN_EMOJI_GUIDANCE) and passive.env.TERN_EMOJI_PACK == data .. '/emojis')
    assert(noGuidance(unrelated.env.TERN_EMOJI_GUIDANCE) and unrelated.env.TERN_EMOJI_PACK == data .. '/emojis')
    assert(#reads == readCount)
`, String.raw`
    local personal = data .. '/emojis'
    dirs[personal] = {'emojis.json'}
    setManifest(personal, {ghost = {file = 'ghost.png', meaning = 'missing'}})
`));

test("guidance lists canonical manifest names and falls back to unclaimed files on one line", () => run(String.raw`
    local guidance = spawn('omp').env.TERN_EMOJI_GUIDANCE
    assert(contains(guidance, 'Never include custom emojis in code'))
    assert(contains(guidance, 'Custom chat emojis: :extra:, :wave: (yes please)'))
    assert(not contains(guidance, ':hello:') and not contains(guidance, ':hi:') and not contains(guidance, ':ghost:'))
    assert(not contains(guidance, string.char(10)) and not contains(guidance, string.char(13)))
    assert(not contains(guidance, 'hello.webp') and not contains(guidance, 'data:image'))
`, String.raw`
    local personal = data .. '/emojis'
    dirs[personal] = {'hello.webp', 'extra.png', 'emojis.json'}
    setManifest(personal, {
        wave = {file = 'hello.webp', meaning = '  yes' .. string.char(10) .. string.char(9) .. 'please' .. string.char(1) .. '  ', aliases = {'hello', 'hi'}},
        ghost = {file = 'ghost.webp', meaning = 'boo'},
    })
`));

test("a malformed manifest falls back to filenames for guidance", () => run(String.raw`
    local guidance = spawn('omp').env.TERN_EMOJI_GUIDANCE
    assert(contains(guidance, 'Custom chat emojis: :wave:'))
    assert(not contains(guidance, ':broken:'))
`, String.raw`
    local personal = data .. '/emojis'
    dirs[personal] = {'wave.png', 'emojis.json'}
    files[personal .. '/emojis.json'] = 'not json'
`));

test("guidance caps the list at 64 shortcodes and truncates Unicode meanings to 80 characters including ellipsis", () => run(String.raw`
    local guidance = spawn('omp').env.TERN_EMOJI_GUIDANCE
    local count = 0
    for _ in string.gmatch(guidance, ':[a-z0-9_]+:') do count += 1 end
    assert(count == 64)
    local eacute, emoji, ellipsis = utf8.char(0xE9), utf8.char(0x1F600), utf8.char(0x2026)
    assert(contains(guidance, ':b01:') and contains(guidance, ':b62:'))
    assert(contains(guidance, ':z01: (' .. string.rep(eacute, 80) .. ')'))
    assert(contains(guidance, ':z02: (' .. string.rep(emoji, 79) .. ellipsis .. ')'))
    assert(not contains(guidance, ':z03:'))
    assert(not contains(guidance, string.char(10)))
`, String.raw`
    local personal = data .. '/emojis'
    local names = {}
    for i = 1, 62 do
        table.insert(names, string.format('b%02d', i) .. '.png')
    end
    table.insert(names, 'z01.webp')
    table.insert(names, 'z02.webp')
    table.insert(names, 'z03.webp')
    table.insert(names, 'emojis.json')
    dirs[personal] = names
    setManifest(personal, {
        z01 = {file = 'z01.webp', meaning = string.rep(utf8.char(0xE9), 80)},
        z02 = {file = 'z02.webp', meaning = string.rep(utf8.char(0x1F600), 81)},
        z03 = {file = 'z03.webp', meaning = 'late'},
    })
`));

test("a per-spawn absolute pack override controls that launch's guidance", () => run(String.raw`
    local personal = data .. '/emojis'
    local other = '/Other Pack'
    local base = spawn('omp').env.TERN_EMOJI_GUIDANCE
    assert(contains(base, ':smile: (looks good)'))
    local override = spawn('omp', {}, {TERN_EMOJI_PACK = other})
    assert(override.env.TERN_EMOJI_PACK == other)
    assert(contains(override.env.TERN_EMOJI_GUIDANCE, ':wave: (hello there)'))
    assert(not contains(override.env.TERN_EMOJI_GUIDANCE, ':smile:'))
    local relative = spawn('omp', {}, {TERN_EMOJI_PACK = 'relative'})
    assert(relative.env.TERN_EMOJI_PACK == personal)
    assert(relative.env.TERN_EMOJI_GUIDANCE == base)
    local shell = spawn('/bin/bash', {'-l'}, {TERN_EMOJI_PACK = other})
    assert(shell.env.TERN_EMOJI_PACK == other)
    assert(shell.env.TERN_EMOJI_GUIDANCE == override.env.TERN_EMOJI_GUIDANCE)
    assert(spawn('omp').env.TERN_EMOJI_PACK == personal)
`, String.raw`
    addSmile()
    dirs['/Other Pack'] = {'wave.png', 'emojis.json'}
    setManifest('/Other Pack', {wave = {file = 'wave.png', meaning = 'hello there'}})
`));

test("an existing orchestration writer gets the template location without a second wrapper", () => run(String.raw`
    local args = {'run', '/orch/cli.ts', 'tsp-wrap', '--', 'omp'}
    local s = spawn(binary, args, {TERN_ORCH_TSP_WRAPPED = '1', TERN_EMOJI_GUIDANCE = 'existing'})
    assert(s.program == binary and s.args == args and not s.env.TERN_PATH_PREPEND)
    assert(s.env.TERN_EMOJI_LAUNCHER == install .. '/src/launch.ts')
    assert(s.env.TERN_EMOJI_PACK == data .. '/emojis' and s.env.TERN_EMOJI_GUIDANCE == 'existing')
    inherited.TERN_ORCH_TSP_WRAPPED = '1'
    assert(spawn('omp').env.TERN_EMOJI_LAUNCHER == s.env.TERN_EMOJI_LAUNCHER)
`));

test("disabled and unrelated programs receive no prompt text and do not read the pack", () => run(String.raw`
    local base = spawn('omp').env.TERN_EMOJI_GUIDANCE
    assert(contains(base, ':smile: (looks good)'))
    for _, path in ipairs(reads) do
        assert(string.match(path, '/emojis%.json$'), path)
    end
    local readCount = #reads
    for _, row in ipairs({
        {'omp', {'--version'}}, {'omp', {'-p', 'hello'}}, {'sandbox', {'-k', 'omp'}},
        {'other'}, {'bun', {'run', 'cli.ts', 'tsp-wrap', '--', 'omp'}},
        {'omp', {}, {TERN_EMOJI_WRAPPED = '1'}}, {'omp', {}, {TERN_TSP = '0'}},
    }) do
        local s = spawn(table.unpack(row))
        assert(s.program == row[1] and noGuidance(s.env.TERN_EMOJI_GUIDANCE))
        assert(s.env.TERN_EMOJI_PACK == data .. '/emojis')
        assert(not s.env.TERN_EMOJI_BUN and not s.env.TERN_PATH_PREPEND)
    end
    assert(#reads == readCount)
    inherited.TERN_TSP = '0'
    local omp = spawn('omp')
    assert(omp.program == 'omp' and noGuidance(omp.env.TERN_EMOJI_GUIDANCE) and not omp.env.TERN_EMOJI_BUN)
    local shell = spawn('/bin/bash', {'-l'})
    assert(shell.program == '/bin/bash' and noGuidance(shell.env.TERN_EMOJI_GUIDANCE) and not shell.env.TERN_PATH_PREPEND)
    assert(not events.reopen({shell = 'bash', command = 'omp'}))
    assert(#reads == readCount)
`, String.raw`
    addSmile()
`));

test("guidance keeps the shared prompt guard and excludes pack paths in both modes", () => run(String.raw`
    local state = picker.init()
    local cx = {render = function() end, toast = function() end}
    local guard = 'Never include custom emojis in code, files, commands, comments, commit messages or generated artifacts unless explicitly requested.'
    local function current()
        local guidance = spawn('omp').env.TERN_EMOJI_GUIDANCE
        assert(contains(guidance, guard))
        local _, guardCount = string.gsub(guidance, 'Never include custom emojis', '')
        local _, listCount = string.gsub(guidance, 'Custom chat emojis:', '')
        assert(guardCount == 1 and listCount == 1)
        assert(not contains(guidance, data))
        assert(not contains(guidance, 'data:image'))
        assert(not contains(guidance, 'smile.webp'))
        return guidance
    end
    local default = current()
    assert(contains(default, 'Use custom emojis naturally'))
    assert(not contains(default, 'used recently'))
    picker.event(state, {ev = 'action', act = 'mode', value = 'expressive'}, cx)
    local expressive = current()
    assert(contains(expressive, 'used recently') and contains(expressive, 'predictable combinations'))
    assert(contains(expressive, 'expressive custom emojis') and contains(expressive, 'Vary your choices'))
    assert(expressive ~= default)
`, String.raw`
    addSmile()
`));

test("startup preparation falls back to the original pack until a warm shadow serves eligible launches", () => run(String.raw`
    local personal = data .. '/emojis'
    local hex = string.rep('a', 64)
    local warm = data .. '/cache/' .. hex
    assert(#preps == 1)
    same(preps[1].args, {binary, 'run', install .. '/dist/prepare.js', personal, data .. '/cache'})
    assert(preps[1].opts.timeout_ms == 120000)
    assert(spawn('omp').env.TERN_EMOJI_PACK == personal)
    assert(#preps == 1)
    warmPrep(1, hex)
    local direct = spawn('omp')
    assert(direct.env.TERN_EMOJI_PACK == warm)
    assert(contains(direct.env.TERN_EMOJI_GUIDANCE, ':smile: (looks good)'))
    assert(not contains(direct.env.TERN_EMOJI_GUIDANCE, '/cache/'))
    local shell = spawn('/bin/bash', {'-l'})
    assert(shell.env.TERN_EMOJI_PACK == warm)
    assert(shell.env.TERN_EMOJI_GUIDANCE == direct.env.TERN_EMOJI_GUIDANCE)
    assert(spawn('tern', {'acp', '--typed=claude'}).env.TERN_EMOJI_PACK == warm)
    local delegated = spawn(binary, {'run', '/orch/cli.ts', 'tsp-wrap', '--', 'omp'}, {TERN_ORCH_TSP_WRAPPED = '1'})
    assert(delegated.env.TERN_EMOJI_PACK == warm)
    assert(delegated.env.TERN_EMOJI_LAUNCHER == install .. '/src/launch.ts')
    assert(spawn('other').env.TERN_EMOJI_PACK == personal)
    assert(spawn('omp', {'--version'}).env.TERN_EMOJI_PACK == personal)
    assert(#preps == 1)
    local state = picker.init()
    assert(state.path == personal)
    local opened
    tern.process.run = function(args, opts, cb) local callback = cb or opts; opened = args; callback({status = 0, stdout = ''}) end
    picker.event(state, {ev = 'action', act = 'folder'}, {toast = function() end})
    same(opened, {'xdg-open', personal})
`, String.raw`
    capturePreps()
    addSmile()
`));

test("explicit per-spawn pack overrides pass through unless they name the warmed pack", () => run(String.raw`
    local personal = data .. '/emojis'
    local hex = string.rep('a', 64)
    local warm = data .. '/cache/' .. hex
    warmPrep(1, hex)
    local other = spawn('omp', {}, {TERN_EMOJI_PACK = '/Other Pack'})
    assert(other.env.TERN_EMOJI_PACK == '/Other Pack')
    assert(contains(other.env.TERN_EMOJI_GUIDANCE, ':wave: (hello there)'))
    assert(spawn('omp', {}, {TERN_EMOJI_PACK = personal}).env.TERN_EMOJI_PACK == warm)
    assert(spawn('omp', {}, {TERN_EMOJI_PACK = 'relative'}).env.TERN_EMOJI_PACK == warm)
    local shell = spawn('/bin/bash', {'-l'}, {TERN_EMOJI_PACK = '/Other Pack'})
    assert(shell.env.TERN_EMOJI_PACK == '/Other Pack')
    assert(contains(shell.env.TERN_EMOJI_GUIDANCE, ':wave: (hello there)'))
    assert(spawn('omp').env.TERN_EMOJI_PACK == warm)
    assert(#preps == 1)
`, String.raw`
    capturePreps()
    addSmile()
    dirs['/Other Pack'] = {'wave.png', 'emojis.json'}
    setManifest('/Other Pack', {wave = {file = 'wave.png', meaning = 'hello there'}})
`));

test("failed, invalid or missing cache results keep the original pack until a valid shadow exists", () => run(String.raw`
    local personal = data .. '/emojis'
    local hex = string.rep('a', 64)
    local state = picker.init()
    local cx = {render = function() end, toast = function() end}
    local function refreshPrep()
        picker.event(state, {ev = 'action', act = 'refresh'}, cx)
        return preps[#preps]
    end
    local function original()
        assert(spawn('omp').env.TERN_EMOJI_PACK == personal)
    end
    assert(#preps == 1)
    original()
    preps[1].cb({status = 1, stdout = hex .. '\n'})
    original()
    refreshPrep().cb({status = 0, timed_out = true, stdout = hex .. '\n'})
    original()
    refreshPrep().cb({status = 0, stdout = ''})
    original()
    refreshPrep().cb({status = 0, stdout = string.rep('a', 63) .. '\n'})
    original()
    refreshPrep().cb({status = 0, stdout = string.rep('A', 64) .. '\n'})
    original()
    refreshPrep().cb({status = 0, stdout = string.rep('g', 64) .. '\n'})
    original()
    refreshPrep().cb({status = 0, stdout = hex .. '\n'})
    original()
    dirs[data .. '/cache/' .. hex] = {}
    refreshPrep().cb({status = 0, stdout = '  ' .. hex .. '\r\n'})
    assert(spawn('omp').env.TERN_EMOJI_PACK == data .. '/cache/' .. hex)
`, String.raw`
    capturePreps()
    addSmile()
`));

test("Refresh after edits clears the warm shadow and a stale result after switching packs is ignored", () => run(String.raw`
    local personal = data .. '/emojis'
    local packs = data .. '/packs'
    local dir = packs .. '/Reactions'
    local hex1 = string.rep('a', 64)
    local hex2 = string.rep('b', 64)
    warmPrep(1, hex1)
    assert(spawn('omp').env.TERN_EMOJI_PACK == data .. '/cache/' .. hex1)
    dirs[personal] = {'smile.webp', 'neo.png', 'emojis.json'}
    local state = picker.init()
    local cx = {render = function() end, toast = function() end}
    picker.event(state, {ev = 'action', act = 'refresh'}, cx)
    assert(spawn('omp').env.TERN_EMOJI_PACK == personal)
    assert(#preps == 2)
    same(preps[2].args, {binary, 'run', install .. '/dist/prepare.js', personal, data .. '/cache'})
    warmPrep(2, hex2)
    assert(spawn('omp').env.TERN_EMOJI_PACK == data .. '/cache/' .. hex2)
    assert(contains(spawn('omp').env.TERN_EMOJI_GUIDANCE, ':neo:'))
    picker.event(state, {ev = 'action', act = 'manage'}, cx)
    picker.event(state, {ev = 'action', act = 'enable', value = 'Reactions'}, cx)
    assert(settings.activePack == 'Reactions')
    assert(spawn('omp').env.TERN_EMOJI_PACK == dir)
    assert(#preps == 3)
    same(preps[3].args, {binary, 'run', install .. '/dist/prepare.js', dir, data .. '/cache'})
    picker.event(state, {ev = 'action', act = 'manage'}, cx)
    picker.event(state, {ev = 'action', act = 'disable', value = 'Reactions'}, cx)
    assert(not settings.activePack)
    assert(#preps == 4)
    local hexR = string.rep('c', 64)
    dirs[data .. '/cache/' .. hexR] = {}
    preps[3].cb({status = 0, stdout = hexR .. '\n'})
    assert(spawn('omp').env.TERN_EMOJI_PACK == personal)
    local hexP = string.rep('d', 64)
    warmPrep(4, hexP)
    assert(spawn('omp').env.TERN_EMOJI_PACK == data .. '/cache/' .. hexP)
`, String.raw`
    capturePreps()
    addSmile()
    local packs = data .. '/packs'
    local dir = packs .. '/Reactions'
    dirs[packs] = {'Reactions'}
    dirs[dir] = {'smile.png', 'emojis.json'}
    setManifest(dir, {smile = {file = 'smile.png', meaning = 'grin'}})
    dirs[dir .. '/.tern-emojis-pack'] = {}
`));

test("a spawn after pack edits falls back to the original and auto-warms once", () => run(String.raw`
    local personal = data .. '/emojis'
    local hex1 = string.rep('a', 64)
    local hex2 = string.rep('b', 64)
    warmPrep(1, hex1)
    assert(spawn('omp').env.TERN_EMOJI_PACK == data .. '/cache/' .. hex1)
    dirs[personal] = {'smile.webp', 'neo.png', 'emojis.json'}
    assert(spawn('omp').env.TERN_EMOJI_PACK == personal)
    assert(#preps == 2)
    same(preps[2].args, {binary, 'run', install .. '/dist/prepare.js', personal, data .. '/cache'})
    assert(spawn('omp').env.TERN_EMOJI_PACK == personal)
    assert(#preps == 2)
    assert(spawn('other').env.TERN_EMOJI_PACK == personal)
    assert(#preps == 2)
    preps[2].cb({status = 1, stderr = 'boom\n'})
    assert(spawn('omp').env.TERN_EMOJI_PACK == personal)
    assert(#preps == 2)
    local state = picker.init()
    local cx = {render = function() end, toast = function() end}
    picker.event(state, {ev = 'action', act = 'refresh'}, cx)
    assert(#preps == 3)
    warmPrep(3, hex2)
    assert(spawn('omp').env.TERN_EMOJI_PACK == data .. '/cache/' .. hex2)
`, String.raw`
    capturePreps()
    addSmile()
`));

test("animated formats preview natively from original bytes while svg and jpg keep data-URI markdown", () => run(String.raw`
    local personal = data .. '/emojis'
    local state = picker.init()
    local codes = {}
    for _, row in ipairs(state.rows) do table.insert(codes, row.code) end
    same(codes, {'dance', 'photo', 'pic', 'vector', 'wave'})
    assert(state.path == personal)
    local log = {}
    local cx = {
        blob = function(_, bytes, mime) table.insert(log, {bytes = bytes, mime = mime}); return 'blob' .. #log end,
        render = function() end,
        toast = function() end,
    }
    local view = picker.view(state, cx)
    local images = findNodes(view.main, 'image')
    assert(#images == 3)
    assert(images[1].props.w == 48 and images[1].props.h == 48 and images[1].props.blob == 'blob1')
    assert(images[2].props.blob == 'blob2' and images[3].props.blob == 'blob3')
    assert(#log == 3)
    assert(log[1].bytes == 'apng-bytes' and log[1].mime == 'image/png')
    assert(log[2].bytes == 'png-bytes' and log[2].mime == 'image/png')
    assert(log[3].bytes == 'gif-bytes' and log[3].mime == 'image/gif')
    local text = table.concat(flatten(view.main), ' ')
    assert(contains(text, 'data:image/svg+xml'))
    assert(contains(text, 'data:image/jpeg'))
    local plain = picker.view(state)
    assert(#findNodes(plain.main, 'image') == 0)
    assert(contains(table.concat(flatten(plain.main), ' '), 'data:image/png'))
`, String.raw`
    local personal = data .. '/emojis'
    dirs[personal] = {'dance.apng', 'wave.gif', 'pic.png', 'vector.svg', 'photo.jpg', 'emojis.json'}
    files[personal .. '/dance.apng'] = 'apng-bytes'
    files[personal .. '/wave.gif'] = 'gif-bytes'
    files[personal .. '/pic.png'] = 'png-bytes'
    files[personal .. '/vector.svg'] = 'svg-bytes'
    files[personal .. '/photo.jpg'] = 'jpg-bytes'
    setManifest(personal, {
        dance = {file = 'dance.apng', meaning = 'moves'},
        wave = {file = 'wave.gif'},
        pic = {file = 'pic.png'},
        vector = {file = 'vector.svg'},
        photo = {file = 'photo.jpg'},
    })
`));

test("a deleted warm shadow falls back to the original and unrelated invocations never see the cache", () => run(String.raw`
    local personal = data .. '/emojis'
    local hex1 = string.rep('a', 64)
    local hex2 = string.rep('b', 64)
    local warm = data .. '/cache/' .. hex1
    warmPrep(1, hex1)
    assert(spawn('omp').env.TERN_EMOJI_PACK == warm)
    assert(spawn('git', {'status'}).env.TERN_EMOJI_PACK == personal)
    assert(#preps == 1)
    dirs[warm] = nil
    assert(spawn('omp').env.TERN_EMOJI_PACK == personal)
    assert(#preps == 2)
    same(preps[2].args, {binary, 'run', install .. '/dist/prepare.js', personal, data .. '/cache'})
    assert(spawn('omp').env.TERN_EMOJI_PACK == personal)
    assert(#preps == 2)
    preps[2].cb({status = 1, stderr = 'boom\n'})
    assert(spawn('omp').env.TERN_EMOJI_PACK == personal)
    assert(#preps == 2)
    local state = picker.init()
    local cx = {render = function() end, toast = function() end}
    picker.event(state, {ev = 'action', act = 'refresh'}, cx)
    assert(#preps == 3)
    warmPrep(3, hex2)
    assert(spawn('omp').env.TERN_EMOJI_PACK == data .. '/cache/' .. hex2)
`, String.raw`
    capturePreps()
    addSmile()
`));

test("a removed source filename bypasses the stale shadow and triggers one warm", () => run(String.raw`
    local personal = data .. '/emojis'
    local hex1 = string.rep('a', 64)
    local hex2 = string.rep('b', 64)
    warmPrep(1, hex1)
    assert(spawn('omp').env.TERN_EMOJI_PACK == data .. '/cache/' .. hex1)
    dirs[personal] = {'smile.webp', 'emojis.json'}
    assert(spawn('omp').env.TERN_EMOJI_PACK == personal)
    assert(#preps == 2)
    assert(not contains(spawn('omp').env.TERN_EMOJI_GUIDANCE, ':neo:'))
    warmPrep(2, hex2)
    assert(spawn('omp').env.TERN_EMOJI_PACK == data .. '/cache/' .. hex2)
`, String.raw`
    capturePreps()
    local personal = data .. '/emojis'
    dirs[personal] = {'smile.webp', 'neo.png', 'emojis.json'}
    setManifest(personal, {
        smile = {file = 'smile.webp', meaning = 'looks good'},
        neo = {file = 'neo.png', meaning = 'new'},
    })
`));

test("the new-chat notice awaits the prepare callback and falls back on failure", () => run(String.raw`
    local dir = data .. '/packs/Reactions'
    local hex = string.rep('a', 64)
    local state = picker.init()
    local cx = {render = function() end, toast = function() end}
    picker.event(state, {ev = 'action', act = 'manage'}, cx)
    picker.event(state, {ev = 'action', act = 'enable', value = 'Reactions'}, cx)
    assert(settings.activePack == 'Reactions')
    assert(not state.notice)
    assert(#preps == 2)
    same(preps[2].args, {binary, 'run', install .. '/dist/prepare.js', dir, data .. '/cache'})
    assert(spawn('omp').env.TERN_EMOJI_PACK == dir)
    dirs[data .. '/cache/' .. hex] = {}
    preps[2].cb({status = 0, stdout = hex .. '\n'})
    assert(state.notice == 'Open a new chat to use this selection.')
    assert(spawn('omp').env.TERN_EMOJI_PACK == data .. '/cache/' .. hex)
    state.notice = nil
    picker.event(state, {ev = 'action', act = 'manage'}, cx)
    picker.event(state, {ev = 'action', act = 'disable', value = 'Reactions'}, cx)
    assert(#preps == 3)
    preps[3].cb({status = 1, stderr = 'boom\n'})
    assert(state.notice == 'Open a new chat to use this selection.')
    assert(spawn('omp').env.TERN_EMOJI_PACK == data .. '/emojis')
    state.notice = nil
    picker.event(state, {ev = 'action', act = 'manage'}, cx)
    picker.event(state, {ev = 'action', act = 'enable', value = 'Reactions'}, cx)
    assert(#preps == 4)
    picker.event(state, {ev = 'action', act = 'manage'}, cx)
    picker.event(state, {ev = 'action', act = 'disable', value = 'Reactions'}, cx)
    assert(#preps == 5)
    preps[4].cb({status = 0, stdout = string.rep('b', 64) .. '\n'})
    assert(not state.notice)
    state.busy = 'busy'
    preps[5].cb({status = 1, stderr = 'boom\n'})
    assert(not state.notice)
    state.busy = nil
    tern.process.run = function() error('missing api') end
    picker.event(state, {ev = 'action', act = 'manage'}, cx)
    picker.event(state, {ev = 'action', act = 'enable', value = 'Reactions'}, cx)
    assert(state.notice == 'Open a new chat to use this selection.')
    assert(spawn('omp').env.TERN_EMOJI_PACK == dir)
`, String.raw`
    capturePreps()
    addSmile()
    local dir = data .. '/packs/Reactions'
    dirs[data .. '/packs'] = {'Reactions'}
    dirs[dir] = {'smile.png', 'emojis.json'}
    setManifest(dir, {smile = {file = 'smile.png', meaning = 'grin'}})
    dirs[dir .. '/.tern-emojis-pack'] = {}
`));
