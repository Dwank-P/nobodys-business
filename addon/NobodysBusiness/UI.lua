-- The window: Roster (invites and groups), Upgrades (prepared sims), Import (paste the site's string)
local ADDON, ns = ...
-- newer game clients moved these into C_Item
local GetItemInfo = GetItemInfo or (C_Item and C_Item.GetItemInfo)
local GetItemIcon = GetItemIcon or (C_Item and C_Item.GetItemIconByID)
local GetItemQualityColor = GetItemQualityColor or (C_Item and C_Item.GetItemQualityColor)
local GOLD = ns.GOLD
local MEDIA = "Interface\\AddOns\\" .. ADDON .. "\\Media\\"
local WHITE = "Interface\\Buttons\\WHITE8x8"

local frame, views, tabs = nil, {}, {}
local current = "roster"

-- ---------- building blocks ----------
local function fill(parent, layer, r, g, b, a)
	local t = parent:CreateTexture(nil, layer or "BACKGROUND")
	t:SetTexture(WHITE); t:SetVertexColor(r, g, b, a or 1)
	return t
end
local function border(f, r, g, b, a)
	local function edge(p1, p2, w, h)
		local t = fill(f, "BORDER", r, g, b, a)
		t:SetPoint(p1); t:SetPoint(p2)
		if w then t:SetWidth(w) else t:SetHeight(h) end
	end
	edge("TOPLEFT", "TOPRIGHT", nil, 1); edge("BOTTOMLEFT", "BOTTOMRIGHT", nil, 1)
	edge("TOPLEFT", "BOTTOMLEFT", 1); edge("TOPRIGHT", "BOTTOMRIGHT", 1)
end
local function card(parent)
	local c = CreateFrame("Frame", nil, parent)
	fill(c, "BACKGROUND", 0.11, 0.125, 0.16, 0.95):SetAllPoints()
	border(c, 0.21, 0.23, 0.29, 1)
	return c
end
local function text(parent, font, justify)
	local fs = parent:CreateFontString(nil, "OVERLAY", font or "GameFontHighlight")
	fs:SetJustifyH(justify or "LEFT")
	return fs
end

-- flat button: style "primary" (gold) or "normal"
local function button(parent, label, style, width)
	local b = CreateFrame("Button", nil, parent)
	b:SetSize(width or 120, 24)
	b.bg = fill(b, "BACKGROUND", 0.2, 0.22, 0.27, 1); b.bg:SetAllPoints()
	border(b, 0.3, 0.32, 0.38, 1)
	local hl = fill(b, "HIGHLIGHT", 1, 1, 1, 0.08); hl:SetAllPoints()
	b.label = text(b, "GameFontHighlight", "CENTER"); b.label:SetPoint("CENTER"); b.label:SetText(label)
	function b:SetStyle(s)
		self.style = s
		if s == "primary" then self.bg:SetVertexColor(GOLD[1] * 0.85, GOLD[2] * 0.85, GOLD[3] * 0.85, 1); self.label:SetTextColor(0.1, 0.08, 0.04)
		else self.bg:SetVertexColor(0.2, 0.22, 0.27, 1); self.label:SetTextColor(0.95, 0.95, 0.95) end
	end
	b:SetStyle(style)
	b:SetScript("OnEnable", function(self) self:SetAlpha(1) end)
	b:SetScript("OnDisable", function(self) self:SetAlpha(0.45) end)
	b:SetScript("OnMouseDown", function(self) if self:IsEnabled() then self.label:SetPoint("CENTER", 1, -1) end end)
	b:SetScript("OnMouseUp", function(self) self.label:SetPoint("CENTER") end)
	return b
end
local function tip(widget, title, body)
	widget:HookScript("OnEnter", function(self)
		GameTooltip:SetOwner(self, "ANCHOR_TOP")
		GameTooltip:AddLine(title, 1, 1, 1)
		if body then GameTooltip:AddLine(body, nil, nil, nil, true) end
		GameTooltip:Show()
	end)
	widget:HookScript("OnLeave", function() GameTooltip:Hide() end)
end

-- a scroll area whose child grows with its content
local function scrollArea(parent)
	local s = CreateFrame("ScrollFrame", nil, parent, "UIPanelScrollFrameTemplate")
	local child = CreateFrame("Frame", nil, s)
	child:SetSize(1, 1)
	s:SetScrollChild(child)
	s:SetScript("OnSizeChanged", function(self, w) child:SetWidth(math.max(w, 1)) end)
	s.child = child
	return s
end

ns.ui = { fill = fill, border = border, card = card, text = text, button = button, tip = tip, scrollArea = scrollArea }

local ROLE_COLOR = { tank = { 0.33, 0.55, 0.9 }, healer = { 0.31, 0.83, 0.42 }, melee = { 0.9, 0.42, 0.33 }, ranged = { 0.75, 0.5, 0.95 } }
local ROLE_LETTER = { tank = "T", healer = "H", melee = "M", ranged = "R" }

-- ---------- the window ----------
local function savePosition()
	local p, _, _, x, y = frame:GetPoint()
	ns.db.frame = { point = p, x = x, y = y, w = frame:GetWidth(), h = frame:GetHeight() }
end

local function selectTab(name)
	current = name
	for k, v in pairs(views) do v:SetShown(k == name) end
	for k, t in pairs(tabs) do
		t.active = (k == name)
		t.line:SetShown(t.active)
		t.label:SetTextColor(t.active and GOLD[1] or 0.75, t.active and GOLD[2] or 0.75, t.active and GOLD[3] or 0.75)
	end
	if views[name].Refresh then views[name]:Refresh() end
end

local function footerText()
	local d = ns.data
	if not d then return "No raid imported yet. Use the Import tab." end
	return string.format("%s · %s · exported %s", d.title, d.instance, ns.Ago(d.exported))
end

local function build()
	frame = CreateFrame("Frame", "NobodysBusinessFrame", UIParent)
	frame:SetSize(900, 640)
	frame:SetPoint("CENTER")
	frame:SetFrameStrata("HIGH")
	frame:SetToplevel(true)
	frame:SetClampedToScreen(true)
	frame:EnableMouse(true)
	frame:SetMovable(true)
	frame:SetResizable(true)
	-- the DKP and Import tabs need about this much room before things overlap
	if frame.SetResizeBounds then frame:SetResizeBounds(780, 560, 1400, 1000) else frame:SetMinResize(780, 560); frame:SetMaxResize(1400, 1000) end
	tinsert(UISpecialFrames, "NobodysBusinessFrame")
	local pos = ns.db.frame
	if pos and pos.point then
		frame:ClearAllPoints(); frame:SetPoint(pos.point, UIParent, pos.point, pos.x, pos.y)
		frame:SetSize(math.max(780, pos.w or 900), math.max(560, pos.h or 640))
	end

	-- body and frame
	fill(frame, "BACKGROUND", 0.055, 0.063, 0.082, 0.97):SetAllPoints()
	border(frame, 0.25, 0.27, 0.33, 1)
	local accent = fill(frame, "ARTWORK", GOLD[1], GOLD[2], GOLD[3], 1)
	accent:SetPoint("TOPLEFT", 1, -1); accent:SetPoint("TOPRIGHT", -1, -1); accent:SetHeight(2)

	-- title bar (drag to move)
	local bar = CreateFrame("Frame", nil, frame)
	bar:SetPoint("TOPLEFT", 1, -3); bar:SetPoint("TOPRIGHT", -1, -3); bar:SetHeight(40)
	bar:EnableMouse(true); bar:RegisterForDrag("LeftButton")
	bar:SetScript("OnDragStart", function() frame:StartMoving() end)
	bar:SetScript("OnDragStop", function() frame:StopMovingOrSizing(); savePosition() end)
	local logo = bar:CreateTexture(nil, "ARTWORK"); logo:SetTexture(MEDIA .. "icon"); logo:SetSize(28, 28); logo:SetPoint("LEFT", 12, 0)
	local title = text(bar, "GameFontNormalLarge"); title:SetPoint("LEFT", logo, "RIGHT", 10, 7); title:SetText(ns.name); title:SetTextColor(GOLD[1], GOLD[2], GOLD[3])
	frame.subtitle = text(bar, "GameFontDisableSmall"); frame.subtitle:SetPoint("TOPLEFT", title, "BOTTOMLEFT", 0, -2)
	local close = CreateFrame("Button", nil, bar, "UIPanelCloseButton"); close:SetPoint("RIGHT", -4, 0)
	close:SetScript("OnClick", function() frame:Hide() end)

	-- tabs
	local names = { { "roster", "Roster" }, { "upgrades", "Upgrades" }, { "dkp", "DKP" }, { "import", "Import" } }
	local prev
	for _, t in ipairs(names) do
		local b = CreateFrame("Button", nil, frame)
		b:SetSize(96, 28)
		if prev then b:SetPoint("LEFT", prev, "RIGHT", 4, 0) else b:SetPoint("TOPLEFT", 12, -46) end
		b.label = text(b, "GameFontHighlight", "CENTER"); b.label:SetPoint("CENTER", 0, 1); b.label:SetText(t[2])
		b.line = fill(b, "ARTWORK", GOLD[1], GOLD[2], GOLD[3], 1); b.line:SetPoint("BOTTOMLEFT"); b.line:SetPoint("BOTTOMRIGHT"); b.line:SetHeight(2)
		local hl = fill(b, "HIGHLIGHT", 1, 1, 1, 0.05); hl:SetAllPoints()
		b:SetScript("OnClick", function() selectTab(t[1]) end)
		tabs[t[1]] = b; prev = b
	end
	local rule = fill(frame, "ARTWORK", 0.21, 0.23, 0.29, 1)
	rule:SetPoint("TOPLEFT", 1, -74); rule:SetPoint("TOPRIGHT", -1, -74); rule:SetHeight(1)

	-- content area and footer
	local content = CreateFrame("Frame", nil, frame)
	content:SetPoint("TOPLEFT", 12, -84); content:SetPoint("BOTTOMRIGHT", -12, 30)
	frame.footer = text(frame, "GameFontDisableSmall"); frame.footer:SetPoint("BOTTOMLEFT", 14, 10); frame.footer:SetPoint("RIGHT", -40, 0)

	-- resize grip
	local grip = CreateFrame("Button", nil, frame)
	grip:SetSize(16, 16); grip:SetPoint("BOTTOMRIGHT", -3, 3)
	grip:SetNormalTexture("Interface\\ChatFrame\\UI-ChatIM-SizeGrabber-Up")
	grip:SetHighlightTexture("Interface\\ChatFrame\\UI-ChatIM-SizeGrabber-Highlight")
	grip:SetPushedTexture("Interface\\ChatFrame\\UI-ChatIM-SizeGrabber-Down")
	grip:SetScript("OnMouseDown", function() frame:StartSizing("BOTTOMRIGHT") end)
	grip:SetScript("OnMouseUp", function() frame:StopMovingOrSizing(); savePosition(); if views[current].Refresh then views[current]:Refresh() end end)
	frame:SetScript("OnSizeChanged", function()
		if frame.resizeTimer then return end
		frame.resizeTimer = true
		C_Timer.After(0.05, function() frame.resizeTimer = nil; if frame:IsShown() and views[current].Layout then views[current]:Layout() end end)
	end)

	views.roster = ns.BuildRoster(content)
	views.upgrades = ns.BuildUpgrades(content)
	views.dkp = ns.BuildDkp(content)
	views.import = ns.BuildImport(content)
	for _, v in pairs(views) do v:SetAllPoints(content) end

	frame:SetScript("OnShow", function()
		frame.subtitle:SetText(ns.data and (ns.data.title .. " · " .. date("%a %d %b, %H:%M", ns.data.starts)) or "Raid roster and upgrades")
		frame.footer:SetText(footerText())
		selectTab(ns.data and current or "import")
	end)
	frame:Hide()
end

function ns.Toggle(tab, show)
	if not frame then build() end
	if tab then current = tab end
	if show or not frame:IsShown() then
		if frame:IsShown() then selectTab(current) else frame:Show() end
	else frame:Hide() end
end
function ns.ResetFrame()
	ns.db.frame = nil
	if frame then frame:ClearAllPoints(); frame:SetPoint("CENTER"); frame:SetSize(900, 640) end
	ns.Print("Window position reset.")
end

local pending
local function refreshSoon(which)
	if not frame or not frame:IsShown() or (which and current ~= which) then return end
	if pending then return end
	pending = true
	C_Timer.After(0.25, function() pending = nil; if frame:IsShown() and views[current].Refresh then views[current]:Refresh() end end)
end
function ns.OnDataChanged()
	if not frame then return end
	frame.subtitle:SetText(ns.data and (ns.data.title .. " · " .. date("%a %d %b, %H:%M", ns.data.starts)) or "")
	frame.footer:SetText(footerText())
	refreshSoon()
end
function ns.OnGroupChanged() refreshSoon("roster") end
function ns.OnItemInfo() refreshSoon("upgrades"); refreshSoon("dkp") end
function ns.OnDkpChanged() refreshSoon("dkp"); if ns.RefreshBidWindow then ns.RefreshBidWindow() end end
function ns.OnDkpTick() if frame and frame:IsShown() and current == "dkp" and views.dkp.Tick then views.dkp:Tick() end end

-- ===================== Roster =====================
function ns.BuildRoster(parent)
	local v = CreateFrame("Frame", nil, parent)
	-- team selector
	v.teamButtons = {}
	v.teamLabel = text(v, "GameFontNormal"); v.teamLabel:SetPoint("TOPLEFT", 0, -6)
	-- actions
	v.invite = button(v, "Invite team", "primary", 116); v.invite:SetPoint("TOPRIGHT", 0, 0)
	v.arrange = button(v, "Arrange groups", "normal", 116); v.arrange:SetPoint("RIGHT", v.invite, "LEFT", -6, 0)
	v.assists = button(v, "Promote assists", "normal", 116); v.assists:SetPoint("RIGHT", v.arrange, "LEFT", -6, 0)
	v.invite:SetScript("OnClick", function() ns.InviteTeam(ns.db.team) end)
	v.arrange:SetScript("OnClick", function() ns.ArrangeGroups(ns.db.team) end)
	v.assists:SetScript("OnClick", function() ns.PromoteAssists(ns.db.team) end)
	tip(v.invite, "Invite team", "Invites everyone on this team's roster who isn't in your group yet. Offline guild members are listed instead of invited. Turns the party into a raid when needed.")
	tip(v.arrange, "Arrange groups", "Moves everyone into the raid group the site assigned them. Needs raid leader or assist.")
	tip(v.assists, "Promote assists", "Gives raid assist to everyone marked as assist on the site. Needs raid leader.")
	v.summary = text(v, "GameFontHighlightSmall"); v.summary:SetPoint("TOPLEFT", 0, -32); v.summary:SetPoint("RIGHT", 0, 0)
	v.lead = button(v, "Pass lead", "normal", 150); v.lead:SetPoint("TOPRIGHT", 0, -28); v.lead:SetHeight(20); v.lead:Hide()

	v.scroll = scrollArea(v)
	v.scroll:SetPoint("TOPLEFT", 0, -54); v.scroll:SetPoint("BOTTOMRIGHT", -24, 0)
	v.cards, v.rows = {}, {}

	local function rowFor(i)
		local r = v.rows[i]
		if r then return r end
		r = CreateFrame("Button", nil, v.scroll.child)
		r:SetHeight(20)
		local hl = fill(r, "HIGHLIGHT", 1, 1, 1, 0.06); hl:SetAllPoints()
		r.dot = fill(r, "ARTWORK", 0.5, 0.5, 0.5, 1); r.dot:SetSize(6, 6); r.dot:SetPoint("LEFT", 6, 0)
		r.badge = fill(r, "ARTWORK", 1, 1, 1, 1); r.badge:SetSize(14, 14); r.badge:SetPoint("LEFT", 16, 0)
		r.letter = text(r, "GameFontHighlightSmall", "CENTER"); r.letter:SetPoint("CENTER", r.badge, "CENTER", 0, 0); r.letter:SetTextColor(0.05, 0.05, 0.05)
		r.name = text(r, "GameFontHighlight"); r.name:SetPoint("LEFT", r.badge, "RIGHT", 6, 0)
		r.crown = r:CreateTexture(nil, "OVERLAY"); r.crown:SetSize(12, 12); r.crown:SetPoint("LEFT", r.name, "RIGHT", 3, 0)
		r.spec = text(r, "GameFontDisableSmall", "RIGHT"); r.spec:SetPoint("RIGHT", -6, 0)
		r.warn = r:CreateTexture(nil, "OVERLAY"); r.warn:SetSize(12, 12); r.warn:SetPoint("RIGHT", r.spec, "LEFT", -4, 0)
		r.warn:SetTexture("Interface\\DialogFrame\\UI-Dialog-Icon-AlertNew"); r.warn:Hide()
		r:RegisterForClicks("LeftButtonUp", "RightButtonUp")
		r:SetScript("OnEnter", function(self)
			local p = self.p; if not p then return end
			GameTooltip:SetOwner(self, "ANCHOR_RIGHT")
			GameTooltip:AddLine(ns.ColorName(p) .. (p.surname ~= "" and (" " .. p.surname) or ""))
			GameTooltip:AddLine(p.spec .. " · " .. p.role, 0.8, 0.8, 0.8)
			GameTooltip:AddLine(self.state, 1, 1, 1)
			if p.status ~= "signed" then GameTooltip:AddLine("Signed up as " .. p.status, 1, 0.82, 0) end
			if p.leader then GameTooltip:AddLine("Raid leader", GOLD[1], GOLD[2], GOLD[3]) elseif p.assist then GameTooltip:AddLine("Assist", GOLD[1], GOLD[2], GOLD[3]) end
			GameTooltip:AddLine("Invites as: " .. ns.InviteName(p), 0.6, 0.6, 0.6)
			if p.issues and ns.CanShare and ns.CanShare() then
				GameTooltip:AddLine(" ")
				GameTooltip:AddLine("Gear check", 1, 0.5, 0.3)
				for _, t in ipairs(p.issues) do GameTooltip:AddLine("• " .. t, 1, 0.82, 0.6) end
				GameTooltip:AddLine("Right-click to whisper them this list.", 0.6, 0.6, 0.6)
			end
			GameTooltip:Show()
		end)
		r:SetScript("OnLeave", function() GameTooltip:Hide() end)
		r:SetScript("OnClick", function(self, btn)
			if btn == "RightButton" then
				if self.p and self.p.issues and ns.CanShare and ns.CanShare() then ns.WhisperIssues(self.p) end
				return
			end
			if self.p and not self.inGroup and ns.CanManage() then
				local inv = (C_PartyInfo and C_PartyInfo.InviteUnit) or InviteUnit
				inv(ns.InviteName(self.p))
			end
		end)
		v.rows[i] = r
		return r
	end
	local function cardFor(i)
		local c = v.cards[i]
		if c then return c end
		c = card(v.scroll.child)
		c.title = text(c, "GameFontNormal"); c.title:SetPoint("TOPLEFT", 8, -7); c.title:SetTextColor(GOLD[1], GOLD[2], GOLD[3])
		c.count = text(c, "GameFontDisableSmall", "RIGHT"); c.count:SetPoint("TOPRIGHT", -8, -8)
		v.cards[i] = c
		return c
	end

	local members
	local function state(p)
		local m = ns.FindInGroup(members, p) or (ns.IsMe(p) and { online = true })
		if m then return m.online == false and "offline" or "here", m end
		local g = ns.GuildInfo(p)
		if g then return g.online and "online" or "offline" end
		return "unknown"
	end
	local STATE_COLOR = { here = { 0.31, 0.83, 0.42 }, online = { 0.95, 0.78, 0.3 }, offline = { 0.45, 0.45, 0.45 }, unknown = { 0.3, 0.3, 0.3 } }
	local STATE_TEXT = { here = "In your group", online = "Online, not in your group", offline = "Offline", unknown = "Not found in your guild list" }

	function v:Layout() self:Refresh() end
	function v:Refresh()
		local d = ns.data
		for _, c in ipairs(self.cards) do c:Hide() end
		for _, r in ipairs(self.rows) do r:Hide() end
		for _, b in ipairs(self.teamButtons) do b:Hide() end
		self.lead:Hide()
		if not d then self.teamLabel:SetText("Import a raid from the site first."); self.summary:SetText(""); return end
		members = ns.GroupMembers()
		local team = math.min(ns.db.team or 1, math.max(d.teams, 1))
		-- teams
		if d.teams > 1 then
			self.teamLabel:SetText("")
			for t = 1, d.teams do
				local b = self.teamButtons[t]
				if not b then
					b = button(self, "Team " .. t, "normal", 70); b:SetHeight(22)
					b:SetScript("OnClick", function() ns.db.team = t; self:Refresh() end)
					self.teamButtons[t] = b
				end
				b:ClearAllPoints(); b:SetPoint("TOPLEFT", (t - 1) * 74, -1)
				b:SetStyle(t == team and "primary" or "normal"); b:Show()
			end
		else
			self.teamLabel:SetText(d.size .. "-player raid")
		end
		local manage = ns.CanManage()
		self.invite:SetEnabled(manage); self.arrange:SetEnabled(IsInRaid() and manage); self.assists:SetEnabled(IsInRaid() and UnitIsGroupLeader("player"))

		local players = ns.TeamPlayers(team)
		local G = math.max(d.groupsPerTeam, 1)
		local groups, counts = {}, { here = 0, online = 0, offline = 0, unknown = 0 }
		for g = 1, G do groups[g] = {} end
		local loose = {}
		for _, p in ipairs(players) do
			if p.raidGroup > 0 and groups[p.raidGroup] then table.insert(groups[p.raidGroup], p) else loose[#loose + 1] = p end
			local s = state(p); counts[s] = counts[s] + 1
			if p.leader and not ns.IsMe(p) and UnitIsGroupLeader("player") and ns.FindInGroup(members, p) then
				self.lead.label:SetText("Pass lead to " .. p.name); self.lead:Show()
				self.lead:SetScript("OnClick", function() ns.PassLead(p) end)
			end
		end
		local gearIssues = 0
		if ns.CanShare and ns.CanShare() then for _, p in ipairs(d.players) do if p.issues and (p.roster or p.bench) then gearIssues = gearIssues + 1 end end end
		self.summary:SetText(string.format("|cff4fd46b%d in group|r  ·  |cfff2c84c%d online|r  ·  |cff8a8a8a%d offline|r%s  ·  %d rostered%s",
			counts.here, counts.online, counts.offline, counts.unknown > 0 and string.format("  ·  %d not in guild list", counts.unknown) or "", #players,
			gearIssues > 0 and string.format("  ·  |cffff8040%d with gear problems|r (right-click to whisper)", gearIssues) or ""))

		-- cards: groups, then anyone without a group, then the bench
		local sections = {}
		for g = 1, G do sections[#sections + 1] = { title = "Group " .. g, list = groups[g], slots = 5 } end
		if #loose > 0 then sections[#sections + 1] = { title = "No group", list = loose } end
		local bench = ns.Bench()
		if #bench > 0 then sections[#sections + 1] = { title = "Bench & not rostered", list = bench, dim = true } end

		local width = self.scroll:GetWidth()
		local cols = math.max(1, math.min(4, math.floor((width + 8) / 180)))
		local cw = (width - (cols - 1) * 8) / cols
		local x, y, rowH, col = 0, 0, 0, 0
		local ri = 0
		for i, sec in ipairs(sections) do
			local c = cardFor(i)
			local n = math.max(#sec.list, sec.slots or 0)
			local h = 30 + n * 20 + 6
			if col >= cols then col = 0; x = 0; y = y + rowH + 8; rowH = 0 end
			c:ClearAllPoints(); c:SetPoint("TOPLEFT", x, -y); c:SetSize(cw, h); c:Show()
			c.title:SetText(sec.title)
			local inGroup = 0
			for k, p in ipairs(sec.list) do
				ri = ri + 1
				local r = rowFor(ri)
				r:ClearAllPoints(); r:SetPoint("TOPLEFT", c, "TOPLEFT", 2, -28 - (k - 1) * 20); r:SetPoint("RIGHT", c, "RIGHT", -2, 0)
				local s = state(p)
				if s == "here" then inGroup = inGroup + 1 end
				r.p, r.state, r.inGroup = p, STATE_TEXT[s], s == "here"
				local sc = STATE_COLOR[s]; r.dot:SetVertexColor(sc[1], sc[2], sc[3], 1)
				local rc = ROLE_COLOR[p.role] or ROLE_COLOR.ranged; r.badge:SetVertexColor(rc[1], rc[2], rc[3], 1)
				r.letter:SetText(ROLE_LETTER[p.role] or "?")
				r.name:SetText(ns.ColorName(p))
				r.name:SetAlpha(sec.dim and 0.65 or 1)
				if p.leader then r.crown:SetTexture("Interface\\GroupFrame\\UI-Group-LeaderIcon"); r.crown:Show()
				elseif p.assist then r.crown:SetTexture("Interface\\GroupFrame\\UI-Group-AssistantIcon"); r.crown:Show()
				else r.crown:Hide() end
				r.spec:SetText(sec.dim and (p.bench and "bench" or p.status) or p.spec)
				r.warn:SetShown(p.issues ~= nil and ns.CanShare ~= nil and ns.CanShare())
				r:Show()
			end
			c.count:SetText(sec.slots and (inGroup .. "/" .. #sec.list .. " here") or #sec.list)
			x = x + cw + 8; col = col + 1; rowH = math.max(rowH, h)
		end
		self.scroll.child:SetHeight(y + rowH + 4)
	end
	return v
end

-- ===================== Upgrades =====================
function ns.BuildUpgrades(parent)
	local v = CreateFrame("Frame", nil, parent)
	v.boss = 0 -- 0 = all
	v.mine = false

	-- boss list
	local left = card(v)
	left:SetPoint("TOPLEFT", 0, 0); left:SetPoint("BOTTOMLEFT", 0, 0); left:SetWidth(170)
	v.bossScroll = scrollArea(left)
	v.bossScroll:SetPoint("TOPLEFT", 4, -4); v.bossScroll:SetPoint("BOTTOMRIGHT", -24, 4)
	v.bossButtons = {}

	-- search and filter
	v.search = CreateFrame("EditBox", nil, v, "InputBoxTemplate")
	v.search:SetAutoFocus(false); v.search:SetHeight(22)
	v.search:SetPoint("TOPLEFT", left, "TOPRIGHT", 16, -1); v.search:SetPoint("RIGHT", -132, 0)
	v.search.hint = text(v.search, "GameFontDisable"); v.search.hint:SetPoint("LEFT", 2, 0); v.search.hint:SetText("Search items or players")
	v.search:SetScript("OnTextChanged", function(self) self.hint:SetShown(self:GetText() == ""); v:Refresh() end)
	v.search:SetScript("OnEscapePressed", function(self) self:ClearFocus() end)
	v.mineBtn = button(v, "Only mine", "normal", 120); v.mineBtn:SetPoint("TOPRIGHT", 0, 0)
	v.mineBtn:SetScript("OnClick", function(self) v.mine = not v.mine; self:SetStyle(v.mine and "primary" or "normal"); v:Refresh() end)
	tip(v.mineBtn, "Only mine", "Show only items that are upgrades for your own characters.")

	v.scroll = scrollArea(v)
	v.scroll:SetPoint("TOPLEFT", left, "TOPRIGHT", 8, -30); v.scroll:SetPoint("BOTTOMRIGHT", -24, 14)
	v.note = text(v, "GameFontDisableSmall"); v.note:SetPoint("BOTTOMLEFT", left, "BOTTOMRIGHT", 16, 0)
	v.rows = {}
	v.empty = text(v, "GameFontDisable", "CENTER"); v.empty:SetPoint("CENTER", v.scroll, "CENTER")

	local function rowFor(i)
		local r = v.rows[i]
		if r then return r end
		r = CreateFrame("Button", nil, v.scroll.child)
		r:SetHeight(48)
		local bg = fill(r, "BACKGROUND", 1, 1, 1, i % 2 == 0 and 0.025 or 0); bg:SetAllPoints()
		local hl = fill(r, "HIGHLIGHT", 1, 1, 1, 0.06); hl:SetAllPoints()
		r.icon = r:CreateTexture(nil, "ARTWORK"); r.icon:SetSize(36, 36); r.icon:SetPoint("LEFT", 4, 0); r.icon:SetTexCoord(0.07, 0.93, 0.07, 0.93)
		r.iconBorder = fill(r, "BORDER", 0.3, 0.3, 0.3, 1); r.iconBorder:SetPoint("TOPLEFT", r.icon, -1, 1); r.iconBorder:SetPoint("BOTTOMRIGHT", r.icon, 1, -1)
		r.name = text(r, "GameFontNormal"); r.name:SetPoint("TOPLEFT", r.icon, "TOPRIGHT", 8, -1); r.name:SetPoint("RIGHT", -150, 0); r.name:SetWordWrap(false)
		r.boss = text(r, "GameFontDisableSmall", "RIGHT"); r.boss:SetPoint("TOPRIGHT", -6, -6); r.boss:SetWidth(140); r.boss:SetWordWrap(false)
		r.who = text(r, "GameFontHighlightSmall"); r.who:SetPoint("TOPLEFT", r.name, "BOTTOMLEFT", 0, -4); r.who:SetPoint("RIGHT", -6, 0)
		r.who:SetWordWrap(true); r.who:SetMaxLines(2)
		r:RegisterForClicks("LeftButtonUp")
		r:SetScript("OnEnter", function(self)
			GameTooltip:SetOwner(self, "ANCHOR_RIGHT")
			if GameTooltip.SetItemByID then GameTooltip:SetItemByID(self.id) else GameTooltip:SetHyperlink("item:" .. self.id) end
			GameTooltip:Show()
		end)
		r:SetScript("OnLeave", function() GameTooltip:Hide() end)
		r:SetScript("OnClick", function(self)
			local _, link = GetItemInfo(self.id)
			if link and IsModifiedClick("CHATLINK") then ChatEdit_InsertLink(link)
			elseif link and IsModifiedClick("DRESSUP") then DressUpItemLink(link) end
		end)
		v.rows[i] = r
		return r
	end

	local function itemInfo(id)
		local name, link, quality, _, _, _, _, _, _, icon = GetItemInfo(id)
		if not name and C_Item and C_Item.RequestLoadItemDataByID then C_Item.RequestLoadItemDataByID(id) end
		icon = icon or (GetItemIcon and GetItemIcon(id)) or (C_Item and C_Item.GetItemIconByID and C_Item.GetItemIconByID(id)) or "Interface\\Icons\\INV_Misc_QuestionMark"
		return name, link, quality, icon
	end
	local function resultText(r)
		local s = ns.ColorName(r.player)
		if r.already then return s .. " |cff8a8a8ahas it|r" end
		if r.pct then
			local col = r.pct > 0.05 and "ff4fd46b" or (r.pct < -0.05 and "ffd95954" or "ffb3b3b3")
			return s .. string.format(" |c%s%+.1f%%|r", col, r.pct) .. (r.gain and r.gain ~= 0 and string.format("|cff8a8a8a (%+d)|r", r.gain) or "")
		end
		return s .. (r.rank and (" |cff999999BiS #" .. r.rank .. "|r") or "")
	end

	function v:Layout() self:Refresh() end
	-- if drawing the list fails, say so in the tab (and once in chat) rather than leave it blank
	local reported
	function v:Refresh()
		local ok, err = pcall(self.Draw, self)
		if not ok then
			self.empty:SetText("Couldn't show the upgrades: " .. tostring(err)); self.empty:Show()
			if not reported then reported = true; ns.Print("|cffff6060Upgrades tab error|r (please send this to the site admin): " .. tostring(err)) end
		end
	end
	function v:Draw()
		local d = ns.data
		for _, r in ipairs(self.rows) do r:Hide() end
		for _, b in ipairs(self.bossButtons) do b:Hide() end
		if not d then self.empty:SetText("Import a raid from the site first."); self.empty:Show(); return end
		-- boss list with counts
		local perBoss = {}
		for _, it in ipairs(d.items) do local k = it.boss or 0; perBoss[k] = (perBoss[k] or 0) + 1 end
		local entries = { { 0, "All bosses", #d.items } }
		for i, name in ipairs(d.bosses) do if perBoss[i] then entries[#entries + 1] = { i, name, perBoss[i] } end end
		for k, e in ipairs(entries) do
			local b = self.bossButtons[k]
			if not b then
				b = CreateFrame("Button", nil, self.bossScroll.child)
				b:SetHeight(22)
				b.sel = fill(b, "BACKGROUND", GOLD[1], GOLD[2], GOLD[3], 0.16); b.sel:SetAllPoints()
				local hl = fill(b, "HIGHLIGHT", 1, 1, 1, 0.06); hl:SetAllPoints()
				b.label = text(b, "GameFontHighlightSmall"); b.label:SetPoint("LEFT", 6, 0); b.label:SetPoint("RIGHT", -24, 0); b.label:SetWordWrap(false)
				b.n = text(b, "GameFontDisableSmall", "RIGHT"); b.n:SetPoint("RIGHT", -4, 0)
				self.bossButtons[k] = b
			end
			b:ClearAllPoints(); b:SetPoint("TOPLEFT", 0, -(k - 1) * 22); b:SetPoint("RIGHT", self.bossScroll.child, "RIGHT", 0, 0)
			b.label:SetText(e[2]); b.n:SetText(e[3]); b.sel:SetShown(self.boss == e[1])
			b:SetScript("OnClick", function() self.boss = e[1]; self:Refresh() end)
			b:Show()
		end
		self.bossScroll.child:SetHeight(#entries * 22)

		-- items
		local q = self.search:GetText():lower()
		local shown = 0
		for _, it in ipairs(d.items) do
			local name, _, quality, icon = itemInfo(it.id)
			-- items with nobody's results I can see are left out (the site only gives you your own, unless you may see everyone's)
			local ok = (self.boss == 0 or it.boss == self.boss) and #it.results > 0
			if ok and self.mine then
				ok = false
				for _, r in ipairs(it.results) do if ns.IsMe(r.player) then ok = true; break end end
			end
			if ok and q ~= "" then
				ok = name and name:lower():find(q, 1, true)
				if not ok then for _, r in ipairs(it.results) do if r.player.full:lower():find(q, 1, true) then ok = true; break end end end
			end
			if ok then
				shown = shown + 1
				local r = rowFor(shown)
				r.id = it.id
				r:ClearAllPoints(); r:SetPoint("TOPLEFT", 0, -(shown - 1) * 50); r:SetPoint("RIGHT", self.scroll.child, "RIGHT", 0, 0)
				r.icon:SetTexture(icon)
				local qr, qg, qb = 1, 1, 1
				if quality and GetItemQualityColor then qr, qg, qb = GetItemQualityColor(quality) end
				r.iconBorder:SetVertexColor(qr * 0.7, qg * 0.7, qb * 0.7, 1)
				r.name:SetText(name or ("Item " .. it.id)); r.name:SetTextColor(qr, qg, qb)
				r.boss:SetText(self.boss == 0 and (it.bossName or "") or "")
				local parts = {}
				for _, res in ipairs(it.results) do parts[#parts + 1] = resultText(res) end
				r.who:SetText(table.concat(parts, "   "))
				r:Show()
			end
		end
		self.scroll.child:SetHeight(shown * 50)
		self.empty:SetShown(shown == 0)
		local any = false
		for _, it in ipairs(d.items) do if #it.results > 0 then any = true; break end end
		self.empty:SetText(#d.items == 0 and "No upgrade sims in this export. On the site, press \"Prepare upgrades\" on the raid, then export again."
			or not any and "None of your upgrades yet. They come from whoever shared the raid; you can also import the raid yourself from the site."
			or "Nothing matches.")
		if self.note then self.note:SetText(d.simsAll and "" or "|cff8a8a8aOnly your own upgrades are shown. The site shows everyone's to raid leaders and approved members.|r") end
	end
	return v
end

-- ===================== Import =====================
function ns.BuildImport(parent)
	local v = CreateFrame("Frame", nil, parent)
	local help = text(v, "GameFontHighlight"); help:SetPoint("TOPLEFT", 0, -2); help:SetPoint("RIGHT", 0, 0); help:SetWordWrap(true)
	help:SetText("On the website, open the raid and go to |cffe2b866Raid night > Addon|r. Press |cffe2b866Copy|r, then click the box below, paste (Ctrl+V) and press Import.")

	local box = card(v)
	box:SetPoint("TOPLEFT", 0, -40); box:SetPoint("RIGHT", 0, 0); box:SetHeight(150)
	local s = CreateFrame("ScrollFrame", nil, box, "UIPanelScrollFrameTemplate")
	s:SetPoint("TOPLEFT", 8, -8); s:SetPoint("BOTTOMRIGHT", -28, 8)
	local edit = CreateFrame("EditBox", nil, s)
	edit:SetMultiLine(true); edit:SetAutoFocus(false); edit:SetFontObject(ChatFontNormal); edit:SetMaxLetters(0)
	edit:SetWidth(400)
	edit:SetScript("OnEscapePressed", function(self) self:ClearFocus() end)
	s:SetScript("OnSizeChanged", function(_, w) edit:SetWidth(math.max(w, 50)) end)
	s:SetScrollChild(edit)
	box:EnableMouse(true); box:SetScript("OnMouseDown", function() edit:SetFocus() end)
	v.edit = edit

	local import = button(v, "Import", "primary", 110); import:SetPoint("TOPLEFT", box, "BOTTOMLEFT", 0, -8)
	local clear = button(v, "Clear", "normal", 80); clear:SetPoint("LEFT", import, "RIGHT", 6, 0)
	local msg = text(v, "GameFontHighlightSmall"); msg:SetPoint("LEFT", clear, "RIGHT", 12, 0); msg:SetPoint("RIGHT", 0, 0); msg:SetWordWrap(true)
	import:SetScript("OnClick", function()
		local data, err = ns.Import(edit:GetText())
		if data then
			msg:SetText(string.format("|cff4fd46bImported %s: %d players, %d items.|r", data.title, #data.players, #data.items))
			edit:SetText(""); edit:ClearFocus()
		else msg:SetText("|cffd95954" .. err .. "|r") end
	end)
	clear:SetScript("OnClick", function() edit:SetText(""); msg:SetText("") end)

	-- current data and options
	local info = card(v)
	info:SetPoint("TOPLEFT", import, "BOTTOMLEFT", 0, -12); info:SetPoint("BOTTOMRIGHT", 0, 0)
	local h = text(info, "GameFontNormal"); h:SetPoint("TOPLEFT", 10, -10); h:SetText("Current raid"); h:SetTextColor(GOLD[1], GOLD[2], GOLD[3])
	v.cur = text(info, "GameFontHighlightSmall"); v.cur:SetPoint("TOPLEFT", h, "BOTTOMLEFT", 0, -6); v.cur:SetPoint("RIGHT", -10, 0); v.cur:SetWordWrap(true)
	local o = text(info, "GameFontNormal"); o:SetPoint("TOPLEFT", v.cur, "BOTTOMLEFT", 0, -14); o:SetText("Options"); o:SetTextColor(GOLD[1], GOLD[2], GOLD[3])

	local MODES = { "auto", "dash", "space", "first" }
	local MODE_TEXT = { auto = "Invite names: from guild list", dash = "Invite names: First-Surname", space = "Invite names: First Surname", first = "Invite names: first name only" }
	local modeBtn = button(info, "", "normal", 220); modeBtn:SetPoint("TOPLEFT", o, "BOTTOMLEFT", 0, -6)
	modeBtn:SetScript("OnClick", function(self)
		local i = 1
		for k, m in ipairs(MODES) do if m == ns.db.inviteAs then i = k end end
		ns.db.inviteAs = MODES[i % #MODES + 1]
		self.label:SetText(MODE_TEXT[ns.db.inviteAs])
	end)
	tip(modeBtn, "How invites spell names", "From guild list copies the exact name from your guild roster, and falls back to First-Surname for anyone not in it. Change this if invites say the player wasn't found.")
	local ttBtn = button(info, "", "normal", 220); ttBtn:SetPoint("LEFT", modeBtn, "RIGHT", 6, 0)
	-- off -> everyone -> only my group -> off
	local function ttLabel() return not ns.db.tooltip and "Item tooltips: off" or ns.db.tooltipScope == "group" and "Item tooltips: my group" or "Item tooltips: everyone" end
	ttBtn:SetScript("OnClick", function(self)
		if not ns.db.tooltip then ns.db.tooltip, ns.db.tooltipScope = true, "all"
		elseif ns.db.tooltipScope ~= "group" then ns.db.tooltipScope = "group"
		else ns.db.tooltip = false end
		self.label:SetText(ttLabel())
	end)
	tip(ttBtn, "Upgrades on item tooltips", "Everyone: every player's upgrade from the sims. My group: only players in your current group, so when several teams raid you see just yours. Off: none.")
	local mmBtn = button(info, "", "normal", 220); mmBtn:SetPoint("TOPLEFT", modeBtn, "BOTTOMLEFT", 0, -6)

	-- upcoming raids into the in-game calendar (one click each: the game needs a click to add an event)
	-- raid combat log: switch it on by itself in raids, and warn when it's off
	local logBtn = button(info, "", "normal", 220); logBtn:SetPoint("LEFT", mmBtn, "RIGHT", 6, 0)
	logBtn:SetScript("OnClick", function(self)
		local st = ns.db.combatLog or {}; ns.db.combatLog = st
		st.auto = not st.auto; v:Refresh(); if ns.CheckCombatLog then ns.CheckCombatLog() end
	end)
	tip(logBtn, "Combat log in raids", "On: the combat log switches on when you enter a raid instance with a raid group (for Warcraft Logs), and off when you leave.")
	local warnBtn = button(info, "", "normal", 220); warnBtn:SetPoint("TOPLEFT", mmBtn, "BOTTOMLEFT", 0, -6)
	warnBtn:SetScript("OnClick", function(self)
		local st = ns.db.combatLog or {}; ns.db.combatLog = st
		st.warn = not (st.warn ~= false); v:Refresh(); if ns.ResetLogWarning then ns.ResetLogWarning() end
	end)
	tip(warnBtn, "Combat log warning", "Shows a small warning you can drag anywhere while you're in a raid group and the combat log is off. Turning this on again also puts the warning back in its first place.")
	local lpBtn = button(info, "", "normal", 220); lpBtn:SetPoint("LEFT", warnBtn, "RIGHT", 6, 0)
	local ORDER = { 4, 5, 0, 2, 3 }
	lpBtn:SetScript("OnClick", function()
		local cur = ns.LootPanelThreshold(); local nxt = ORDER[1]
		for k, q in ipairs(ORDER) do if q == cur then nxt = ORDER[k % #ORDER + 1] end end
		ns.db.lootPanel = nxt; v:Refresh()
	end)
	tip(lpBtn, "Loot panel", "When you hand out loot and open a boss, items of this rarity and better are listed with a Hand out button. Only shows for whoever can hand out loot.")
	local cal = text(info, "GameFontNormal"); cal:SetPoint("TOPLEFT", warnBtn, "BOTTOMLEFT", 0, -14); cal:SetText("In-game calendar"); cal:SetTextColor(GOLD[1], GOLD[2], GOLD[3])
	v.calNote = text(info, "GameFontDisableSmall"); v.calNote:SetPoint("TOPLEFT", cal, "BOTTOMLEFT", 0, -4); v.calNote:SetPoint("RIGHT", -10, 0); v.calNote:SetWordWrap(true)
	-- a scrolling list, so a short window doesn't push it out of the card
	v.calScroll = scrollArea(info)
	v.calScroll:SetPoint("TOPLEFT", v.calNote, "BOTTOMLEFT", 0, -4); v.calScroll:SetPoint("BOTTOMRIGHT", -28, 8)
	v.calRows = {}
	local function calRow(i)
		local r = v.calRows[i]
		if r then return r end
		r = CreateFrame("Frame", nil, v.calScroll.child); r:SetHeight(22)
		r.label = text(r, "GameFontHighlightSmall"); r.label:SetPoint("LEFT", 0, 0); r.label:SetPoint("RIGHT", -118, 0); r.label:SetWordWrap(false)
		r.add = button(r, "Add", "normal", 110); r.add:SetHeight(20); r.add:SetPoint("RIGHT", 0, 0)
		v.calRows[i] = r
		return r
	end
	mmBtn:SetScript("OnClick", function(self) ns.db.minimap.hide = not ns.db.minimap.hide; ns.UpdateMinimapButton(); self.label:SetText(ns.db.minimap.hide and "Minimap button: hidden" or "Minimap button: shown") end)

	function v:Refresh()
		local d = ns.data
		self.cur:SetText(d and string.format("%s · %s\n%s · %d players · %d items with upgrades · exported %s",
			d.title, d.instance, date("%A %d %B, %H:%M", d.starts), #d.players, #d.items, ns.Ago(d.exported)) or "Nothing imported yet.")
		modeBtn.label:SetText(MODE_TEXT[ns.db.inviteAs] or MODE_TEXT.auto)
		ttBtn.label:SetText(ttLabel())
		mmBtn.label:SetText(ns.db.minimap.hide and "Minimap button: hidden" or "Minimap button: shown")
		local cl = ns.db.combatLog or {}
		logBtn.label:SetText(cl.auto and "Combat log in raids: auto" or "Combat log in raids: manual")
		warnBtn.label:SetText(cl.warn ~= false and "Warn if combat log off: on" or "Warn if combat log off: off")
		local q = ns.LootPanelThreshold()
		lpBtn.label:SetText(q == 0 and "Loot panel: off" or ("Loot panel: " .. ns.QUALITY_NAMES[q] .. (q < 5 and "+" or "")))
		-- calendar list
		for _, r in ipairs(self.calRows) do r:Hide() end
		local list = d and d.upcoming or {}
		if not ns.CalendarAvailable() then self.calNote:SetText("The calendar isn't available in this game version.")
		elseif #list == 0 then self.calNote:SetText(d and "No upcoming raids in this export." or "Import a raid to see upcoming raids.")
		else self.calNote:SetText("Add raids to your own calendar, one click each (the game needs a click per event).") end
		if ns.CalendarAvailable() then
			for i, u in ipairs(list) do
				local r = calRow(i)
				r:ClearAllPoints(); r:SetPoint("TOPLEFT", 0, -(i - 1) * 22); r:SetPoint("RIGHT", self.calScroll.child, "RIGHT", 0, 0)
				r.label:SetText(string.format("%s  |cff8a8a8a%s|r", u.title, date("%a %d %b %H:%M", u.starts)))
				local st = ns.CalendarState(u)
				r.add.label:SetText(st == "added" and "Added" or st == "moved" and "Re-add (moved)" or "Add")
				r.add:SetEnabled(st ~= "added")
				r.add:SetScript("OnClick", function() ns.AddRaidToCalendar(u); v:Refresh() end)
				r:Show()
			end
			self.calScroll.child:SetHeight(math.max(1, #list * 22))
		end
	end
	return v
end

-- ===================== Minimap button =====================
local mm
function ns.UpdateMinimapButton()
	if not mm then return end
	mm:SetShown(not ns.db.minimap.hide)
	local a = math.rad(ns.db.minimap.angle or 200)
	mm:ClearAllPoints(); mm:SetPoint("CENTER", Minimap, "CENTER", math.cos(a) * 80, math.sin(a) * 80)
end
function ns.CreateMinimapButton()
	if mm or not Minimap then return end
	mm = CreateFrame("Button", "NobodysBusinessMinimapButton", Minimap)
	mm:SetSize(31, 31); mm:SetFrameStrata("MEDIUM"); mm:SetFrameLevel(8)
	mm:RegisterForClicks("LeftButtonUp", "RightButtonUp"); mm:RegisterForDrag("LeftButton")
	local icon = mm:CreateTexture(nil, "BACKGROUND"); icon:SetTexture(MEDIA .. "minimap"); icon:SetSize(20, 20); icon:SetPoint("CENTER", 0, 1)
	local ring = mm:CreateTexture(nil, "OVERLAY"); ring:SetTexture("Interface\\Minimap\\MiniMap-TrackingBorder"); ring:SetSize(53, 53); ring:SetPoint("TOPLEFT")
	mm:SetHighlightTexture("Interface\\Minimap\\UI-Minimap-ZoomButton-Highlight")
	mm:SetScript("OnClick", function(_, btn) if btn == "RightButton" then ns.Toggle("upgrades", true) else ns.Toggle() end end)
	mm:SetScript("OnDragStart", function(self)
		self:SetScript("OnUpdate", function()
			local mx, my = Minimap:GetCenter()
			local cx, cy = GetCursorPosition()
			local scale = Minimap:GetEffectiveScale()
			ns.db.minimap.angle = math.deg(math.atan2(cy / scale - my, cx / scale - mx))
			ns.UpdateMinimapButton()
		end)
	end)
	mm:SetScript("OnDragStop", function(self) self:SetScript("OnUpdate", nil) end)
	mm:SetScript("OnEnter", function(self)
		GameTooltip:SetOwner(self, "ANCHOR_LEFT")
		GameTooltip:AddLine(ns.name, GOLD[1], GOLD[2], GOLD[3])
		GameTooltip:AddLine(ns.data and (ns.data.title .. " · " .. date("%a %H:%M", ns.data.starts)) or "No raid imported", 1, 1, 1)
		GameTooltip:AddLine("Click: open  ·  Right-click: upgrades  ·  Drag: move", 0.7, 0.7, 0.7)
		GameTooltip:Show()
	end)
	mm:SetScript("OnLeave", function() GameTooltip:Hide() end)
	ns.UpdateMinimapButton()
end
