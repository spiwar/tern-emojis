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

local pack = absolute(tern.getenv("TERN_EMOJI_PACK")) or tern.plugin.data .. "/emojis"
if not fs.exists(pack) then
	local ok, err = pcall(fs.mkdir, pack)
	if not ok then tern.log.warn("emoji directory", tostring(err)) end
end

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

-- Resolve outside the synchronous spawn filter. The picker works without Bun.
local bun = findBun()
if not bun then
	tern.log.warn("Chat emojis disabled: install Bun or set TERN_EMOJI_BUN to its absolute path.")
elseif not windows then
	-- Plugin installation may not retain executable bits. Avoid triggering a reload on every load.
	tern.process.run({ "/bin/sh", "-c", 'for f do [ -x "$f" ] || chmod +x "$f"; done', "sh", ternShim, shims .. "/omp" }, function(result)
		if result.status ~= 0 then tern.log.warn("emoji shims", result.stderr) end
	end)
end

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

-- Only unwrap literal commands. Expansions, redirects and pipelines belong to the shell.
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

tern.on("spawn", function(spec)
	local env = spec.env or {}
	spec.env = env
	env.TERN_EMOJI_PACK = absolute(env.TERN_EMOJI_PACK) or pack
	if disabled(env) then return spec end
	local args = spec.args or {}
	local wrapped = route(spec.program, args, env)
	local shell = not wrapped and shellKind(spec.program)
	if not wrapped and not shell and args[2] ~= launcher then return spec end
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

local formats = { webp = true, png = true, svg = true, jpg = true, jpeg = true, gif = true }
local function valid(code)
	return type(code) == "string" and #code >= 2 and #code <= 32 and string.match(code, "^[a-z0-9_-]+$") ~= nil
end

local function catalog()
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

	-- Only direct directory entries can resolve, never paths supplied by JSON.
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
	return { rows = rows, codes = codes, warning = warning, page = 1 }
end

local function button(label, action)
	return ui.button(label, { size = "sm", actions = { click = action } })
end

local pageSize = 12
tern.block.define("picker", {
	init = catalog,
	view = function(state)
		local parts = { ui.text("Click a shortcode to copy it. Drop images in the pack folder, then refresh.") }
		if state.warning then table.insert(parts, ui.text(state.warning)) end
		if #state.rows == 0 then
			table.insert(parts, ui.text("No emoji found."))
			table.insert(parts, ui.text("Copy your images and optional emojis.json into the pack folder, then click Refresh."))
		end
		for i = (state.page - 1) * pageSize + 1, math.min(state.page * pageSize, #state.rows) do
			local row = state.rows[i]
			local path = pack .. "/" .. row.file
			-- Bounded reads reject symlinks and non-regular files. Embed those exact bytes.
			local ok, bytes = pcall(fs.read, path, 524288)
			if ok then
				local ext = string.lower(string.match(row.file, "%.(%a+)$"))
				local mime = if ext == "svg" then "svg+xml" elseif ext == "jpg" then "jpeg" else ext
				local src = "data:image/" .. mime .. ";base64," .. tern.base64.encode(bytes)
				local buttons = {}
				for _, code in row.labels do
					table.insert(buttons, button(":" .. code .. ":", "copy=" .. code))
				end
				local details = { ui.row(buttons) }
				if row.meaning then table.insert(details, ui.text(row.meaning)) end
				table.insert(parts, ui.row({ ui.md('<img src="' .. src .. '" width="48" height="48" alt=":' .. row.code .. ':">'), ui.col(details) }))
			else
				table.insert(parts, ui.text(row.file .. ": preview unavailable (regular files up to 512 KiB)"))
			end
		end
		local dock = { button("Copy folder path", "folder"), button("Refresh", "refresh") }
		if state.page > 1 then table.insert(dock, button("Previous", "prev")) end
		if state.page * pageSize < #state.rows then table.insert(dock, button("Next", "next")) end
		return { main = ui.col(parts), dock = ui.row(dock) }
	end,
	event = function(state, ev, cx)
		if ev.ev ~= "action" then return end
		if ev.act == "copy" and state.codes[ev.value] then
			local token = ":" .. ev.value .. ":"
			cx:copy(token)
			cx:toast("info", "Copied " .. token)
		elseif ev.act == "folder" then
			cx:copy(pack)
			cx:toast("info", "Copied folder path", pack)
		elseif ev.act == "refresh" then
			local fresh = catalog()
			state.rows, state.codes, state.warning, state.page = fresh.rows, fresh.codes, fresh.warning, 1
			cx:render()
		elseif ev.act == "next" and state.page * pageSize < #state.rows then
			state.page += 1
			cx:render()
		elseif ev.act == "prev" and state.page > 1 then
			state.page -= 1
			cx:render()
		end
	end,
})
