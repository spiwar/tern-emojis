tern.command({
	id = "open",
	title = "Open emoji picker",
	icon = "sparkle",
	run = function(cx)
		if not cx:new_block("tern-emojis.picker", nil, "beside") then
			cx:toast("error", "Install Tern Emojis on the pane host")
		end
	end,
})
