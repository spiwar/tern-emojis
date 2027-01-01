local fs, ui = tern.fs, tern.ui
local windows = tern.runtime.os == "windows"
local separator = windows and ";" or ":"
local function absolute(path)
	if not path then return nil end
	if windows then
		if string.match(path, "^%a:[/\\]") or string.match(path, "^[/\\][/\\]") then return path end
	elseif string.sub(path, 1, 1) == "/" then
		return path
	end
end

local personal = absolute(tern.getenv("TERN_EMOJI_PACK")) or tern.plugin.data .. "/emojis"
local packs = tern.plugin.data .. "/packs"
if not fs.exists(personal) then
	local ok, err = pcall(fs.mkdir, personal)
	if not ok then tern.log.warn("emoji directory", tostring(err)) end
end

local function installed(name)
	return type(name) == "string" and #name <= 64 and string.match(name, "^[a-zA-Z0-9_-]+$")
		and fs.exists(packs .. "/" .. name .. "/.tern-emojis-pack")
end

local active = tern.kv.get("activePack")
if not installed(active) then active = nil end
local function packPath()
	return active and packs .. "/" .. active or personal
end

local emojiMode = tern.kv.get("emojiMode") == "expressive" and "expressive" or "default"

local root = windows and string.gsub(tern.plugin.dir, "/", "\\") or tern.plugin.dir
local launcher = root .. (windows and "\\src\\launch.ts" or "/src/launch.ts")
local shims = root .. (windows and "\\shims" or "/shims")
local ternShim = shims .. (windows and "\\tern.cmd" or "/tern")
local function findBun()
	local configured = tern.getenv("TERN_EMOJI_BUN") or tern.getenv("TERN_ORCH_BUN")
	if absolute(configured) then return fs.exists(configured) and configured or nil end
	local name = windows and "bun.exe" or "bun"
	for dir in string.gmatch(tern.getenv("PATH") or "", "[^" .. separator .. "]+") do
		dir = string.gsub(dir, '^"(.*)"$', "%1")
		if absolute(dir) then
			local candidate = dir .. (windows and "\\" or "/") .. name
			if fs.exists(candidate) then return candidate end
		end
	end
	local home = tern.getenv(windows and "USERPROFILE" or "HOME")
	if home and fs.exists(home .. "/.bun/bin/" .. name) then return home .. "/.bun/bin/" .. name end
	if windows then
		local appdata = tern.getenv("APPDATA")
		local bundled = appdata and appdata .. "/npm/node_modules/bun/bin/bun.exe"
		if bundled and fs.exists(bundled) then return bundled end
	end
end

local bun = findBun()
if not bun then
	tern.log.warn("Chat emojis disabled: install Bun or set TERN_EMOJI_BUN to its absolute path.")
elseif not windows then
	tern.process.run({ "/bin/sh", "-c", 'for f do [ -x "$f" ] || chmod +x "$f"; done', "sh", ternShim, shims .. "/omp" }, function(result)
		if result.status ~= 0 then tern.log.warn("emoji shims", result.stderr) end
	end)
end

local cache = tern.plugin.data .. "/cache"
local shadow, shadowPack, shadowFiles, generation = nil, nil, nil, 0

local function listFiles(pack)
	local ok, names = pcall(fs.list, pack)
	if not ok then return nil end
	table.sort(names)
	return table.concat(names, "\n")
end

local function warm(pack, done)
	shadow, shadowPack, shadowFiles = nil, nil, nil
	generation += 1
	local gen = generation
	if not bun then
		if done then done() end
		return
	end
	local ok = pcall(tern.process.run, { bun, "run", root .. "/dist/prepare.js", pack, cache }, { timeout_ms = 120000 }, function(result)
		if gen ~= generation or pack ~= packPath() then return end
		if not result.timed_out and result.status == 0 then
			local hex = string.match(result.stdout or "", "^%s*(.-)%s*$")
			if #hex == 64 and string.match(hex, "^[0-9a-f]+$") then
				local dir = cache .. "/" .. hex
				if fs.exists(dir) then
					shadow, shadowPack, shadowFiles = dir, pack, listFiles(pack)
				end
			end
		end
		if done then done() end
	end)
	if not ok and done then done() end
end

local function shared(pack)
	if not shadow or pack ~= shadowPack then return pack end
	if fs.exists(shadow) and listFiles(pack) == shadowFiles then return shadow end
	warm(pack)
	return pack
