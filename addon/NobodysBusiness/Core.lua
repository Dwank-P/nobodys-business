-- Nobody's Business: imported raid data, group management and item tooltips
local ADDON, ns = ...
local GetItemInfo = GetItemInfo or (C_Item and C_Item.GetItemInfo)
ns.name = "Nobody's Business"
ns.GOLD = { 0.886, 0.722, 0.4 }  -- the site's accent colour
ns.GOLD_HEX = "ffe2b866"

local DEFAULTS = {
	text = nil,           -- the last imported string (decoded again at login)
	frame = nil,          -- { point, x, y, w, h }
	minimap = { angle = 200, hide = false },
	team = 1,
	inviteAs = "auto",    -- auto | dash | space | first
	tooltip = true,
	tooltipScope = "all", -- all | group (only players in my current group, e.g. when several teams raid)
	lootPanel = 4,        -- loot panel: lowest quality to list (2 uncommon .. 5 legendary), 0 = off
}

-- ---------- small helpers ----------
local function copyDefaults(src, dst)
	for k, v in pairs(src) do
		if type(v) == "table" then dst[k] = type(dst[k]) == "table" and dst[k] or {}; copyDefaults(v, dst[k])
		elseif dst[k] == nil then dst[k] = v end
	end
	return dst
end

function ns.Print(msg) DEFAULT_CHAT_FRAME:AddMessage("|c" .. ns.GOLD_HEX .. "Nobody's Business:|r " .. tostring(msg)) end

-- names compared without case, spaces or dashes ("Mira Ashford" = "Mira-Ashford" = "miraashford")
local function norm(s) return (s or ""):lower():gsub("[%s%-]", "") end
ns.norm = norm

function ns.ClassColor(classID)
	local file = classID and classID > 0 and GetClassInfo and select(2, GetClassInfo(classID))
	local c = file and (CUSTOM_CLASS_COLORS or RAID_CLASS_COLORS)[file]
	if c then return c.r, c.g, c.b, file end
	return 0.8, 0.8, 0.8, nil
end
function ns.ColorName(p)
	local r, g, b = ns.ClassColor(p.classID)
	return string.format("|cff%02x%02x%02x%s|r", math.floor(r * 255 + 0.5), math.floor(g * 255 + 0.5), math.floor(b * 255 + 0.5), p.name)
end

function ns.Ago(ts)
	local d = time() - (ts or 0)
	if d < 90 then return "just now" end
	if d < 5400 then return math.floor(d / 60 + 0.5) .. " min ago" end
	if d < 129600 then return math.floor(d / 3600 + 0.5) .. " h ago" end
	return math.floor(d / 86400 + 0.5) .. " days ago"
end

