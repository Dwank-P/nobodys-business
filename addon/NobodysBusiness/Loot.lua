-- Loot that isn't DKP: rolls (main spec over off spec), soft reserve then rolls, and loot council.
-- The raid's rules come from the site (ns.data.lootMode). Whoever hands out loot (a raid leader, assist or DKP
-- manager) shift-clicks an item into the Loot box; raiders get a loot window. Wins go into the log for the site.
--
-- Messages (prefix NBLOOT):
--   O|id|item|mode|seconds|names   loot open (to the raid). names: who reserved it (soft reserve), comma separated
--   N|id|choice                    a council answer from a raider (whisper to the loot master): ms | os | pass
--   U|id|list                      council: candidates for council members (whisper): name:choice:votes;...
--   V|id|candidate                 council: a vote (whisper to the loot master)
--   C|id|winner                    closed (to the raid); winner may be empty
local ADDON, ns = ...
-- newer game clients moved these into C_Item
local GetItemInfo = GetItemInfo or (C_Item and C_Item.GetItemInfo)
local GetItemIcon = GetItemIcon or (C_Item and C_Item.GetItemIconByID)
local GetItemQualityColor = GetItemQualityColor or (C_Item and C_Item.GetItemQualityColor)
local PREFIX = "NBLOOT"
local norm = function(s) return (s or ""):lower():gsub("[%s%-]", "") end
local first = function(s) return (s or ""):match("^[^%s%-]+") or s end

local cur -- the loot being handed out: { id, item, mode, ends, total, master, reserved = { norm -> name }, rolls = {}, answers = {}, votes = {}, closed, winner, mine }
ns.lootSession = function() return cur end

local function send(msg, target)
	if not C_ChatInfo then return end
	if target then C_ChatInfo.SendAddonMessage(PREFIX, msg, "WHISPER", target)
	elseif IsInRaid() then C_ChatInfo.SendAddonMessage(PREFIX, msg, "RAID")
	elseif IsInGroup() then C_ChatInfo.SendAddonMessage(PREFIX, msg, "PARTY") end
end
local function chat(msg, warn)
	local ch = IsInRaid() and ((warn and (UnitIsGroupLeader("player") or UnitIsGroupAssistant("player"))) and "RAID_WARNING" or "RAID") or (IsInGroup() and "PARTY") or nil
	if ch then SendChatMessage(msg, ch) else ns.Print(msg) end
end
local function changed() if ns.OnLootChanged then ns.OnLootChanged() end end
local function itemLink(id) local _, link = GetItemInfo(id); return link or ("item " .. id) end
local LABEL = { roll = "rolls", softres = "soft reserve", council = "loot council", dkp = "DKP" }

function ns.LootMode() return (ns.data and ns.data.lootMode) or "roll" end
-- who hands out loot: DKP managers, raid leaders and assists, and anyone the site trusts with raid data
function ns.CanRunLoot()
	if ns.IsDkpManager and ns.IsDkpManager() then return true end
	if ns.CanShare and ns.CanShare() then return true end
	return IsInRaid() and (UnitIsGroupLeader("player") or UnitIsGroupAssistant("player")) or false
end
function ns.IsCouncil(name)
	local c = ns.data and ns.data.council
	if not c then return false end
	name = name or UnitName("player")
	local site = ns.DkpName and ns.DkpName(name) or name
	return c[norm(site)] or c[norm(name)] or c[(first(name) or ""):lower()] or false