end

warm(packPath())

local function disabled(env)
	return not bun or (env.TERN_TSP or tern.getenv("TERN_TSP")) == "0"
		or (env.TERN_EMOJI_WRAPPED or tern.getenv("TERN_EMOJI_WRAPPED")) == "1"
		or (env.TERN_ORCH_TSP_WRAPPED or tern.getenv("TERN_ORCH_TSP_WRAPPED")) == "1"
end

local function prepend(path)
	local function key(dir)
		dir = string.gsub(dir, "[/\\]+$", "")
		return windows and string.lower(string.gsub(dir, "\\", "/")) or dir
	end
	local entries, first = { shims }, key(shims)
	for dir in string.gmatch(path or "", "[^" .. separator .. "]+") do
		if key(dir) ~= first then table.insert(entries, dir) end
	end
	return table.concat(entries, separator)
end

local function basename(program)
	return string.lower(string.match(program, "([^/\\]+)$") or program)
end

local function consoleTern(program)
	if windows and basename(program) == "tern.exe" then return string.sub(program, 1, -5) .. ".com" end
	return program
end

local function words(list)
	local set = {}
	for word in string.gmatch(list, "%S+") do set[word] = true end
	return set
end

local ompCommands = words("acp agents anonymize auth auth-broker auth-gateway bash bench browser-relay cleanse clip collab commit completions compress config debug dry-balance find gallery gc git grep grievances if-bench images install join login models mv play plugin predict ps read render render-system say search secrets session setup sh share shell size-bench skill spot ssh stats stream tiny-models token toks ttsr update usage wm-bench worktree zsh")
local ompValues = words("--model --smol --slow --plan --preset --goal --prewalk-into --plan-yolo-into --provider --api-key --system-prompt --system-prompt-template --append-system-prompt --agent-name --profile --cwd --config --add-dir --resume -r --restore --fork --session-dir --session-id --models --tools --thinking --service-tier --hook --extension -e --skills --skill --only-mcp --spinner-interval --max-fps --motion --prepaint --max-time --warn-cost --max-cost --approval-mode --plugin-dir --effort")
local ompBatch = words("-p --print -h --help -v -V --version --export --alias --mode --output-schema --output-schema-mode")
local typedBatch = words("-p --print -h --help -v -V --version --acp --output-format --input-format --sdk-url")
local typedCommands = words("exec e acp mcp auth login logout config doctor update upgrade install uninstall plugin plugins completion completions setup-token app-server apply review cloud sandbox debug features init help version")
local typedValues = words("--model -m --effort --mode --add-dir --cwd -C --resume -r --config -c --permission-mode --system-prompt --append-system-prompt")
local function interactive(args, typed)
	local commands = typed and typedCommands or ompCommands
	local values = typed and typedValues or ompValues
	local batch = typed and typedBatch or ompBatch
	local positional = false
	local i = typed and 3 or 1
	while i <= #args do
		local arg = args[i]
		if arg == "--" then break end
		if batch[string.match(arg, "^([^=]+)") or arg] then return false end
		if string.sub(arg, 1, 1) == "-" then
			if values[arg] and args[i + 1] and string.sub(args[i + 1], 1, 1) ~= "-" then i += 1 end
		elseif not positional then
			if commands[string.lower(arg)] then return false end
			positional = true
		end
		i += 1
	end
	return true
end

local acpValues = words("--model --mode --prompt --add-dir --handoff --effort --orch-effort")
local function interactiveAcp(args, session)
	if args[1] ~= "acp" then return false end
	if string.match(args[2] or "", "^%-%-typed=.+$") then return interactive(args, true) end
	local agent
	local i = 2
	while i <= #args do
		local arg = args[i]
		if arg == "--" then break end
		if string.sub(arg, 1, 1) ~= "-" then
			agent = agent or arg
			i += 1
			continue
		end
		local flag, value = string.match(arg, "^([^=]+)=(.*)$")
		flag = flag or arg
		local resume = flag == "--resume" or flag == "--restore" or flag == "--fork"
		if resume or acpValues[flag] then
			if not value then
				i += 1
				value = args[i]
			end
			if resume then session = value end
		elseif flag ~= "--continue" and flag ~= "--sessions" then
			return false
		end
		i += 1
	end
	return (agent and agent ~= "") or (session and string.match(session, "^[^:]+:.+") ~= nil)
end