-- ---------- data ----------
function ns.Import(text, quiet, fromSync)
	local data, err = ns.Decode(text)
	if not data then return nil, err end
	ns.data = data
	ns.SaveText()
	if (ns.db.team or 1) > data.teams then ns.db.team = 1 end
	ns.RefreshGuild()
	if ns.DkpCleanLog then ns.DkpCleanLog() end
	if not quiet then
		ns.Print(string.format("Imported %s: %d players, %d items with upgrades.", data.title, #data.players, #data.items))
	end
	-- a raid leader's or manager's import is shared with the guild straight away (each raider then asks for their own upgrades)
	if not quiet and not fromSync and ns.SyncSend and ns.CanShare and ns.CanShare() then
		ns.SyncSend("P", data.publicText, "GUILD")
		ns.sync.lastPublicSeen = data.exported
		if data.privateText and data.dkp and data.dkp.viewAll then
			if data.dkp.open then ns.SyncSend("V", data.privateText, "GUILD") end
		end
	elseif not quiet and ns.SyncHello then ns.SyncHello() end
	if ns.OnDataChanged then ns.OnDataChanged() end
	return data
end
-- what's kept between sessions: the public part, balances, and the upgrades I may see
function ns.SaveText()
	local d = ns.data
	if not d then return end
	ns.db.text = d.publicText .. ((d.privateText or d.simsText) and ('"' .. (d.privateText or "")) or "") .. (d.simsText and ('"' .. d.simsText) or "")
end
function ns.ImportSynced(text, sender)
	local d = ns.Import(text, true, true)
	if d then
		ns.sync.from, ns.sync.at = sender, time()
		ns.Print(string.format("Got %s from %s.", d.title, sender))
		if d.dkp and not ns.CanSeeAllPoints() then ns.AskMyBalance() end
	end
end

-- ---------- the in-game calendar ----------
-- Adding an event needs a click each time (the game requires it), so the Import tab lists upcoming raids with Add.
function ns.CalendarAvailable()
	return C_Calendar and C_Calendar.CreatePlayerEvent and C_Calendar.AddEvent and C_DateAndTime and C_DateAndTime.GetCurrentCalendarTime and true or false
end
-- the calendar uses server time: work out the difference from this computer's clock (to the nearest 15 minutes)
local function serverOffset()
	local c = C_DateAndTime.GetCurrentCalendarTime()
	local srv = time({ year = c.year, month = c.month, day = c.monthDay, hour = c.hour, min = c.minute, sec = 0 })
	return math.floor((srv - time()) / 900 + 0.5) * 900
end
function ns.CalendarState(u)
	local saved = ns.db.calendar and ns.db.calendar[u.id]
	if not saved then return "new" end
	return saved == u.starts and "added" or "moved"
end
function ns.AddRaidToCalendar(u)
	if not ns.CalendarAvailable() then return ns.Print("The in-game calendar isn't available here.") end
	if C_Calendar.CanAddEvent and not C_Calendar.CanAddEvent() then return ns.Print("The calendar won't take new events right now.") end
	local t = date("*t", u.starts + serverOffset())
	C_Calendar.CreatePlayerEvent()
	C_Calendar.EventSetTitle(u.title:sub(1, 31))
	C_Calendar.EventSetDescription(((u.instance ~= "" and (u.instance .. ". ") or "") .. "From " .. ((GetGuildInfo and GetGuildInfo("player")) or "the raid site") .. "."):sub(1, 255))
	if C_Calendar.EventSetType then C_Calendar.EventSetType((Enum and Enum.CalendarEventType and Enum.CalendarEventType.Raid) or 0) end
	C_Calendar.EventSetDate(t.month, t.day, t.year)
	C_Calendar.EventSetTime(t.hour, t.min)
	C_Calendar.AddEvent()
	ns.db.calendar = ns.db.calendar or {}
	ns.db.calendar[u.id] = u.starts
	ns.Print(string.format("Added %s on %s to your calendar.", u.title, date("%a %d %b %H:%M", u.starts)))
end

-- whispers a player the gear problems the site found (raid leaders, from the Roster tab)
function ns.WhisperIssues(p)
	if not p or not p.issues or #p.issues == 0 then return end
	local to = ns.InviteName and ns.InviteName(p) or p.name
	SendChatMessage("[Gear check] Before the raid, please sort out: " .. table.concat(p.issues, "; "):sub(1, 200), "WHISPER", nil, to)
	ns.Print("Whispered " .. p.name .. " their gear check.")
end

-- players of a team in the roster, and the bench
function ns.TeamPlayers(team)
	local out = {}
	if not ns.data then return out end
	for _, p in ipairs(ns.data.players) do
		if p.roster and (p.team == team or (ns.data.teams <= 1 and p.team == 0)) then out[#out + 1] = p end
	end
	return out
end
function ns.Bench()
	local out = {}
	if not ns.data then return out end
	for _, p in ipairs(ns.data.players) do if not p.roster then out[#out + 1] = p end end
	return out
end

-- ---------- guild roster: who's online, and how the game spells their name ----------
ns.guild = {}
function ns.RefreshGuild()
	if C_GuildInfo and C_GuildInfo.GuildRoster then C_GuildInfo.GuildRoster() elseif GuildRoster then GuildRoster() end
end
local function readGuild()
	wipe(ns.guild)
	if not IsInGuild or not IsInGuild() then return end
	for i = 1, (GetNumGuildMembers() or 0) do
		local name, _, _, _, _, _, _, _, online = GetGuildRosterInfo(i)
		if name then
			local plain = Ambiguate and Ambiguate(name, "none") or name
			ns.guild[norm(plain)] = { name = plain, online = online }
		end
	end
end

-- the in-game name to invite or find someone by
function ns.InviteName(p)
	local g = ns.guild[norm(p.full)] or ns.guild[norm(p.name)]
	local mode = ns.db.inviteAs
	if mode == "auto" and g then return g.name end
	if p.surname == "" or mode == "first" then return p.name end
	if mode == "space" then return p.name .. " " .. p.surname end
	return p.name .. "-" .. p.surname -- "dash", and "auto" with nobody to copy from
end
function ns.GuildInfo(p) return ns.guild[norm(p.full)] or ns.guild[norm(p.name)] end

-- ---------- the current group ----------
-- name key -> { unit, index (raid), subgroup, rank, online }
function ns.GroupMembers()
	local out = {}
	if IsInRaid() then
		for i = 1, GetNumGroupMembers() do
			local name, rank, subgroup, _, _, _, _, online = GetRaidRosterInfo(i)
			if name then
				local plain = Ambiguate and Ambiguate(name, "none") or name
				out[norm(plain)] = { unit = "raid" .. i, index = i, subgroup = subgroup, rank = rank, online = online, name = plain }
			end
		end
	else
		local function add(unit)
			local n, realm = UnitName(unit)
			if n then
				if realm and realm ~= "" then n = n .. "-" .. realm end
				out[norm(n)] = { unit = unit, subgroup = 1, online = UnitIsConnected(unit), name = n,
					rank = UnitIsGroupLeader(unit) and 2 or 0 }
			end
		end
		add("player")
		for i = 1, 4 do add("party" .. i) end
	end
	return out
end
-- the group entry for a player from the export, if they're in the group
function ns.FindInGroup(members, p)
	return members[norm(p.full)] or members[norm(p.name)] or members[norm(p.name .. p.surname)]
end
function ns.IsMe(p)
	local me = UnitName("player")
	return me and (norm(me) == norm(p.full) or norm(me) == norm(p.name))
end
function ns.CanManage()
	if IsInRaid() then return UnitIsGroupLeader("player") or UnitIsGroupAssistant("player") end
	return not IsInGroup() or UnitIsGroupLeader("player")
end

-- ---------- invites ----------
local Invite = (C_PartyInfo and C_PartyInfo.InviteUnit) or InviteUnit
local ConvertToRaidFn = (C_PartyInfo and C_PartyInfo.ConvertToRaid) or ConvertToRaid
local queue, invited = {}, {}

local function pump()
	if #queue == 0 then return end
	if IsInGroup() and not IsInRaid() then
		if UnitIsGroupLeader("player") and GetNumGroupMembers() >= 2 then ConvertToRaidFn() end
		-- a party holds 5: invite only as many as fit until it's a raid
		local room = 5 - GetNumGroupMembers() - ns.PendingCount()
		for _ = 1, math.max(room, 0) do
			local n = table.remove(queue, 1); if not n then break end
			Invite(n); invited[n] = GetTime()
		end
		return
	end
	if not IsInGroup() then
		for _ = 1, 4 do
			local n = table.remove(queue, 1); if not n then break end
			Invite(n); invited[n] = GetTime()
		end
		return
	end
	-- in a raid: everyone else, a little apart so the server keeps up
	local function step()
		local n = table.remove(queue, 1)
		if not n then return end
		Invite(n); invited[n] = GetTime()
		C_Timer.After(0.15, step)
	end
	step()
end
function ns.PendingCount()
	local n, now = 0, GetTime()
	for _, t in pairs(invited) do if now - t < 60 then n = n + 1 end end
	return n
end

-- invites the team's roster who aren't in the group; returns counts for the message
function ns.InviteTeam(team)
	if not ns.CanManage() then return ns.Print("You need to be the group leader (or a raid assist) to invite.") end
	wipe(queue)
	local members = ns.GroupMembers()
	local sent, offline, here = 0, {}, 0
	for _, p in ipairs(ns.TeamPlayers(team)) do
		if ns.FindInGroup(members, p) then here = here + 1
		elseif ns.IsMe(p) then here = here + 1
		else
			local g = ns.GuildInfo(p)
			if g and not g.online then offline[#offline + 1] = ns.ColorName(p)
			else queue[#queue + 1] = ns.InviteName(p); sent = sent + 1 end
		end
	end
	pump()
	local msg = string.format("Inviting %d (%d already in the group).", sent, here)
	if #offline > 0 then msg = msg .. " Offline: " .. table.concat(offline, ", ") end
	ns.Print(msg)
end

-- ---------- arranging raid groups ----------
-- Plans ONE move toward the wanted groups. members: list of { index, subgroup, want (nil = not in the plan) }.
-- Returns "set", index, group  |  "swap", index1, index2  |  nil when nothing more can be done.
function ns.PlanMove(members, maxGroup)
	local count = {}
	for g = 1, 8 do count[g] = 0 end
	for _, m in ipairs(members) do count[m.subgroup] = (count[m.subgroup] or 0) + 1 end
	for _, m in ipairs(members) do
		if m.want and m.subgroup ~= m.want then
			if count[m.want] < 5 then return "set", m.index, m.want end
			-- the group is full: swap with someone there who shouldn't be (prefer one who belongs where m is now)
			local best
			for _, o in ipairs(members) do
				if o.subgroup == m.want and o.want ~= m.want then
					if o.want == m.subgroup then return "swap", m.index, o.index end
					best = best or o
				end
			end
			if best then return "swap", m.index, best.index end
		end
	end
	return nil
end

local arranging, passes = nil, 0
local function arrangeStep()
	if not arranging or not IsInRaid() then arranging = nil; return end
	local list = {}
	local raid = ns.GroupMembers()
	local want = {}
	for _, p in ipairs(ns.TeamPlayers(arranging)) do
		local m = ns.FindInGroup(raid, p)
		if m and p.raidGroup > 0 then want[m.index] = p.raidGroup end
	end
	for _, m in pairs(raid) do list[#list + 1] = { index = m.index, subgroup = m.subgroup, want = want[m.index] } end
	table.sort(list, function(a, b) return a.index < b.index end)
	local what, a, b = ns.PlanMove(list, 8)
	passes = passes + 1
	if not what or passes > 60 then
		ns.Print(what and "Stopped arranging: groups keep changing." or "Groups arranged.")
		arranging = nil
		return
	end
	if what == "set" then SetRaidSubgroup(a, b) else SwapRaidSubgroup(a, b) end
	-- wait for the roster update (or a moment) before the next move
	C_Timer.After(0.35, function() if arranging then arrangeStep() end end)
end
function ns.ArrangeGroups(team)
	if not IsInRaid() then return ns.Print("Form the raid first (Invite team), then arrange the groups.") end
	if not ns.CanManage() then return ns.Print("You need to be the raid leader or an assist to move people.") end
	if InCombatLockdown() then return ns.Print("Can't move people in combat.") end
	arranging, passes = team, 0
	arrangeStep()
end

function ns.PromoteAssists(team)
	if not IsInRaid() or not UnitIsGroupLeader("player") then return ns.Print("Only the raid leader can promote assists.") end
	local raid, n = ns.GroupMembers(), 0
	for _, p in ipairs(ns.TeamPlayers(team)) do
		local m = ns.FindInGroup(raid, p)
		if m and p.assist and m.rank == 0 then PromoteToAssistant(m.unit); n = n + 1 end
	end
	ns.Print(n > 0 and ("Promoted " .. n .. " to assist.") or "Everyone marked as assist already is one (or isn't here yet).")
end
function ns.PassLead(p)
	local m = ns.FindInGroup(ns.GroupMembers(), p)
	if not m then return ns.Print(p.full .. " isn't in the group.") end
	if not UnitIsGroupLeader("player") then return ns.Print("You aren't the leader.") end
	PromoteToLeader(m.unit)
end

-- ---------- item tooltips ----------
-- an item's name if the game has it to hand (tier token rows name the piece)
local function pieceName(id)
	local name = id and GetItemInfo(id)
	return name
end
local function addTooltip(tt, itemID)
	if not ns.db or not ns.db.tooltip or not ns.data or not itemID then return end
	if tt.nbItem == itemID and tt.nbShown then return end
	-- soft reserve raids: who reserved it (a tier token counts its pieces), shown even without upgrade results
	local res = ns.data.lootMode == "softres" and ns.ReservesFor and ns.ReservesFor(itemID) or {}
	local it = ns.data.byItem[itemID]
	if (not it or #it.results == 0) and #res == 0 then return end
	if not it or #it.results == 0 then
		tt.nbItem, tt.nbShown = itemID, true
		tt:AddLine(" ")
		tt:AddLine(ns.name .. " · " .. ns.data.title, ns.GOLD[1], ns.GOLD[2], ns.GOLD[3])
		local names = {}
		for _, r in ipairs(res) do names[#names + 1] = ns.ColorName(r.player) .. (r.via and pieceName(r.via) and ("|cff999999 (" .. pieceName(r.via) .. ")|r") or "") end
		tt:AddLine("  Soft reserved: " .. table.concat(names, ", "), 1, 1, 1, true)
		tt:Show()
		return
	end
	-- only players in my current group, if set (and I'm in one)
	local results = it.results
	if ns.db.tooltipScope == "group" and IsInGroup() then
		local here = {}
		for _, m in pairs(ns.GroupMembers()) do here[(m.name or ""):lower()] = true end
		here[(UnitName("player") or ""):lower()] = true
		results = {}
		for _, r in ipairs(it.results) do
			local p = r.player
			local first = (p.full or p.name or ""):match("^[^%s%-]+") or ""
			if here[(p.name or ""):lower()] or here[first:lower()] or here[(p.full or ""):lower()] then results[#results + 1] = r end
		end
		if #results == 0 then return end
	end
	tt.nbItem, tt.nbShown = itemID, true
	tt:AddLine(" ")
	tt:AddLine(ns.name .. " · " .. ns.data.title .. (results ~= it.results and " · your group" or ""), ns.GOLD[1], ns.GOLD[2], ns.GOLD[3])
	if #res > 0 then
		local names = {}
		for _, r in ipairs(res) do names[#names + 1] = ns.ColorName(r.player) .. (r.via and pieceName(r.via) and ("|cff999999 (" .. pieceName(r.via) .. ")|r") or "") end
		tt:AddLine("  Soft reserved: " .. table.concat(names, ", "), 1, 1, 1, true)
	end
	for i, r in ipairs(results) do
		if i > 8 then tt:AddLine(string.format("  …and %d more", #results - 8), 0.6, 0.6, 0.6); break end
		local left = "  " .. ns.ColorName(r.player) .. (r.rank and ("  |cff999999BiS #" .. r.rank .. "|r") or "") .. (r.via and pieceName(r.via) and ("|cff999999 · " .. pieceName(r.via) .. "|r") or "")
		local right, cr, cg, cb
		if r.already then right, cr, cg, cb = "has it", 0.6, 0.6, 0.6
		elseif r.pct then
			right = string.format("%+.1f%% %s", r.pct, r.metric)
			if r.pct > 0.05 then cr, cg, cb = 0.31, 0.83, 0.42 elseif r.pct < -0.05 then cr, cg, cb = 0.85, 0.35, 0.33 else cr, cg, cb = 0.7, 0.7, 0.7 end
		else right, cr, cg, cb = "BiS only", 0.7, 0.7, 0.7 end
		tt:AddDoubleLine(left, right, 1, 1, 1, cr, cg, cb)
	end
	tt:Show()
end
ns._addTooltip = addTooltip
local function idFromLink(link) return link and tonumber(link:match("item:(%d+)")) end
local function hookTooltips()
	if TooltipDataProcessor and TooltipDataProcessor.AddTooltipPostCall and Enum and Enum.TooltipDataType then
		TooltipDataProcessor.AddTooltipPostCall(Enum.TooltipDataType.Item, function(tt, data)
			if tt == GameTooltip or tt == ItemRefTooltip or tt == ShoppingTooltip1 then addTooltip(tt, data and data.id) end
		end)
	else
		for _, tt in ipairs({ GameTooltip, ItemRefTooltip }) do
			tt:HookScript("OnTooltipSetItem", function(self) local _, link = self:GetItem(); addTooltip(self, idFromLink(link)) end)
		end
	end
	for _, tt in ipairs({ GameTooltip, ItemRefTooltip }) do
		tt:HookScript("OnTooltipCleared", function(self) self.nbShown = nil end)
	end
end

-- ---------- events ----------
local ev = CreateFrame("Frame")
ev:RegisterEvent("ADDON_LOADED")
ev:RegisterEvent("PLAYER_LOGIN")
ev:RegisterEvent("GROUP_ROSTER_UPDATE")
ev:RegisterEvent("GUILD_ROSTER_UPDATE")
ev:RegisterEvent("GET_ITEM_INFO_RECEIVED")
ev:SetScript("OnEvent", function(_, event, arg1)
	if event == "ADDON_LOADED" and arg1 == ADDON then
		NobodysBusinessDB = copyDefaults(DEFAULTS, NobodysBusinessDB or {})
		ns.db = NobodysBusinessDB
	elseif event == "PLAYER_LOGIN" then
		if ns.db.text then
			local ok = ns.Import(ns.db.text, true)
			if not ok then ns.db.text = nil end
		end
		hookTooltips()
		ns.CreateMinimapButton()
		ns.RefreshGuild()
	elseif event == "GROUP_ROSTER_UPDATE" then
		-- drop finished invites, then carry on with any queue
		for n, t in pairs(invited) do if GetTime() - t > 60 then invited[n] = nil end end
		local members = ns.GroupMembers()
		for n in pairs(invited) do if members[norm(n)] then invited[n] = nil end end
		pump()
		if ns.OnGroupChanged then ns.OnGroupChanged() end
	elseif event == "GUILD_ROSTER_UPDATE" then
		readGuild()
		if ns.OnGroupChanged then ns.OnGroupChanged() end
	elseif event == "GET_ITEM_INFO_RECEIVED" then
		if ns.OnItemInfo then ns.OnItemInfo(arg1) end
	end
end)

-- ---------- slash command ----------
SLASH_NOBODYSBUSINESS1 = "/nb"
SLASH_NOBODYSBUSINESS2 = "/nobody"
SlashCmdList.NOBODYSBUSINESS = function(msg)
	msg = (msg or ""):lower():match("^%s*(.-)%s*$")
	if msg == "import" then ns.Toggle("import", true)
	elseif msg == "upgrades" or msg == "loot" then ns.Toggle("upgrades", true)
	elseif msg == "invite" then if ns.data then ns.InviteTeam(ns.db.team) else ns.Print("Import a raid first: /nb import") end
	elseif msg == "arrange" then if ns.data then ns.ArrangeGroups(ns.db.team) end
	elseif msg == "reset" then ns.ResetFrame()
	elseif msg == "minimap" then ns.db.minimap.hide = not ns.db.minimap.hide; ns.UpdateMinimapButton()
	else ns.Toggle() end
end
