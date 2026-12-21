-- The loot window raiders see for rolls, soft reserve and council, and the council's voting window
local ADDON, ns = ...
-- newer game clients moved these into C_Item
local GetItemInfo = GetItemInfo or (C_Item and C_Item.GetItemInfo)
local GetItemIcon = GetItemIcon or (C_Item and C_Item.GetItemIconByID)
local GetItemQualityColor = GetItemQualityColor or (C_Item and C_Item.GetItemQualityColor)
local GOLD = ns.GOLD
local function ui() return ns.ui end

local win
local function build()
	local U = ui()
	win = ns.uiPopup("NobodysBusinessLoot", "Loot", 320, 196)
	win:SetPoint("CENTER", 0, 200)
	win.icon = win:CreateTexture(nil, "ARTWORK"); win.icon:SetSize(36, 36); win.icon:SetPoint("TOPLEFT", 12, -34)
	win.name = U.text(win, "GameFontHighlight"); win.name:SetPoint("TOPLEFT", win.icon, "TOPRIGHT", 8, -2); win.name:SetPoint("RIGHT", -12, 0); win.name:SetWordWrap(false)
	win.info = U.text(win, "GameFontDisableSmall"); win.info:SetPoint("TOPLEFT", win.name, "BOTTOMLEFT", 0, -4); win.info:SetPoint("RIGHT", -12, 0); win.info:SetWordWrap(true)
	win.upgrade = U.text(win, "GameFontHighlightSmall"); win.upgrade:SetPoint("TOPLEFT", win.icon, "BOTTOMLEFT", 0, -10); win.upgrade:SetPoint("RIGHT", -12, 0)
	win.bar = CreateFrame("StatusBar", nil, win); win.bar:SetStatusBarTexture("Interface\\Buttons\\WHITE8x8"); win.bar:SetStatusBarColor(GOLD[1], GOLD[2], GOLD[3])
	win.bar:SetPoint("TOPLEFT", 12, -104); win.bar:SetPoint("RIGHT", -12, 0); win.bar:SetHeight(4)
	U.fill(win.bar, "BACKGROUND", 0.2, 0.2, 0.24, 1):SetAllPoints()
	win.ms = U.button(win, "Roll (main)", "primary", 96); win.ms:SetPoint("TOPLEFT", 12, -118)
	win.os = U.button(win, "Roll 99 (off)", "normal", 96); win.os:SetPoint("LEFT", win.ms, "RIGHT", 6, 0)
	win.pass = U.button(win, "Pass", "normal", 80); win.pass:SetPoint("LEFT", win.os, "RIGHT", 6, 0)
	win.msg = U.text(win, "GameFontHighlightSmall"); win.msg:SetPoint("BOTTOMLEFT", 12, 12); win.msg:SetPoint("RIGHT", -12, 0); win.msg:SetWordWrap(true)
	win.ms:SetScript("OnClick", function() ns.LootRespond("ms") end)
	win.os:SetScript("OnClick", function() ns.LootRespond("os") end)
	win.pass:SetScript("OnClick", function() ns.LootRespond("pass"); win:Hide() end)
	win:SetScript("OnUpdate", function()
		local c = ns.lootSession()
		if not c then return end
		local left = c.ends - GetTime()
		win.bar:SetMinMaxValues(0, math.max(c.total, 1)); win.bar:SetValue(math.max(0, left))
	end)
end

local function refresh()
	local c = ns.lootSession()
	if not win or not c then return end
	local name, _, quality, _, _, _, _, _, _, icon = GetItemInfo(c.item)
	win.icon:SetTexture(icon or (GetItemIcon and GetItemIcon(c.item)))
	local qr, qg, qb = 1, 1, 1
	if quality and GetItemQualityColor then qr, qg, qb = GetItemQualityColor(quality) end
	win.name:SetText(name or ("Item " .. c.item)); win.name:SetTextColor(qr, qg, qb)
	local council = c.mode == "council"
	win.ms.label:SetText(council and "Need" or "Roll (main)")
	win.os.label:SetText(council and "Greed" or "Roll 99 (off)")
	local me = (UnitName("player") or ""):lower():gsub("[%s%-]", "")
	local locked = c.restricted and not c.reserved[me]
	if c.restricted then
		win.info:SetText("Soft-reserved by " .. table.concat(c.reservedList, ", ") .. (locked and ": only they roll." or ": you reserved it, so roll."))
	else
		win.info:SetText(council and ("The loot council decides. From " .. c.from .. ".") or ("Main spec rolls beat off spec. From " .. c.from .. "."))
	end
	local up = ns.UpgradeText and ns.UpgradeText(c.item, UnitName("player"))
	win.upgrade:SetText(up and ("For you: " .. up) or "")
	local done = c.closed or c.mine ~= nil
	win.ms:SetEnabled(not done and not locked); win.os:SetEnabled(not done and not locked and not c.restricted)
	if c.closed then
		win.msg:SetText(c.winner and string.format("|cff4fd46b%s won it.|r", c.winner) or "Closed.")
	elseif c.mine then
		win.msg:SetText(council and ("You said " .. ({ ms = "need", os = "greed", pass = "pass" })[c.mine] .. ".") or (c.mine == "pass" and "You passed." or "Rolled."))
	else
		win.msg:SetText(council and "Or whisper " .. c.from .. " need, greed or pass." or "Or type /roll (main spec) or /roll 99 (off spec).")
	end
