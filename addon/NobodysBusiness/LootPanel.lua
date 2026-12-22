-- The loot panel: when whoever hands out loot opens a boss (or any corpse) in a group, the items at or above the
-- chosen rarity are listed with a Hand out button each, so there's nothing to shift-click. It follows the raid's
-- rules (rolls, soft reserve, council, or a DKP auction) and marks each item with who got it.
-- Setting: ns.db.lootPanel = minimum quality (2 uncommon, 3 rare, 4 epic, 5 legendary), or 0 for off.
local ADDON, ns = ...
local GetItemInfo = GetItemInfo or (C_Item and C_Item.GetItemInfo)
local GOLD = ns.GOLD

local entries = {}  -- { key, id, link, name, quality, icon, state = nil | "running" | "done", winner, run }
local seen = {}     -- key -> entry, so reopening a corpse doesn't list its items twice
local panel

function ns.LootPanelThreshold() local q = ns.db and ns.db.lootPanel; if q == nil then return 4 end return q end
ns.QUALITY_NAMES = { [0] = "Off", [2] = "Uncommon", [3] = "Rare", [4] = "Epic", [5] = "Legendary" }

-- may I hand out loot here? (DKP raids: DKP managers; otherwise raid leaders, assists and the site's trusted names)
-- the panel pops up only for the raid leader, the master looter, or people the site trusts with raid data:
-- many raids give everyone assist, and they shouldn't all get it (assists can still hand out from the DKP tab)
local function isMasterLooter()
	if C_PartyInfo and C_PartyInfo.GetLootMethod then
		local method, partyID, raidID = C_PartyInfo.GetLootMethod()
		if method == (Enum and Enum.LootMethod and Enum.LootMethod.Masterlooter or 2) then
			return (raidID and UnitIsUnit("raid" .. raidID, "player")) or (partyID == 0) or false
		end
	elseif GetLootMethod then
		local method, partyID, raidID = GetLootMethod()
		if method == "master" then return (raidID and UnitIsUnit("raid" .. raidID, "player")) or (partyID == 0) or false end
	end
	return false
end
local function canHandOut()
	if not ns.data then return false end
	if ns.LootMode() == "dkp" then return ns.IsDkpManager and ns.IsDkpManager() or false end
	return (ns.CanShare and ns.CanShare()) or UnitIsGroupLeader("player") or isMasterLooter()
end
-- is an item being handed out right now (rolls, council or an auction)?
local function busy()
	local c = ns.lootSession and ns.lootSession()
	if c and c.master and not c.closed then return true end
	local a = ns.auction and ns.auction()
	return a and not a.closed or false
end

local function rowFor(i)
	local r = panel.rows[i]
	if r then return r end
	local U = ns.ui
	r = CreateFrame("Button", nil, panel.list); r:SetHeight(28)
	r.icon = r:CreateTexture(nil, "ARTWORK"); r.icon:SetSize(22, 22); r.icon:SetPoint("LEFT", 2, 0)
	r.name = U.text(r, "GameFontHighlightSmall"); r.name:SetPoint("LEFT", r.icon, "RIGHT", 6, 5); r.name:SetPoint("RIGHT", -96, 0); r.name:SetWordWrap(false)
	r.sub = U.text(r, "GameFontDisableSmall"); r.sub:SetPoint("TOPLEFT", r.name, "BOTTOMLEFT", 0, -1); r.sub:SetPoint("RIGHT", -96, 0); r.sub:SetWordWrap(false)
	r.go = U.button(r, "Hand out", "primary", 86); r.go:SetHeight(22); r.go:SetPoint("RIGHT", -2, 0)
	r:SetScript("OnEnter", function(self) if self.e then GameTooltip:SetOwner(self, "ANCHOR_LEFT"); GameTooltip:SetHyperlink(self.e.link); GameTooltip:Show() end end)
	r:SetScript("OnLeave", function() GameTooltip:Hide() end)
	panel.rows[i] = r
	return r
end

local function refresh()
	if not panel then return end
	-- an item finished: note who got it
	local c = ns.lootSession and ns.lootSession()
	local a = ns.auction and ns.auction()
	for _, e in ipairs(entries) do
		if e.state == "running" then
			if e.run == "loot" and c and c.item == e.id and c.closed then e.state, e.winner = "done", c.winner
			elseif e.run == "auction" and a and a.item == e.id and a.closed then e.state, e.winner = "done", a.winner end
		end
	end
	local isBusy = busy()
	for _, r in ipairs(panel.rows) do r:Hide() end
	local open = 0
	for i, e in ipairs(entries) do
		local r = rowFor(i)
		r.e = e
		r:ClearAllPoints(); r:SetPoint("TOPLEFT", 0, -(i - 1) * 30); r:SetPoint("RIGHT", panel.list, "RIGHT", 0, 0)
		r.icon:SetTexture(e.icon)
		local cr, cg, cb = 1, 1, 1
		if e.quality and (GetItemQualityColor or (C_Item and C_Item.GetItemQualityColor)) then cr, cg, cb = (GetItemQualityColor or C_Item.GetItemQualityColor)(e.quality) end
		r.name:SetText(e.name or e.link); r.name:SetTextColor(cr, cg, cb)
		local up = ns.data and ns.data.byItem[e.id] and #ns.data.byItem[e.id].results or 0
		local res = ns.data and ns.data.reserves and ns.data.reserves[e.id]
		if e.state == "done" then r.sub:SetText(e.winner and ("|cff4fd46bGiven to " .. e.winner .. "|r") or "Nobody took it")
		elseif e.state == "running" then r.sub:SetText("|cffe2b866Being handed out…|r")
		else
			open = open + 1
			r.sub:SetText(res and ("Reserved by " .. #res) or (up > 0 and (up .. " upgrade" .. (up == 1 and "" or "s")) or ""))
		end
		r.go.label:SetText(e.state == "done" and "Done" or ns.LootMode() == "dkp" and "Auction" or "Hand out")
		r.go:SetEnabled(e.state == nil and not isBusy)
		r.go:SetScript("OnClick", function()
			if busy() then return end
			e.run = ns.LootMode() == "dkp" and "auction" or "loot"
			ns.LootStart(e.link)
			local started = (e.run == "loot" and ns.lootSession() and ns.lootSession().item == e.id) or (e.run == "auction" and ns.auction() and ns.auction().item == e.id)
			if started then e.state = (e.run == "loot" and ns.lootSession().closed) and "done" or "running"; if e.state == "done" then e.winner = ns.lootSession().winner end end
			refresh()
		end)
		r:Show()
	end
	panel.list:SetHeight(math.max(1, #entries * 30))
	panel.title2:SetText(#entries == 0 and "" or open > 0 and (open .. " to hand out") or "All handed out")
end
ns.RefreshLootPanel = refresh

local function build()
	local U = ns.ui
	panel = ns.uiPopup("NobodysBusinessLootPanel", "Loot to hand out", 330, 260)
	panel:SetPoint("LEFT", 40, 60)
	panel.title2 = U.text(panel, "GameFontDisableSmall"); panel.title2:SetPoint("TOPRIGHT", -34, -12)
	local scroll = CreateFrame("ScrollFrame", nil, panel, "UIPanelScrollFrameTemplate")
	scroll:SetPoint("TOPLEFT", 10, -34); scroll:SetPoint("BOTTOMRIGHT", -30, 38)
	panel.list = CreateFrame("Frame", nil, scroll); panel.list:SetSize(290, 1); scroll:SetScrollChild(panel.list)
	scroll:SetScript("OnSizeChanged", function(self, w) panel.list:SetWidth(w) end)
	panel.rows = {}
	local clear = U.button(panel, "Clear handed out", "normal", 130); clear:SetHeight(22); clear:SetPoint("BOTTOMLEFT", 10, 10)
	clear:SetScript("OnClick", function()
		for i = #entries, 1, -1 do if entries[i].state == "done" then table.remove(entries, i) end end
		refresh(); if #entries == 0 then panel:Hide() end
	end)
	local t = 0
	panel:HookScript("OnUpdate", function(_, dt) t = t + dt; if t > 0.5 then t = 0; refresh() end end)
	local opt = U.text(panel, "GameFontDisableSmall"); opt:SetPoint("BOTTOMRIGHT", -12, 15)
	opt:SetText("Rarity: Import → Options")
end

-- reads the open loot window
local function scan()
	local min = ns.LootPanelThreshold()
	if min <= 0 or not IsInGroup() or not canHandOut() then return end
	local added = 0
	for slot = 1, (GetNumLootItems and GetNumLootItems() or 0) do
		local link = GetLootSlotLink and GetLootSlotLink(slot)
		local id = link and tonumber(link:match("item:(%d+)"))
		if id then
			local icon, name, _, _, quality = GetLootSlotInfo(slot)
			if quality == nil then quality = select(3, GetItemInfo(link)) end
			if quality and quality >= min then
				local source = GetLootSourceInfo and GetLootSourceInfo(slot) or "?"
				local key = tostring(source) .. ":" .. id .. ":" .. slot
				if not seen[key] then
					local e = { key = key, id = id, link = link, name = name, quality = quality, icon = icon }
					seen[key] = e; table.insert(entries, e); added = added + 1
				end
			end
		end
	end
	if added > 0 or (#entries > 0 and panel and not panel:IsShown()) then
		if not panel then build() end
		refresh(); panel:Show()
	end
end
ns.ScanLootForPanel = scan

local ev = CreateFrame("Frame")
ev:RegisterEvent("LOOT_OPENED")
ev:RegisterEvent("LOOT_READY")
ev:SetScript("OnEvent", function() if ns.db then scan() end end)

-- keep the panel in step with rolls, council and auctions
local prevLoot = ns.OnLootChanged
function ns.OnLootChanged(...) if prevLoot then prevLoot(...) end refresh() end