local shells = words("sh bash zsh dash fish ksh nu xonsh")
local function shellKind(program)
	local name = string.gsub(basename(program), "%.exe$", "")
	if name == "powershell" or name == "pwsh" then return "powershell" end
	if name == "cmd" then return "cmd" end
	if shells[name] then return "sh" end
end

local function splitCommand(command, shell)
	if string.find(command, "[\r\n]") then return nil end
	if shell == "cmd" then
		if string.find(command, "[%%!]") then return nil end
		if string.sub(command, 1, 2) == '""' and string.sub(command, -1) == '"' then command = string.sub(command, 2, -2) end
	elseif shell == "powershell" then
		command = string.gsub(command, "^%s*&%s+", "")
	end
	local args, start = {}, 1
	while true do
		local pos = string.find(command, "%S", start)
		if not pos then break end
		local parts = {}
		while pos <= #command do
			local char = string.sub(command, pos, pos)
			if string.match(char, "%s") then break end
			if char == '"' or (char == "'" and shell ~= "cmd") then
				local last = string.find(command, char, pos + 1, true)
				if not last then return nil end
				local part = string.sub(command, pos + 1, last - 1)
				if char == '"' and shell ~= "cmd" and string.find(part, "[`$]") then return nil end
				if char == '"' and shell == "sh" and string.find(part, "\\", 1, true) then return nil end
				table.insert(parts, part)
				pos = last + 1
				if shell ~= "sh" and string.sub(command, pos, pos) == char then
					table.insert(parts, char)
				end
			elseif shell == "sh" and char == "\\" then
				if pos == #command then return nil end
				table.insert(parts, string.sub(command, pos + 1, pos + 1))
				pos += 2
			else
				if string.find(char, "[|;&<>`$()#*?%[%]{}~^]") then return nil end
				table.insert(parts, char)
				pos += 1
			end
		end
		table.insert(args, table.concat(parts))
		start = pos + 1
	end
	return table.remove(args, 1), args
end

