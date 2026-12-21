-- DKP tab (raid points, auctions, standings, log), the bid window raiders see, and the upload popup
local ADDON, ns = ...
-- newer game clients moved these into C_Item
local GetItemInfo = GetItemInfo or (C_Item and C_Item.GetItemInfo)
local GetItemIcon = GetItemIcon or (C_Item and C_Item.GetItemIconByID)
local GetItemQualityColor = GetItemQualityColor or (C_Item and C_Item.GetItemQualityColor)
local GOLD = ns.GOLD
local fmt = function(n) return ns.fmtPoints(n) end

local function ui() return ns.ui end
local function classColorFor(name)
	local d = ns.data
	if d then for _, p in ipairs(d.players) do if ns.norm(p.full) == ns.norm(name) or ns.norm(p.name) == ns.norm(name) then return ns.ClassColor(p.classID) end end end
	return 0.85, 0.85, 0.85
end
local function colored(name)
	local r, g, b = classColorFor(name)
	return string.format("|cff%02x%02x%02x%s|r", math.floor(r * 255 + 0.5), math.floor(g * 255 + 0.5), math.floor(b * 255 + 0.5), name)
end

-- ---------- small popups ----------
local function popup(name, title, w, h)
	local U = ui()
	local f = CreateFrame("Frame", name, UIParent)
	f:SetSize(w, h); f:SetPoint("CENTER"); f:SetFrameStrata("DIALOG"); f:SetToplevel(true)
	f:EnableMouse(true); f:SetMovable(true); f:RegisterForDrag("LeftButton"); f:SetClampedToScreen(true)
	f:SetScript("OnDragStart", f.StartMoving); f:SetScript("OnDragStop", f.StopMovingOrSizing)
	U.fill(f, "BACKGROUND", 0.07, 0.08, 0.1, 0.98):SetAllPoints()
	U.border(f, 0.3, 0.32, 0.38, 1)
	local accent = U.fill(f, "ARTWORK", GOLD[1], GOLD[2], GOLD[3], 1); accent:SetPoint("TOPLEFT", 1, -1); accent:SetPoint("TOPRIGHT", -1, -1); accent:SetHeight(2)
	f.title = U.text(f, "GameFontNormal"); f.title:SetPoint("TOPLEFT", 12, -12); f.title:SetText(title); f.title:SetTextColor(GOLD[1], GOLD[2], GOLD[3])
	local close = CreateFrame("Button", nil, f, "UIPanelCloseButton"); close:SetPoint("TOPRIGHT", -2, -2)
	close:SetScript("OnClick", function() f:Hide() end)
	tinsert(UISpecialFrames, name)
	f:Hide()
	return f
end
ns.uiPopup = function(...) return popup(...) end
ns.coloredName = colored
local function input(parent, width, numeric)
	local e = CreateFrame("EditBox", nil, parent, "InputBoxTemplate")
	e:SetSize(width, 22); e:SetAutoFocus(false)
	if numeric then e:SetNumeric(false) end
	e:SetScript("OnEscapePressed", function(self) self:ClearFocus() end)
	return e
end