end
-- who reserved an item, by in-game first name
-- (shown: the same names for chat, with the piece each reserved when the item is a tier token)
local function reservedBy(itemID)
	local out, list, shown = {}, {}, {}
	for _, r in ipairs(ns.ReservesFor and ns.ReservesFor(itemID) or {}) do
		local p = r.player
		out[norm(p.name)] = p.name; list[#list + 1] = p.name
		local piece = r.via and GetItemInfo(r.via)
		shown[#shown + 1] = piece and (p.name .. " (" .. piece .. ")") or p.name
	end
	return out, list, shown
end

-- ---------- the loot master ----------
function ns.LootStart(link, seconds)
	local mode = ns.LootMode()
	if mode == "dkp" then return ns.AuctionStart(link) end
	if not ns.data then return ns.Print("Import the raid from the site first.") end
	if not ns.CanRunLoot() then return ns.Print("The raid leader, an assist or a DKP manager hands out loot.") end
	if cur and not cur.closed and cur.master then return ns.Print("Finish the current item first.") end
	local id = tonumber(tostring(link or ""):match("item:(%d+)") or link)
	if not id then return ns.Print("Shift-click an item into the box first.") end
	seconds = seconds or (mode == "council" and 60 or 30)
	local reserved, names, shown = {}, {}, {}
	if mode == "softres" then reserved, names, shown = reservedBy(id) end
	cur = { id = string.format("%x", time() % 1048576) .. math.random(10, 99), item = id, mode = mode, ends = GetTime() + seconds, total = seconds,
		master = true, from = UnitName("player"), reserved = reserved, reservedList = names, rolls = {}, answers = {}, votes = {} }
	local il = itemLink(id)
	if mode == "softres" and #names == 1 then
		-- one reservation: it's theirs
		cur.restricted = true
		chat(string.format("[Loot] %s is soft-reserved by %s: it's theirs.", il, shown[1]), true)
		send(string.format("O|%s|%d|%s|%d|%s", cur.id, id, mode, 0, table.concat(names, ",")))
		ns.LootAward(names[1], "SR")
		return
	end
	if mode == "softres" and #names > 1 then
		cur.restricted = true
		chat(string.format("[Loot] %s is soft-reserved by %s: only they roll (/roll). %ds.", il, table.concat(shown, ", "), seconds), true)
	elseif mode == "council" then
		chat(string.format("[Loot] %s: Need, Greed or Pass in the loot window (or whisper me need / greed / pass). The council decides. %ds.", il, seconds), true)
	else
		chat(string.format("[Loot] %s: /roll for main spec, /roll 99 for off spec. %ds.", il, seconds), true)
	end
	send(string.format("O|%s|%d|%s|%d|%s", cur.id, id, mode, seconds, table.concat(names, ",")))
	if ns.OnLootMessage then ns.OnLootMessage("O", UnitName("player"), cur.id, tostring(id), mode, tostring(seconds), table.concat(names, ",")) end
	changed()
end

-- "Name rolls 57 (1-100)", built from the game's own text so it works in any language
local rollPattern
local function parseRoll(msg)
	if not rollPattern then
		local t = RANDOM_ROLL_RESULT or "%s rolls %d (%d-%d)"
		t = t:gsub("([%(%)%.%-%+%[%]%^%$])", "%%%1"):gsub("%%s", "(.+)"):gsub("%%d", "(%%d+)")
		rollPattern = "^" .. t .. "$"
	end
	local name, roll, low, high = msg:match(rollPattern)
	return name, tonumber(roll), tonumber(low), tonumber(high)
end
local function onRoll(name, roll, low, high)
	if not cur or cur.closed or not cur.master or cur.mode == "council" then return end
	if low ~= 1 or (high ~= 100 and high ~= 99) then return end
	local key = norm(name)
	if cur.rolls[key] then return end -- first roll counts
	if cur.restricted and not cur.reserved[key] then return end
	cur.rolls[key] = { name = name, roll = roll, ms = high == 100, at = GetTime() }
	changed()
end

-- ranked candidates: rolls (main spec first) or council answers (by votes, then need over greed)
function ns.LootCandidates()
	local out = {}
	if not cur then return out end
	if cur.mode == "council" then
		local tally = {}
		for _, cand in pairs(cur.votes) do tally[norm(cand)] = (tally[norm(cand)] or 0) + 1 end
		for key, a in pairs(cur.answers) do
			if a.choice ~= "pass" then out[#out + 1] = { name = a.name, choice = a.choice, votes = tally[key] or 0 } end
		end
		table.sort(out, function(x, y)
			if x.votes ~= y.votes then return x.votes > y.votes end
			if x.choice ~= y.choice then return x.choice == "ms" end
			return x.name < y.name
		end)
	else
		for _, r in pairs(cur.rolls) do out[#out + 1] = { name = r.name, roll = r.roll, ms = r.ms, at = r.at } end
		table.sort(out, function(x, y)
			if x.ms ~= y.ms then return x.ms end
			if x.roll ~= y.roll then return x.roll > y.roll end
			return x.at < y.at
		end)
	end
	return out
end

-- hands the item to someone: announces it, records it for the site, closes everyone's window
function ns.LootAward(name, note)
	if not cur or not cur.master then return end
	cur.closed, cur.winner = true, name
	if name then
		local site = ns.DkpName and ns.DkpName(name) or name
		ns.RecordLoot(cur.mode, site, cur.item, note)
		chat(string.format("[Loot] %s wins %s%s.", name, itemLink(cur.item), note and note ~= "" and (" (" .. note .. ")") or ""), true)
	end
	send(string.format("C|%s|%s", cur.id, name or ""))
	if ns.OnLootMessage then ns.OnLootMessage("C", UnitName("player"), cur.id, name or "") end
	changed()
end
-- the timer ran out (or the loot master pressed Close): rolls pick the winner; the council picks by hand
function ns.LootClose()
	if not cur or cur.closed or not cur.master then return end
	if cur.mode == "council" then
		cur.answersClosed = true
		chat(string.format("[Loot] Answers closed for %s. The council is deciding.", itemLink(cur.item)))
		changed()
		return
	end
	local list = ns.LootCandidates()
	local best = list[1]
	if not best then
		chat(string.format("[Loot] Nobody rolled for %s.", itemLink(cur.item)))
		return ns.LootAward(nil)
	end
	local tie = list[2] and list[2].ms == best.ms and list[2].roll == best.roll
	ns.LootAward(best.name, string.format("%s %d%s", best.ms and (cur.restricted and "SR" or "MS") or "OS", best.roll, tie and ", tie: rolled first" or ""))
end
function ns.LootCancel()
	if not cur or cur.closed or not cur.master then return end
	chat(string.format("[Loot] %s: cancelled.", itemLink(cur.item)))
	ns.LootAward(nil)
end

-- council: tell the council members in the raid who wants it and how they've voted
local function councilUpdate()
	if not cur or not cur.master or cur.mode ~= "council" then return end
	local parts = {}
	for _, c in ipairs(ns.LootCandidates()) do parts[#parts + 1] = string.format("%s:%s:%d", c.name, c.choice, c.votes) end
	local msg = string.format("U|%s|%s", cur.id, table.concat(parts, ";"))
	for _, m in pairs(ns.GroupMembers and ns.GroupMembers() or {}) do
		if ns.IsCouncil(m.name) and norm(m.name) ~= norm(UnitName("player")) then send(msg, m.name) end
	end
	if ns.IsCouncil() and ns.OnLootMessage then ns.OnLootMessage("U", UnitName("player"), cur.id, table.concat(parts, ";")) end
	changed()
end
local function inRaid(name)
	if norm(name) == norm(UnitName("player")) then return true end
	for _, m in pairs(ns.GroupMembers and ns.GroupMembers() or {}) do if norm(m.name) == norm(name) then return true end end
	return false
end
local function answer(name, choice)
	if not cur or cur.closed or cur.answersClosed or not cur.master or cur.mode ~= "council" then return false end
	if not inRaid(name) then return false end -- only people in the raid
	if choice ~= "ms" and choice ~= "os" and choice ~= "pass" then return false end
	cur.answers[norm(name)] = { name = name, choice = choice }
	councilUpdate()
	return true
end
local function vote(voter, cand)
	if not cur or cur.closed or not cur.master or cur.mode ~= "council" then return end
	if not ns.IsCouncil(voter) then return end
	if not cur.answers[norm(cand)] then return end
	cur.votes[norm(voter)] = cand
	councilUpdate()
end

-- ---------- everyone ----------
-- my answer or roll from the loot window
function ns.LootRespond(choice)
	if not cur or cur.closed then return end
	if cur.mode == "council" then
		if cur.master then answer(UnitName("player"), choice) else send(string.format("N|%s|%s", cur.id, choice), cur.from) end
		cur.mine = choice
	else
		if choice == "pass" then cur.mine = "pass"; return end
		RandomRoll(1, choice == "os" and 99 or 100)
		cur.mine = choice
	end
	changed()
end
function ns.LootVote(cand)
	if not cur or cur.closed or not ns.IsCouncil() then return end
	cur.myVote = cand
	if cur.master then vote(UnitName("player"), cand) else send(string.format("V|%s|%s", cur.id, cand), cur.from) end
	changed()
end

local function onAddon(prefix, text, channel, sender)
	if prefix ~= PREFIX then return end
	sender = Ambiguate and Ambiguate(sender, "none") or sender
	local cmd, id, a1, a2, a3, a4 = strsplit("|", text)
	if cmd == "N" then if cur and cur.id == id then answer(sender, a1) end return end
	if cmd == "V" then if cur and cur.id == id then vote(sender, a1) end return end
	if norm(sender) == norm(UnitName("player")) then return end
	if cmd == "O" then
		-- only from someone who may hand out loot (the site's trusted list, or the raid leader / an assist)
		local trusted = (ns.data and ns.data.trusted and (ns.data.trusted[norm(ns.DkpName and ns.DkpName(sender) or sender)] or ns.data.trusted[(first(sender) or ""):lower()]))
			or (UnitIsGroupLeader and UnitIsGroupLeader(sender)) or (UnitIsGroupAssistant and UnitIsGroupAssistant(sender))
		if not trusted then return end
		local reserved, list = {}, {}
		for n in (a4 or ""):gmatch("[^,]+") do reserved[norm(n)] = n; list[#list + 1] = n end
		cur = { id = id, item = tonumber(a1), mode = a2, ends = GetTime() + (tonumber(a3) or 30), total = tonumber(a3) or 30, from = sender,
			reserved = reserved, reservedList = list, restricted = a2 == "softres" and #list > 0, rolls = {}, answers = {}, votes = {} }
	elseif cur and cur.id == id then
		if cmd == "U" then
			cur.council = {}
			for part in (a1 or ""):gmatch("[^;]+") do
				local n, choice, v = part:match("^(.-):(%a+):(%d+)$")
				if n then cur.council[#cur.council + 1] = { name = n, choice = choice, votes = tonumber(v) } end
			end
		elseif cmd == "C" then cur.closed, cur.winner = true, a1 ~= "" and a1 or nil end
	end
	if ns.OnLootMessage then ns.OnLootMessage(cmd, sender, id, a1, a2, a3, a4) end
	changed()
end

-- whispers to the loot master during council: "need", "greed", "pass"
local function onWhisper(text, sender)
	if not cur or not cur.master or cur.closed or cur.mode ~= "council" then return end
	local w = (text or ""):lower():match("^%s*(%a+)%s*$")
	local choice = (w == "need" or w == "ms") and "ms" or (w == "greed" or w == "os") and "os" or w == "pass" and "pass" or nil
	if choice and answer(sender, choice) then
		SendChatMessage("[Loot] Got it: " .. ({ ms = "need", os = "greed", pass = "pass" })[choice] .. ".", "WHISPER", nil, sender)
	end
end

local ev = CreateFrame("Frame")
ev:RegisterEvent("PLAYER_LOGIN")
ev:RegisterEvent("CHAT_MSG_ADDON")
ev:RegisterEvent("CHAT_MSG_SYSTEM")
ev:RegisterEvent("CHAT_MSG_WHISPER")
ev:SetScript("OnEvent", function(_, event, ...)
	if event == "PLAYER_LOGIN" then
		if C_ChatInfo and C_ChatInfo.RegisterAddonMessagePrefix then C_ChatInfo.RegisterAddonMessagePrefix(PREFIX) end
		C_Timer.NewTicker(1, function()
			if cur and cur.master and not cur.closed and not cur.answersClosed and GetTime() >= cur.ends then ns.LootClose()
			elseif cur and cur.master and not cur.closed then changed() end -- the countdown
		end)
	elseif event == "CHAT_MSG_ADDON" then onAddon(...)
	elseif event == "CHAT_MSG_SYSTEM" then
		local name, roll, low, high = parseRoll((...))
		if name then onRoll(Ambiguate and Ambiguate(name, "none") or name, roll, low, high) end
	elseif event == "CHAT_MSG_WHISPER" then
		local text, sender = ...
		onWhisper(text, Ambiguate and Ambiguate(sender, "none") or sender)
	end
end)
if ChatFrame_AddMessageEventFilter then
	ChatFrame_AddMessageEventFilter("CHAT_MSG_WHISPER_INFORM", function(_, _, msg) return msg:find("^%[Loot%] ") ~= nil end)
end
ns.LOOT_LABEL = LABEL
ns._parseRoll = parseRoll