local function route(program, args, env, session)
	local shell = shellKind(program)
	if shell then
		local opt = string.lower(args[#args - 1] or "")
		if opt ~= "-c" and opt ~= "-lc" and opt ~= "-cl" and opt ~= "-command" and opt ~= "/c" then return nil end
		program, args = splitCommand(args[#args], shell)
		if not program then return nil end
	end
	local name = basename(program)
	if name == "omp" or name == "omp.exe" or name == "omp.cmd" then
		if (env.PI_TUI_NATIVE or tern.getenv("PI_TUI_NATIVE")) == "0" or not interactive(args, false) then return nil end
		if not string.find(program, "[/\\]") then program = env.TERN_OMP_BIN or tern.getenv("TERN_OMP_BIN") or program end
	elseif name == "tern" or name == "tern.exe" or name == "tern.com" then
		if not interactiveAcp(args, session) then return nil end
		if not string.find(program, "[/\\]") then program = env.TERN_EXE or tern.getenv("TERN_EXE") or program end
		program = consoleTern(program)
	else
		return nil
	end
	local wrapped = { "run", launcher, "--", program }
	for _, arg in ipairs(args) do table.insert(wrapped, arg) end
	return wrapped
end

local formats = { webp = true, png = true, svg = true, jpg = true, jpeg = true, gif = true, apng = true }
local function valid(code)
	return type(code) == "string" and #code >= 2 and #code <= 32 and string.match(code, "^[a-z0-9_-]+$") ~= nil
end

local defaultGuidance = "Use custom emojis naturally in conversational prose when the vibe fits."
local expressiveGuidance = "The user enjoys expressive custom emojis. Use them regularly and naturally in conversational replies, including reactions, discoveries, successes, setbacks, jokes and acknowledgments. Vary your choices based on the emotion and conversational context. When several emojis fit naturally, favor one you haven't used recently. Avoid repeatedly relying on the same favorites or predictable combinations."
local guidanceGuard = "Never include custom emojis in code, files, commands, comments, commit messages or generated artifacts unless explicitly requested."
local maxGuidanceEntries = 64
local maxMeaningLength = 80

local function isWhitespace(cp)
	return cp == 0x20 or (cp >= 0x09 and cp <= 0x0D) or cp == 0xA0 or cp == 0x1680
		or (cp >= 0x2000 and cp <= 0x200A) or cp == 0x2028 or cp == 0x2029
		or cp == 0x202F or cp == 0x205F or cp == 0x3000 or cp == 0xFEFF
end

local function isControl(cp)
	return cp <= 0x1F or (cp >= 0x7F and cp <= 0x9F)
end

local function meaningHint(value)
	if type(value) ~= "string" or value == "" then return "" end
	local chars, count, space = {}, 0, false
	local ok = pcall(function()
		for _, cp in utf8.codes(value) do
			if isWhitespace(cp) then
				space = true
			elseif isControl(cp) then
				space = false
			else
				if space and count > 0 then
					count += 1
					if count > maxMeaningLength then break end
					chars[count] = " "
				end
				space = false
				count += 1
				chars[count] = utf8.char(cp)
				if count > maxMeaningLength then break end
			end
		end
	end)
	if not ok then return "" end
	if count > maxMeaningLength then
		count = maxMeaningLength
		chars[count] = "…"
	end
	return table.concat(chars, "", 1, count)
end

local function readPack(pack)
	local manifest = pack .. "/emojis.json"
	local entries, warning = {}, nil
	if fs.exists(manifest) then
		local ok, data = pcall(function() return tern.json.decode(fs.read(manifest, 1048576)) end)
		if ok and type(data) == "table" then
			entries = data
		else
			warning = "Cannot read emojis.json. Showing filenames instead."
		end
	end
	local files, claimed, rows, codes = {}, {}, {}, {}
	local listed, names = pcall(fs.list, pack)
	if not listed then
		names = {}
		warning = "Cannot read the emoji folder. Check its path and permissions."
	end
	for _, file in names do
		local stem, ext = string.match(file, "^(.+)%.([%a]+)$")
		if stem and formats[string.lower(ext)] and not string.find(file, "[/\\:%c]") and not string.find(file, "..", 1, true) then
			files[file] = string.lower(stem)
		end
	end
	local function add(code, file, meaning, aliases)
		codes[code] = true
		claimed[file] = true
		table.insert(rows, { code = code, file = file, meaning = meaning, aliases = aliases })
	end
	for code, entry in entries do
		if valid(code) and type(entry) == "table" and files[entry.file] then
			add(code, entry.file, type(entry.meaning) == "string" and entry.meaning or nil, entry.aliases)
		end
	end
	for _, file in names do
		local code = files[file]
		if not claimed[file] and valid(code) and not codes[code] then add(code, file) end
	end
	table.sort(rows, function(a, b) return a.code < b.code end)
	return rows, warning
end

local function emojiGuidance(pack, mode)
	local rows = readPack(pack)
	local entries, count = {}, 0
	for _, row in ipairs(rows) do
		local hint = meaningHint(row.meaning)
		count += 1
		entries[count] = ":" .. row.code .. ":" .. (hint ~= "" and " (" .. hint .. ")" or "")
		if count == maxGuidanceEntries then break end
	end
	if count == 0 then return "" end
	local intro = mode == "expressive" and expressiveGuidance or defaultGuidance
	return intro .. " " .. guidanceGuard .. " Custom chat emojis: " .. table.concat(entries, ", ")
end

tern.on("spawn", function(spec)
	local env = spec.env or {}
	spec.env = env
	local pack = absolute(env.TERN_EMOJI_PACK) or packPath()
	env.TERN_EMOJI_PACK = pack
	local off = disabled(env)
	local args = spec.args or {}
	local wrapped, shell
	if not off then
		wrapped = route(spec.program, args, env)
		shell = not wrapped and shellKind(spec.program)
	end
	if off or (not wrapped and not shell and args[2] ~= launcher) then
		if (env.TERN_ORCH_TSP_WRAPPED or tern.getenv("TERN_ORCH_TSP_WRAPPED")) == "1" then
			env.TERN_EMOJI_LAUNCHER = launcher
			env.TERN_EMOJI_PACK = shared(pack)
		else
			env.TERN_EMOJI_GUIDANCE = ""
		end
		return spec
	end
	env.TERN_EMOJI_PACK = shared(pack)
	env.TERN_EMOJI_GUIDANCE = emojiGuidance(pack, emojiMode)
	env.TERN_EMOJI_BUN = bun
	env.TERN_EMOJI_LAUNCHER = launcher
	env.TERN_EMOJI_REAL_TERN = consoleTern(env.TERN_EXE or tern.getenv("TERN_EXE") or env.TERN_ACP or "tern")
	if wrapped then
		spec.program, spec.args = bun, wrapped
	elseif shell then
		env.TERN_PATH_PREPEND = prepend(env.TERN_PATH_PREPEND or tern.getenv("TERN_PATH_PREPEND"))
		if env.TERN_ACP and env.TERN_ACP ~= "" then env.TERN_ACP = ternShim end
	end
	return spec
end)

tern.on("reopen", function(ev)
	local env = {}
	if disabled(env) then return nil end
	local shell = shellKind(ev.shell) or (windows and "powershell" or "sh")
	local program, args = splitCommand(ev.command, shell)
	if not program then return nil end
	local wrapped = route(program, args, env, ev.agent == "acp" and ev.session or nil)
	if not wrapped then return nil end
	table.insert(wrapped, 1, bun)
	for i, arg in ipairs(wrapped) do
		if shell == "cmd" then
			if string.find(arg, "[%%!]") then return nil end
			wrapped[i] = '"' .. string.gsub(arg, '"', '""') .. '"'
		else
			wrapped[i] = "'" .. string.gsub(arg, "'", shell == "powershell" and "''" or "'\\''") .. "'"
		end
	end
	return (shell == "powershell" and "& " or "") .. table.concat(wrapped, " ")
end)

local function catalog()
	if active and not installed(active) then active = nil end
	local pack = packPath()
	local managed = {}
	if fs.exists(packs) then
		local ok, names = pcall(fs.list, packs)
		if ok then
			for _, name in names do
				if installed(name) then table.insert(managed, name) end
			end
		end
	end
	local rows, warning = readPack(pack)
	local codes = {}
	for _, row in rows do codes[row.code] = true end
	for _, row in rows do
		row.labels = { row.code }
		if type(row.aliases) == "table" then
			for _, alias in ipairs(row.aliases) do
				if valid(alias) and not codes[alias] then
					codes[alias] = true
					table.insert(row.labels, alias)
				end
			end
		end
	end
	return { rows = rows, codes = codes, warning = warning, page = 1, path = pack, managed = managed, name = active }
end

local function button(label, action, variant)
	return ui.button(label, { size = "sm", variant = variant, actions = { click = action } })
end

local function modeButton(label, value, selected)
	return ui.button(label, {
		size = "sm",
		role = "emoji.mode." .. value,
		on = selected,
		actions = { click = "mode=" .. value },
	})
end

local function refresh(state, cx, notice)
	table.clear(state)
	for key, value in catalog() do state[key] = value end
	state.notice = notice
	cx:render()
end

local function selectPack(state, cx, name)
	local ok, err = pcall(tern.kv.set, "activePack", name)
	if not ok then
		cx:toast("error", "Cannot save pack selection", tostring(err))
		return
	end
	active = name
	refresh(state, cx)
	warm(packPath(), function()
		if state.name ~= active or state.busy or state.source or state.managing or state.remove then return end
		state.notice = "Open a new chat to use this selection."
		pcall(function() cx:render() end)
	end)
end

local modeDescriptions = {
	default = "Use emojis naturally when the tone fits.",
	expressive = "Encourage regular, varied reactions in conversation.",
}
local function selectMode(state, cx, value)
	if value ~= "default" and value ~= "expressive" then return end
	if value == emojiMode then return end
	local ok, err = pcall(tern.kv.set, "emojiMode", value)
	if not ok then
		cx:toast("error", "Cannot save emoji usage", tostring(err))
		return
	end
	emojiMode = value
	state.notice = nil
	cx:render()
end

local function openFolder(state, cx)
	local program = windows and "explorer.exe" or (tern.runtime.os == "macos" and "open" or "xdg-open")
	local path = windows and string.gsub(state.path, "/", "\\") or state.path
	local ok, err = pcall(tern.process.run, { program, path }, function(result)
		if result.status ~= 0 and not (windows and result.status == 1) then
			cx:toast("error", "Cannot open emoji folder", path)
		end
	end)
	if not ok then cx:toast("error", "Cannot open emoji folder", tostring(err)) end
end

local function installForm(state)
	local parts = {
		ui.text(ui.span("Install Emoji Pack", "strong")),
		ui.text("Choose a ZIP or folder, or paste an absolute path or public GitHub repository URL."),
		ui.el("input", { key = "source", class = "emoji-pack-source", value = state.initialSource or "", placeholder = "Path or https://github.com/owner/repo", aria = "Emoji pack source" }),
		ui.row({ button("Choose ZIP", "zip"), button("Choose Folder", "directory") }),
		ui.text(ui.span("Only install packs you trust. Emoji descriptions are shared with agents.", "muted")),
	}
	if state.error then table.insert(parts, ui.text(ui.span(state.error, "warning"))) end
	table.insert(parts, button("Install and Enable", "install", "primary"))
	return { main = ui.col(parts), dock = ui.col({ button("Back to Emoji", "back") }) }
end

local function packManager(state)
	local parts = {
		ui.text(ui.span("Installed packs", "strong")),
		ui.text("One pack is active at a time. Disable it to return to your personal folder."),
	}
	if state.error then table.insert(parts, ui.text(ui.span(state.error, "warning"))) end
	for _, name in state.managed do
		local enabled = name == state.name
		table.insert(parts, ui.row({
			ui.text(name), button(enabled and "Disable" or "Enable", (enabled and "disable=" or "enable=") .. name),
			button("Uninstall", "remove=" .. name, "quiet"),
		}))
	end
	return { main = ui.col(parts), dock = ui.col({ button("Back to Emoji", "back") }) }
end

local function runHelper(state, cx, operation, value)
	local python = tern.getenv("TERN_EMOJI_PYTHON") or (windows and "python" or "python3")
	local args = { python, "-I", "-B", "-X", "utf8" }
	if windows and (basename(python) == "py.exe" or basename(python) == "py") then table.insert(args, 2, "-3") end
	state.initialSource = state.source
	local browse = operation == "zip" or operation == "directory"
	if browse then
		table.insert(args, root .. "/src/choose-pack.py")
		table.insert(args, operation)
	else
		table.insert(args, root .. "/src/install-pack.py")
		table.insert(args, packs)
		if operation == "uninstall" then table.insert(args, "--uninstall") end
		table.insert(args, value)
	end
	state.busy = browse and "Choosing a pack…" or (operation == "install" and "Installing pack…" or "Uninstalling pack…")
	state.error = nil
	cx:render()
	local function fail(message)
		state.busy, state.error, state.remove = nil, message, nil
		cx:render()
	end
	local ok, err = pcall(tern.process.run, args, { timeout_ms = browse and 300000 or 60000 }, function(result)
		state.busy = nil
		if result.timed_out then return fail("Operation timed out. Try again.") end
		if result.status ~= 0 then
			local message = string.match(result.stderr or "", "^%s*(.-)%s*$")
			return fail(message ~= "" and message or "Could not run the installer. Check Python 3.")
		end
		local output = string.gsub(result.stdout, "[\r\n]+$", "")
		if browse then
			if output ~= "" then state.source, state.initialSource = output, output end
			cx:render()
		elseif operation == "uninstall" then
			if active == value then selectPack(state, cx, nil) else refresh(state, cx) end
		elseif installed(output) then
			selectPack(state, cx, output)
		else
			fail("Pack not found after installation. Refresh and try again.")
		end
	end)
	if not ok then fail("Python 3 is required. " .. tostring(err)) end
end

local blobFormats = { gif = true, webp = true, png = true, apng = true }
local function preview(cx, bytes, ext, code)
	local mime = if ext == "svg" then "svg+xml" elseif ext == "jpg" then "jpeg" elseif ext == "apng" then "png" else ext
	if blobFormats[ext] and cx and cx.blob and ui.node then
		local ok, node = pcall(function() return ui.node("image", { blob = cx:blob(bytes, "image/" .. mime), w = 48, h = 48 }) end)
		if ok and node then return node end
	end
	local src = "data:image/" .. mime .. ";base64," .. tern.base64.encode(bytes)
	return ui.md('<img src="' .. src .. '" width="48" height="48" alt=":' .. code .. ':">')
end

local pageSize = 12
tern.block.define("picker", {
	init = catalog,
	view = function(state, cx)
		if state.busy then return { main = ui.col({ ui.text(state.busy) }) } end
		if state.remove then
			return { main = ui.col({
				ui.text(ui.span("Uninstall " .. state.remove .. "?", "strong")),
				ui.text("The installed copy will move to packs/.removed. Your original files stay untouched."),
				ui.row({ button("Uninstall", "uninstall", "danger"), button("Cancel", "cancel") }),
			}) }
		end
		if state.source then return installForm(state) end
		if state.managing then return packManager(state) end
		local parts = {
			ui.text(ui.span("Emoji usage", "strong")),
			ui.row({
				modeButton("Default", "default", emojiMode == "default"),
				modeButton("Expressive", "expressive", emojiMode == "expressive"),
			}),
			ui.text(ui.span(modeDescriptions[emojiMode], "muted")),
			ui.text(ui.span("Applies to new chats.", "muted")),
			ui.text(ui.span((state.name or "Personal folder") .. " · " .. #state.rows .. " emoji", "strong")),
		}
		if state.notice then table.insert(parts, ui.text(ui.span(state.notice, "muted"))) end
		if #state.rows > 0 then table.insert(parts, ui.text("Click a shortcode to copy it.")) end
		if state.warning then table.insert(parts, ui.text(state.warning)) end
		if #state.rows == 0 then
			table.insert(parts, ui.text("No emoji found."))
			table.insert(parts, ui.text("Install a pack or add images and an optional emojis.json to your emoji folder, then refresh."))
		end
		for i = (state.page - 1) * pageSize + 1, math.min(state.page * pageSize, #state.rows) do
			local row = state.rows[i]
			local path = state.path .. "/" .. row.file
			local ok, bytes = pcall(fs.read, path, 524288)
			if ok then
				local ext = string.lower(string.match(row.file, "%.(%a+)$"))
				local buttons = {}
				for _, code in row.labels do
					table.insert(buttons, button(":" .. code .. ":", "copy=" .. code))
				end
				local details = { ui.row(buttons) }
				if row.meaning then table.insert(details, ui.text(row.meaning)) end
				table.insert(parts, ui.row({ preview(cx, bytes, ext, row.code), ui.col(details) }))
			else
				table.insert(parts, ui.text(row.file .. ": preview unavailable (regular files up to 512 KiB)"))
			end
		end
		local actions = { button("Open Emoji Folder", "folder"), button("Refresh", "refresh") }
		local install = button("Install Emoji Pack", "addpack", "primary")
		if #state.managed > 0 then
			install = ui.row({ install, button("Manage Packs", "manage") })
		end
		local dock = { install, ui.row(actions) }
		if state.page > 1 then table.insert(parts, button("Previous", "prev")) end
		if state.page * pageSize < #state.rows then table.insert(parts, button("Next", "next")) end
		return { main = ui.col(parts), dock = ui.col(dock) }
	end,
	event = function(state, ev, cx)
		if state.busy then return end
		if state.source and ev.ev == "change" and type(ev.value) == "string" then
			state.source = ev.value
			return
		end
		if ev.ev ~= "action" then return end
		if ev.act == "addpack" then
			state.source = ""
			cx:render()
		elseif ev.act == "manage" then
			state.managing = true
			cx:render()
		elseif ev.act == "refresh" then
			refresh(state, cx)
			warm(packPath())
		elseif ev.act == "back" or ev.act == "escape" then
			refresh(state, cx)
		elseif state.remove then
			if ev.act == "uninstall" then
				runHelper(state, cx, "uninstall", state.remove)
			elseif ev.act == "cancel" then
				state.remove = nil
				cx:render()
			end
		elseif state.source then
			if ev.act == "install" or ev.act == "submit" then
				if ev.act == "submit" then state.source = ev.value end
				local source = string.match(state.source, "^%s*(.-)%s*$")
				source = string.match(source, '^"(.*)"$') or source
				if not absolute(source) and not string.match(source, "^https://github%.com/") then
					state.error = "Enter a full folder or ZIP path, or a https://github.com/owner/repo URL."
					cx:render()
					return
				end
				runHelper(state, cx, "install", source)
			elseif ev.act == "zip" or ev.act == "directory" then
				runHelper(state, cx, ev.act)
			end
		elseif state.managing and installed(ev.value) then
			if ev.act == "enable" then
				selectPack(state, cx, ev.value)
			elseif ev.act == "disable" and active == ev.value then
				selectPack(state, cx, nil)
			elseif ev.act == "remove" then
				state.remove = ev.value
				cx:render()
			end
		elseif ev.act == "mode" then
			selectMode(state, cx, ev.value)
		elseif ev.act == "copy" and state.codes[ev.value] then
			local token = ":" .. ev.value .. ":"
			cx:copy(token)
			cx:toast("info", "Copied " .. token)
		elseif ev.act == "folder" then
			openFolder(state, cx)
		elseif ev.act == "next" and state.page * pageSize < #state.rows then
			state.page += 1
			cx:render()
		elseif ev.act == "prev" and state.page > 1 then
			state.page -= 1
			cx:render()
		end
	end,
})