-- upload: the log string to paste on the site
local uploadFrame
function ns.ShowUpload()
	local text, n, people = ns.DkpUploadString()
	if not text then return ns.Print("Nothing new to upload.") end
	if not uploadFrame then
		local U = ui()
		uploadFrame = popup("NobodysBusinessUpload", "Upload to the site", 460, 220)
		local help = U.text(uploadFrame, "GameFontHighlightSmall"); help:SetPoint("TOPLEFT", 12, -34); help:SetPoint("RIGHT", -12, 0); help:SetWordWrap(true)
		help:SetText("Press Ctrl+C to copy, then on the site open the raid (or |cffe2b866DKP → Import from the addon|r) and paste. Importing twice is safe: nothing is counted twice.")
		uploadFrame.help2 = U.text(uploadFrame, "GameFontDisableSmall"); uploadFrame.help2:SetPoint("BOTTOMLEFT", 12, 10)
		local box = U.card(uploadFrame); box:SetPoint("TOPLEFT", 12, -66); box:SetPoint("BOTTOMRIGHT", -12, 28)
		local s = CreateFrame("ScrollFrame", nil, box, "UIPanelScrollFrameTemplate"); s:SetPoint("TOPLEFT", 6, -6); s:SetPoint("BOTTOMRIGHT", -26, 6)
		local e = CreateFrame("EditBox", nil, s); e:SetMultiLine(true); e:SetFontObject(ChatFontNormal); e:SetWidth(400); e:SetAutoFocus(false)
		e:SetScript("OnEscapePressed", function() uploadFrame:Hide() end)
		e:SetScript("OnTextChanged", function(self, user) if user then self:SetText(uploadFrame.value); self:HighlightText() end end)
		s:SetScrollChild(e)
		uploadFrame.edit = e
	end
	uploadFrame.value = text
	uploadFrame.edit:SetText(text); uploadFrame.help2:SetText((n > 0 and (n .. " point changes · ") or "") .. (people > 0 and (people .. " players' attendance · ") or "") .. #text .. " characters")
	uploadFrame:Show()
	uploadFrame.edit:SetFocus(); uploadFrame.edit:HighlightText()
end

-- award: points to everyone in the raid (and standby)
local awardFrame
local function showAward()
	if not awardFrame then
		local U = ui()
		awardFrame = popup("NobodysBusinessAward", "Give points to the raid", 340, 150)
		local l1 = U.text(awardFrame, "GameFontHighlightSmall"); l1:SetPoint("TOPLEFT", 14, -40); l1:SetText("Points (negative takes away)")
		awardFrame.amount = input(awardFrame, 80); awardFrame.amount:SetPoint("TOPLEFT", 18, -56)
		local l2 = U.text(awardFrame, "GameFontHighlightSmall"); l2:SetPoint("TOPLEFT", 120, -40); l2:SetText("Reason")
		awardFrame.reason = input(awardFrame, 190); awardFrame.reason:SetPoint("TOPLEFT", 124, -56)
		local go = U.button(awardFrame, "Give to raid + standby", "primary", 200); go:SetPoint("BOTTOMLEFT", 14, 14)
		go:SetScript("OnClick", function()
			local n = tonumber(awardFrame.amount:GetText())
			local why = awardFrame.reason:GetText()
			if not n or n == 0 then return ns.Print("Enter the points.") end
			if why == "" then return ns.Print("Add a reason.") end
			ns.DkpAward("manual", n, { note = why })
			awardFrame:Hide()
		end)
	end
	awardFrame.amount:SetText(""); awardFrame.reason:SetText("")
	awardFrame:Show(); awardFrame.amount:SetFocus()
end

-- standby list
local standbyFrame
local function showStandby()
	local U = ui()
	if not standbyFrame then
		standbyFrame = popup("NobodysBusinessStandby", "Standby", 300, 320)
		local help = U.text(standbyFrame, "GameFontDisableSmall"); help:SetPoint("TOPLEFT", 12, -32); help:SetPoint("RIGHT", -12, 0); help:SetWordWrap(true)
		help:SetText("Get raid points while not in the raid. Players can whisper you !standby (or !standby off).")
		standbyFrame.name = input(standbyFrame, 170); standbyFrame.name:SetPoint("TOPLEFT", 16, -66)
		local add = U.button(standbyFrame, "Add", "normal", 70); add:SetPoint("LEFT", standbyFrame.name, "RIGHT", 8, 0)
		add:SetScript("OnClick", function()
			local n = standbyFrame.name:GetText():match("^%s*(.-)%s*$")
			if n ~= "" then ns.db.dkp.standby[ns.DkpName(n)] = true; standbyFrame.name:SetText(""); standbyFrame:Refresh(); ns.OnDkpChanged() end
		end)
		standbyFrame.rows = {}
		function standbyFrame:Refresh()
			for _, r in ipairs(self.rows) do r:Hide() end
			local list = {}
			for n in pairs(ns.db.dkp.standby) do list[#list + 1] = n end
			table.sort(list)
			for i, n in ipairs(list) do
				local r = self.rows[i]
				if not r then
					r = CreateFrame("Frame", nil, self); r:SetSize(268, 20)
					r.name = U.text(r, "GameFontHighlight"); r.name:SetPoint("LEFT", 4, 0)
					r.x = U.button(r, "Remove", "normal", 64); r.x:SetHeight(18); r.x:SetPoint("RIGHT")
					self.rows[i] = r
				end
				r:SetPoint("TOPLEFT", 16, -96 - (i - 1) * 22)
				r.name:SetText(colored(n))
				r.x:SetScript("OnClick", function() ns.db.dkp.standby[n] = nil; self:Refresh(); ns.OnDkpChanged() end)
				r:SetShown(i <= 9)
			end
		end
	end
	standbyFrame:Refresh(); standbyFrame:Show()
end

-- ---------- the tab ----------
function ns.BuildDkp(parent)
	local U = ui()
	local v = CreateFrame("Frame", nil, parent)
	v.showLog = false

	-- left: raid session + auction
	local left = CreateFrame("Frame", nil, v)
	left:SetPoint("TOPLEFT"); left:SetPoint("BOTTOMLEFT"); left:SetWidth(330)

	local ses = U.card(left); ses:SetPoint("TOPLEFT"); ses:SetPoint("RIGHT"); ses:SetHeight(96)
	local st = U.text(ses, "GameFontNormal"); st:SetPoint("TOPLEFT", 10, -9); st:SetText("Raid"); st:SetTextColor(GOLD[1], GOLD[2], GOLD[3])
	v.status = U.text(ses, "GameFontHighlightSmall"); v.status:SetPoint("TOPLEFT", 10, -28); v.status:SetPoint("RIGHT", -10, 0); v.status:SetWordWrap(true)
	v.start = U.button(ses, "Start raid", "primary", 96); v.start:SetPoint("BOTTOMLEFT", 10, 10)
	v.start:SetScript("OnClick", function() if ns.db.dkp and ns.db.dkp.session and ns.db.dkp.session.active then ns.DkpEndRaid() else ns.DkpStartRaid() end end)
	v.award = U.button(ses, "Give points…", "normal", 100); v.award:SetPoint("LEFT", v.start, "RIGHT", 6, 0); v.award:SetScript("OnClick", showAward)
	v.standby = U.button(ses, "Standby", "normal", 96); v.standby:SetPoint("LEFT", v.award, "RIGHT", 6, 0); v.standby:SetScript("OnClick", showStandby)
	U.tip(v.start, "Start raid / End raid", "Records who's in the raid (and on standby) every minute, for attendance on the site. With DKP: on-time points go to everyone in the raid at the start time (or seen in it during the early window); bosses and time in the raid award automatically; End gives raid-end points.")

	local auc = U.card(left); auc:SetPoint("TOPLEFT", ses, "BOTTOMLEFT", 0, -8); auc:SetPoint("BOTTOMRIGHT")
	local at = U.text(auc, "GameFontNormal"); at:SetPoint("TOPLEFT", 10, -9); at:SetText("Auction"); at:SetTextColor(GOLD[1], GOLD[2], GOLD[3])
	v.aucTitle = at
	v.item = input(auc, 200); v.item:SetPoint("TOPLEFT", 14, -30)
	v.item.hint = U.text(v.item, "GameFontDisable"); v.item.hint:SetPoint("LEFT", 2, 0); v.item.hint:SetText("Shift-click an item here")
	v.item:SetScript("OnTextChanged", function(self) self.hint:SetShown(self:GetText() == "") end)
	v.go = U.button(auc, "Auction", "primary", 90); v.go:SetPoint("LEFT", v.item, "RIGHT", 8, 0)
	v.go:SetScript("OnClick", function()
		if ns.data and ns.LootMode() ~= "dkp" then ns.LootStart(v.item:GetText()) else ns.AuctionStart(v.item:GetText()) end
		v.item:SetText(""); v.item:ClearFocus()
	end)
	v.aucIcon = auc:CreateTexture(nil, "ARTWORK"); v.aucIcon:SetSize(30, 30); v.aucIcon:SetPoint("TOPLEFT", 10, -60)
	v.aucName = U.text(auc, "GameFontHighlight"); v.aucName:SetPoint("TOPLEFT", v.aucIcon, "TOPRIGHT", 8, 0); v.aucName:SetPoint("RIGHT", -10, 0); v.aucName:SetWordWrap(false)
	v.aucInfo = U.text(auc, "GameFontDisableSmall"); v.aucInfo:SetPoint("TOPLEFT", v.aucName, "BOTTOMLEFT", 0, -3); v.aucInfo:SetPoint("RIGHT", -10, 0); v.aucInfo:SetWordWrap(false)
	-- what to do, when nothing is up (wraps to the card's width)
	v.aucHelp = U.text(auc, "GameFontDisableSmall"); v.aucHelp:SetPoint("TOPLEFT", 10, -62); v.aucHelp:SetPoint("RIGHT", -10, 0); v.aucHelp:SetWordWrap(true); v.aucHelp:SetJustifyV("TOP")
	v.bidRows = {}
	v.closeBtn = U.button(auc, "Close now", "normal", 90); v.closeBtn:SetPoint("BOTTOMLEFT", 10, 10)
	v.closeBtn:SetScript("OnClick", function() if ns.data and ns.LootMode() ~= "dkp" then ns.LootClose() else ns.AuctionClose() end end)
	v.cancelBtn = U.button(auc, "Cancel", "normal", 70); v.cancelBtn:SetPoint("LEFT", v.closeBtn, "RIGHT", 6, 0)
	v.cancelBtn:SetScript("OnClick", function() if ns.data and ns.LootMode() ~= "dkp" then ns.LootCancel() else ns.AuctionCancel() end end)
	v.undoWin = U.button(auc, "Undo award", "normal", 96); v.undoWin:SetPoint("LEFT", v.cancelBtn, "RIGHT", 6, 0)
	v.undoWin:SetScript("OnClick", function() local a = ns.auction(); if a and a.event then ns.DkpUndo(a.event); a.event = nil; v:Refresh() end end)

	-- shift-click into the auction box
	hooksecurefunc("ChatEdit_InsertLink", function(link)
		if v.item:HasFocus() and link then v.item:SetText(link) end
	end)

	-- right: standings / log
	local right = U.card(v); right:SetPoint("TOPLEFT", left, "TOPRIGHT", 8, 0); right:SetPoint("BOTTOMRIGHT")
	v.rightTitle = U.text(right, "GameFontNormal"); v.rightTitle:SetPoint("TOPLEFT", 10, -9); v.rightTitle:SetTextColor(GOLD[1], GOLD[2], GOLD[3])
	v.toggle = U.button(right, "Log", "normal", 60); v.toggle:SetHeight(20); v.toggle:SetPoint("TOPRIGHT", -8, -6)
	v.toggle:SetScript("OnClick", function() v.showLog = not v.showLog; v:Refresh() end)
	v.upload = U.button(right, "Upload", "normal", 90); v.upload:SetHeight(20); v.upload:SetPoint("RIGHT", v.toggle, "LEFT", -6, 0)
	v.upload:SetScript("OnClick", ns.ShowUpload)
	U.tip(v.upload, "Upload to the site", "Makes a string of the point changes the site doesn't have yet, to paste on the site's DKP page.")
	v.mine = U.text(right, "GameFontHighlight"); v.mine:SetPoint("TOPLEFT", 10, -30); v.mine:SetPoint("RIGHT", -10, 0)
	v.scroll = U.scrollArea(right); v.scroll:SetPoint("TOPLEFT", 4, -50); v.scroll:SetPoint("BOTTOMRIGHT", -26, 6)
	v.rows = {}
	v.empty = U.text(right, "GameFontDisable", "CENTER"); v.empty:SetPoint("CENTER", v.scroll, "CENTER"); v.empty:SetWidth(240); v.empty:SetWordWrap(true)

	local function row(i)
		local r = v.rows[i]
		if r then return r end
		r = CreateFrame("Button", nil, v.scroll.child); r:SetHeight(20)
		local hl = U.fill(r, "HIGHLIGHT", 1, 1, 1, 0.05); hl:SetAllPoints()
		r.left = U.text(r, "GameFontHighlightSmall"); r.left:SetPoint("LEFT", 6, 0); r.left:SetPoint("RIGHT", -86, 0); r.left:SetWordWrap(false)
		r.right = U.text(r, "GameFontHighlight", "RIGHT"); r.right:SetPoint("RIGHT", -6, 0)
		r.undo = U.button(r, "Undo", "normal", 46); r.undo:SetHeight(16); r.undo:SetPoint("RIGHT", -60, 0)
		v.rows[i] = r
		return r
	end

	local function bidRow(i)
		local r = v.bidRows[i]
		if not r then
			r = CreateFrame("Button", nil, auc); r:SetHeight(18)
			r.l = U.text(r, "GameFontHighlightSmall"); r.l:SetPoint("LEFT", 4, 0); r.l:SetPoint("RIGHT", -80, 0); r.l:SetWordWrap(false)
			r.r = U.text(r, "GameFontHighlightSmall", "RIGHT"); r.r:SetPoint("RIGHT", -4, 0)
			local hl = U.fill(r, "HIGHLIGHT", 1, 1, 1, 0.06); hl:SetAllPoints()
			v.bidRows[i] = r
		end
		r:ClearAllPoints(); r:SetPoint("TOPLEFT", 10, -96 - (i - 1) * 18); r:SetPoint("RIGHT", auc, "RIGHT", -10, 0)
		return r
	end
	-- rolls, soft reserve or council: who rolled or answered, best first; shift-click to give it to someone
	function v:RefreshLoot(runner)
		local mode = ns.LootMode()
		self.aucTitle:SetText("Loot · " .. (ns.LOOT_LABEL[mode] or mode))
		self.go.label:SetText("Hand out")
		local c = ns.lootSession()
		if not c or not c.master then
			self.aucIcon:Hide(); self.aucName:SetText(""); self.aucInfo:SetText("")
			self.aucHelp:SetText(runner and ({ roll = "Shift-click an item into the box, then Hand out. Raiders roll: /roll for main spec, /roll 99 for off spec.",
				softres = "Shift-click an item into the box, then Hand out. Reserved items go to whoever reserved them (they roll if several did); the rest are rolled for.",
				council = "Shift-click an item into the box, then Hand out. Raiders say need, greed or pass; the council votes and you award it." })[mode] or ""
				or "The raid leader hands out loot. You'll get a loot window when an item is up.")
			for _, b in ipairs({ self.closeBtn, self.cancelBtn, self.undoWin }) do b:Hide() end
			return
		end
		self.aucHelp:SetText("")
		local name, _, quality, _, _, _, _, _, _, icon = GetItemInfo(c.item)
		self.aucIcon:SetTexture(icon or (GetItemIcon and GetItemIcon(c.item))); self.aucIcon:Show()
		local qr, qg, qb = 1, 1, 1
		if quality and GetItemQualityColor then qr, qg, qb = GetItemQualityColor(quality) end
		self.aucName:SetText(name or ("Item " .. c.item)); self.aucName:SetTextColor(qr, qg, qb)
		local left = math.max(0, math.ceil(c.ends - GetTime()))
		self.aucInfo:SetText(c.closed and (c.winner and string.format("%s won it", colored(c.winner)) or "Closed, nobody got it")
			or c.answersClosed and "Answers closed: shift-click the player the council picks"
			or string.format("%ds left%s", left, c.restricted and (" · reserved by " .. table.concat(c.reservedList, ", ")) or ""))
		for i, cand in ipairs(ns.LootCandidates()) do
			if i > 6 then break end
			local r = bidRow(i)
			local up = ns.UpgradeText(c.item, cand.name, true)
			r.l:SetText(colored(cand.name) .. (up and ("  " .. up) or ""))
			if c.mode == "council" then r.r:SetText(string.format("%s · %d vote%s", cand.choice == "ms" and "need" or "greed", cand.votes, cand.votes == 1 and "" or "s"))
			else r.r:SetText(string.format("%s %d", cand.ms and (c.restricted and "SR" or "MS") or "OS", cand.roll)) end
			r:SetScript("OnClick", function() if not c.closed and IsShiftKeyDown() then ns.LootAward(cand.name, c.mode == "council" and "council" or string.format("%s %d", cand.ms and "MS" or "OS", cand.roll or 0)) end end)
			U.tip(r, cand.name, "Shift-click to give it to this player now.")
			r:Show()
		end
		self.closeBtn.label:SetText(c.mode == "council" and "Stop answers" or "Close now")
		self.closeBtn:SetShown(not c.closed and not c.answersClosed); self.cancelBtn:SetShown(not c.closed); self.undoWin:Hide()
	end

	function v:Tick()
		self.status:SetText(ns.DkpSessionText())
		local a = ns.auction()
		if a and not a.closed then self.aucInfo:SetText(string.format("%ds left · %s", math.max(0, a.ends - time()), a.static and ("price " .. fmt(a.price)) or ("min " .. fmt(a.min)))) end
	end
	function v:Layout() self:Refresh() end
	function v:Refresh()
		local k = ns.data and ns.data.dkp
		local manager = k and ns.IsDkpManager()
		local runner = ns.data and ns.CanRunRaid()
		local lm = ns.data and ns.LootMode() or "dkp"
		local lootRunner = ns.data and lm ~= "dkp" and ns.CanRunLoot()
		for _, r in ipairs(self.rows) do r:Hide() end
		for _, r in ipairs(self.bidRows) do r:Hide() end
		-- only managers run points and auctions; with DKP off the raid leader runs attendance
		for _, b in ipairs({ self.award, self.standby }) do b:SetEnabled(manager and true or false) end
		self.go:SetEnabled(((lm == "dkp" and manager) or lootRunner) and true or false)
		self.start:SetEnabled(runner and true or false)
		self.upload:SetEnabled((manager or runner or lootRunner) and true or false)
		self.item:SetEnabled(((lm == "dkp" and manager) or lootRunner) and true or false)
		if lm == "dkp" then self.aucTitle:SetText("Auction"); self.go.label:SetText("Auction"); self.aucHelp:SetText("") end
		if not k then
			local s = ns.db.dkp and ns.db.dkp.session or {}
			self.start.label:SetText(s.active and "End raid" or "Start raid")
			local att = ns.AttendanceList()
			self.upload.label:SetText(att and ("Upload (" .. #att.list .. ")") or "Upload")
			self.status:SetText(not ns.data and "Import a raid from the site first." or s.active and ns.DkpSessionText() or (runner and "DKP is off for this raid. Start the raid to record attendance." or "DKP is off. The raid leader records attendance."))
			self.rightTitle:SetText("Standings"); self.mine:SetText(""); self.empty:SetText(""); self.empty:Show()
			if ns.data and lm ~= "dkp" then
				self:RefreshLoot(lootRunner)
				-- the log still shows loot handed out
				local n = 0
				for i = #(ns.db.dkp and ns.db.dkp.log or {}), 1, -1 do
					local e = ns.db.dkp.log[i]
					if e.kind == "loot" then
						n = n + 1; if n > 12 then break end
						local r = row(n)
						r:ClearAllPoints(); r:SetPoint("TOPLEFT", 0, -(n - 1) * 20); r:SetPoint("RIGHT", self.scroll.child, "RIGHT", 0, 0)
						r.left:SetText(ns.DkpDescribe(e)); r.right:SetText(""); r.undo:Hide(); r:Show()
					end
				end
				self.rightTitle:SetText(n > 0 and "Loot handed out" or "Standings"); self.empty:SetShown(n == 0)
				self.scroll.child:SetHeight(n * 20)
				return
			end
			self.aucName:SetText(""); self.aucInfo:SetText(""); self.aucIcon:Hide()
			for _, b in ipairs({ self.closeBtn, self.cancelBtn, self.undoWin }) do b:Hide() end
			return
		end
		local s = ns.db.dkp and ns.db.dkp.session or {}
		self.start.label:SetText(s.active and "End raid" or "Start raid")
		self.standby.label:SetText("Standby (" .. #ns.DkpStandby() .. ")")
		local pending = ns.DkpPending()
		self.upload.label:SetText(pending > 0 and ("Upload (" .. pending .. ")") or "Upload")
		self.upload:SetStyle(pending > 0 and manager and "primary" or "normal")
		self:Tick()
		if not manager then self.status:SetText("DKP managers run the raid's points and auctions. You'll get a bid window when an item is up.") end

		-- auction (DKP raids), or rolls / soft reserve / council
		local a = ns.auction()
		if lm ~= "dkp" then
			self:RefreshLoot(lootRunner)
		elseif a then
			local name, _, quality, _, _, _, _, _, _, icon = GetItemInfo(a.item)
			self.aucIcon:SetTexture(icon or (GetItemIcon and GetItemIcon(a.item))); self.aucIcon:Show()
			local qr, qg, qb = 1, 1, 1
			if quality and GetItemQualityColor then qr, qg, qb = GetItemQualityColor(quality) end
			self.aucName:SetText(name or ("Item " .. a.item)); self.aucName:SetTextColor(qr, qg, qb)
			if a.closed then self.aucInfo:SetText(a.winner and string.format("%s won it for %s", colored(a.winner), fmt(a.paid)) or "Closed, no winner") end
			local bids = ns.AuctionBids()
			for i, b in ipairs(bids) do
				if i > 6 then break end
				local r = self.bidRows[i]
				if not r then
					r = CreateFrame("Button", nil, auc); r:SetHeight(18)
					r.l = U.text(r, "GameFontHighlightSmall"); r.l:SetPoint("LEFT", 4, 0)
					r.r = U.text(r, "GameFontHighlightSmall", "RIGHT"); r.r:SetPoint("RIGHT", -4, 0)
					local hl = U.fill(r, "HIGHLIGHT", 1, 1, 1, 0.06); hl:SetAllPoints()
					self.bidRows[i] = r
				end
				r:ClearAllPoints(); r:SetPoint("TOPLEFT", 10, -96 - (i - 1) * 18); r:SetPoint("RIGHT", auc, "RIGHT", -10, 0)
				local up = ns.UpgradeText(a.item, b.name, true)
				r.l:SetText(colored(b.name) .. (b.os and " |cff999999OS|r" or "") .. (up and ("  " .. up) or ""))
				r.r:SetText(string.format("%s |cff8a8a8a(has %s)|r", a.static and "need" or fmt(b.amount), fmt(ns.DkpBalance(b.name))))
				r:SetScript("OnClick", function() if not a.closed and IsShiftKeyDown() then ns.AuctionClose(b.name) end end)
				U.tip(r, b.name, "Shift-click to award it to this bidder now.")
				r:Show()
			end
			self.closeBtn:SetShown(manager and not a.closed); self.cancelBtn:SetShown(manager and not a.closed); self.undoWin:SetShown(manager and a.closed and a.event ~= nil)
		else
			self.aucIcon:Hide(); self.aucName:SetText(""); self.aucInfo:SetText(manager and "Shift-click an item into the box, then Auction. Raiders bid in the bid window, or by whispering you !bid 50." or "")
			self.closeBtn:Hide(); self.cancelBtn:Hide(); self.undoWin:Hide()
		end

		-- right: my points, then standings or the log
		local me = ns.DkpName(UnitName("player"))
		self.mine:SetText(string.format("Your points: |cffe2b866%s|r", fmt(ns.DkpBalance(me))))
		local n = 0
		if self.showLog then
			self.rightTitle:SetText("Log"); self.toggle.label:SetText("Standings")
			local log = ns.db.dkp and ns.db.dkp.log or {}
			for i = #log, math.max(1, #log - 80), -1 do
				local e = log[i]
				if e.kind ~= "reversal" then
					n = n + 1
					local r = row(n)
					r:ClearAllPoints(); r:SetPoint("TOPLEFT", 0, -(n - 1) * 20); r:SetPoint("RIGHT", self.scroll.child, "RIGHT", 0, 0)
					r.left:SetText((e.undone and "|cff777777" or "") .. date("%H:%M ", e.at) .. ns.DkpDescribe(e) .. (e.remote and (" · " .. e.remote) or "") .. (e.undone and " (undone)|r" or ""))
					r.right:SetText(k.synced[e.uid] and "|cff4fd46bon site|r" or "")
					r.undo:SetShown(manager and not e.undone and not k.synced[e.uid])
					r.undo:SetScript("OnClick", function() ns.DkpUndo(e) end)
					r:Show()
				end
			end
			self.empty:SetText("No point changes yet."); self.empty:SetShown(n == 0)
		else
			self.rightTitle:SetText(k.viewAll and "Standings" or "Your points"); self.toggle.label:SetText("Log")
			local list = {}
			for _, acc in ipairs(k.accounts) do list[#list + 1] = { name = acc.name, bal = ns.DkpBalance(acc.name) } end
			table.sort(list, function(x, y) return x.bal > y.bal end)
			for _, it in ipairs(list) do
				n = n + 1
				local r = row(n)
				r:ClearAllPoints(); r:SetPoint("TOPLEFT", 0, -(n - 1) * 20); r:SetPoint("RIGHT", self.scroll.child, "RIGHT", 0, 0)
				r.left:SetText(n .. ".  " .. colored(it.name)); r.right:SetText(fmt(it.bal)); r.undo:Hide()
				r:Show()
			end
			self.empty:SetText(k.viewAll and "No balances yet." or "The site shows each member only their own points."); self.empty:SetShown(n <= (k.viewAll and 0 or 1))
		end
		self.toggle:SetShown(k.viewAll and true or false)
		self.scroll.child:SetHeight(n * 20)
	end
	return v
end

-- ---------- upgrades from the sims ----------
-- "+1.4% DPS · BiS #2" for a player and item, if the data has it (you only have others' if the site lets you see them)
function ns.UpgradeText(itemID, gameName, short)
	if not itemID or not ns.UpgradeFor then return nil end
	local row = ns.UpgradeFor(itemID, ns.DkpName and ns.DkpName(gameName) or gameName) or ns.UpgradeFor(itemID, gameName)
	if not row then return nil end
	local parts = {}
	if row.already then parts[#parts + 1] = "|cff8a8a8aalready wearing|r"
	elseif row.simmed then
		local pct = row.pct or 0
		local col = pct >= 1 and "5fcf8a" or pct > 0 and "c8d47a" or "8a8a8a"
		parts[#parts + 1] = string.format("|cff%s%s%.1f%%%s|r", col, pct > 0 and "+" or "", pct, short and "" or (" " .. (row.metric == "tps" and "TPS" or "DPS")))
	end
	if row.rank then parts[#parts + 1] = "|cffe2b866BiS" .. (row.rank > 1 and (" #" .. row.rank) or "") .. "|r" end
	return #parts > 0 and table.concat(parts, " · ") or nil
end

-- ---------- the bid window (every raider with the addon) ----------
local bid
local current -- { id, from, item, ends (GetTime), min, mode, price, lead }
local function buildBid()
	local U = ui()
	bid = popup("NobodysBusinessBid", "Loot up for bids", 300, 184)
	bid:SetPoint("CENTER", 0, 180)
	bid.icon = bid:CreateTexture(nil, "ARTWORK"); bid.icon:SetSize(36, 36); bid.icon:SetPoint("TOPLEFT", 12, -34)
	bid.name = U.text(bid, "GameFontHighlight"); bid.name:SetPoint("TOPLEFT", bid.icon, "TOPRIGHT", 8, -2); bid.name:SetPoint("RIGHT", -12, 0); bid.name:SetWordWrap(false)
	bid.info = U.text(bid, "GameFontDisableSmall"); bid.info:SetPoint("TOPLEFT", bid.name, "BOTTOMLEFT", 0, -4); bid.info:SetPoint("RIGHT", -12, 0)
	bid.upgrade = U.text(bid, "GameFontHighlightSmall"); bid.upgrade:SetPoint("TOPLEFT", bid.info, "BOTTOMLEFT", 0, -3); bid.upgrade:SetPoint("RIGHT", -12, 0)
	bid.bar = CreateFrame("StatusBar", nil, bid); bid.bar:SetStatusBarTexture("Interface\\Buttons\\WHITE8x8"); bid.bar:SetStatusBarColor(GOLD[1], GOLD[2], GOLD[3])
	bid.bar:SetPoint("TOPLEFT", 12, -92); bid.bar:SetPoint("RIGHT", -12, 0); bid.bar:SetHeight(4)
	U.fill(bid.bar, "BACKGROUND", 0.2, 0.2, 0.24, 1):SetAllPoints()
	bid.amount = input(bid, 70); bid.amount:SetPoint("TOPLEFT", 16, -106)
	bid.ms = U.button(bid, "Bid", "primary", 64); bid.ms:SetPoint("LEFT", bid.amount, "RIGHT", 8, 0)
	bid.os = U.button(bid, "Off-spec", "normal", 72); bid.os:SetPoint("LEFT", bid.ms, "RIGHT", 6, 0)
	bid.pass = U.button(bid, "Pass", "normal", 52); bid.pass:SetPoint("LEFT", bid.os, "RIGHT", 6, 0)
	bid.msg = U.text(bid, "GameFontHighlightSmall"); bid.msg:SetPoint("BOTTOMLEFT", 12, 12); bid.msg:SetPoint("RIGHT", -12, 0)
	local function go(os)
		if not current then return end
		local amount = current.mode == "static" and "need" or tonumber(bid.amount:GetText())
		if not amount then bid.msg:SetText("|cffd95954Enter your bid.|r"); return end
		if amount == "need" then amount = current.price end
		ns.SendBid(current.id, current.from, amount, os)
		bid.msg:SetText("Sending…")
	end
	bid.ms:SetScript("OnClick", function() go(false) end)
	bid.os:SetScript("OnClick", function() go(true) end)
	bid.pass:SetScript("OnClick", function() if current then ns.SendBid(current.id, current.from, "pass", false) end bid:Hide() end)
	bid.amount:SetScript("OnEnterPressed", function() go(false) end)
	bid:SetScript("OnUpdate", function()
		if not current then return end
		local left = current.ends - GetTime()
		bid.bar:SetMinMaxValues(0, current.total); bid.bar:SetValue(math.max(0, left))
		if left < -3 and not current.done then bid:Hide() end
	end)
end
function ns.RefreshBidWindow()
	if not bid or not current then return end
	local mine = fmt(ns.DkpBalance(ns.DkpName(UnitName("player"))))
	local parts = { current.mode == "static" and ("Price " .. fmt(current.price)) or ("Min " .. fmt(current.min)), "you have " .. mine }
	if current.lead then parts[#parts + 1] = "leading " .. current.lead end
	bid.info:SetText(table.concat(parts, " · "))
	local up = ns.UpgradeText(current.item, UnitName("player"))
	bid.upgrade:SetText(up and ("For you: " .. up) or (ns.data and ns.data.byItem[current.item] and "|cff8a8a8aNot simmed as an upgrade for you|r" or ""))
end
function ns.OnAuctionMessage(cmd, sender, a1, a2, a3, a4, a5, a6)
	if cmd == "A" then
		if not bid then buildBid() end
		local itemID = tonumber(a2)
		current = { id = a1, from = sender, item = itemID, ends = GetTime() + (tonumber(a3) or 30), total = tonumber(a3) or 30, min = tonumber(a4) or 0, mode = a5, price = tonumber(a6) or 0 }
		local name, link, quality, _, _, _, _, _, _, icon = GetItemInfo(itemID)
		bid.icon:SetTexture(icon or (GetItemIcon and GetItemIcon(itemID)))
		local qr, qg, qb = 1, 1, 1
		if quality and GetItemQualityColor then qr, qg, qb = GetItemQualityColor(quality) end
		bid.name:SetText(name or ("Item " .. itemID)); bid.name:SetTextColor(qr, qg, qb)
		local static = a5 == "static"
		bid.amount:SetShown(not static); bid.ms.label:SetText(static and "Need" or "Bid"); bid.os.label:SetText(static and "Need (OS)" or "Off-spec")
		bid.amount:SetText(static and "" or tostring(current.min))
		bid.msg:SetText("From " .. sender .. ". You can also whisper them !bid <points>.")
		ns.RefreshBidWindow()
		bid:Show()
		if PlaySound and SOUNDKIT then PlaySound(SOUNDKIT.RAID_WARNING or 8959) end
	elseif current and a1 == current.id then
		if cmd == "T" then current.ends = GetTime() + (tonumber(a2) or 0)
		elseif cmd == "H" then current.lead = a2 .. (a3 == "1" and " (OS)" or ""); ns.RefreshBidWindow()
		elseif cmd == "R" then bid.msg:SetText((a2 == "1" and "|cff4fd46b" or "|cffd95954") .. (a3 or "") .. "|r")
		elseif cmd == "W" then current.done = true; bid.msg:SetText(string.format("|cffe2b866%s won it for %s.|r", a2 or "?", a3 or "?")); C_Timer.After(4, function() if current and current.done then bid:Hide() end end)
		elseif cmd == "X" then current.done = true; bid:Hide() end
	end
end