end

-- the council's window: who wants it, their upgrade, votes; click to vote
local cwin
local function buildCouncil()
	local U = ui()
	cwin = ns.uiPopup("NobodysBusinessCouncil", "Loot council", 380, 260)
	cwin:SetPoint("CENTER", 360, 120)
	cwin.item = U.text(cwin, "GameFontHighlight"); cwin.item:SetPoint("TOPLEFT", 12, -34); cwin.item:SetPoint("RIGHT", -12, 0)
	cwin.help = U.text(cwin, "GameFontDisableSmall"); cwin.help:SetPoint("TOPLEFT", cwin.item, "BOTTOMLEFT", 0, -4); cwin.help:SetText("Click a player to vote for them. Upgrades are from the site's sims.")
	cwin.rows = {}
end
local function refreshCouncil()
	local c = ns.lootSession()
	if not cwin or not c then return end
	local U = ui()
	local name = GetItemInfo(c.item)
	cwin.item:SetText((name or ("Item " .. c.item)) .. (c.closed and (c.winner and ("  |cff4fd46b→ " .. c.winner .. "|r") or "  (closed)") or ""))
	local list = c.master and ns.LootCandidates() or (c.council or {})
	for _, r in ipairs(cwin.rows) do r:Hide() end
	for i, cand in ipairs(list) do
		if i > 9 then break end
		local r = cwin.rows[i]
		if not r then
			r = CreateFrame("Button", nil, cwin); r:SetHeight(20)
			r.l = U.text(r, "GameFontHighlightSmall"); r.l:SetPoint("LEFT", 4, 0); r.l:SetPoint("RIGHT", -60, 0); r.l:SetWordWrap(false)
			r.v = U.text(r, "GameFontHighlightSmall", "RIGHT"); r.v:SetPoint("RIGHT", -4, 0)
			local hl = U.fill(r, "HIGHLIGHT", 1, 1, 1, 0.06); hl:SetAllPoints()
			r.sel = U.fill(r, "BACKGROUND", GOLD[1], GOLD[2], GOLD[3], 0.15); r.sel:SetAllPoints()
			cwin.rows[i] = r
		end
		r:ClearAllPoints(); r:SetPoint("TOPLEFT", 10, -72 - (i - 1) * 20); r:SetPoint("RIGHT", cwin, "RIGHT", -10, 0)
		local up = ns.UpgradeText and ns.UpgradeText(c.item, cand.name, true)
		r.l:SetText((ns.coloredName and ns.coloredName(cand.name) or cand.name) .. " |cff999999" .. (cand.choice == "ms" and "need" or "greed") .. "|r" .. (up and ("  " .. up) or ""))
		r.v:SetText(cand.votes .. (cand.votes == 1 and " vote" or " votes"))
		r.sel:SetShown(c.myVote == cand.name)
		r:SetScript("OnClick", function()
			if c.closed then return end
			if c.master and IsShiftKeyDown() then ns.LootAward(cand.name, "council"); return end
			ns.LootVote(cand.name)
		end)
		r:Show()
	end
end

function ns.OnLootMessage(cmd)
	local c = ns.lootSession()
	if not c then return end
	if cmd == "O" then
		if not win then build() end
		refresh(); win:Show()
		if c.mode == "council" and ns.IsCouncil() then if not cwin then buildCouncil() end refreshCouncil(); cwin:Show() end
		if PlaySound and SOUNDKIT then PlaySound(SOUNDKIT.RAID_WARNING or 8959) end
	elseif cmd == "U" then
		if ns.IsCouncil() then if not cwin then buildCouncil() end refreshCouncil(); cwin:Show() end
	elseif cmd == "C" then
		refresh(); refreshCouncil()
		if win and C_Timer then C_Timer.After(4, function() if win and ns.lootSession() == c then win:Hide() end end) end
	end
end
local prev = ns.OnLootChanged
function ns.OnLootChanged()
	if prev then prev() end
	refresh(); refreshCouncil()
	if ns.OnDkpChanged then ns.OnDkpChanged() end
end
