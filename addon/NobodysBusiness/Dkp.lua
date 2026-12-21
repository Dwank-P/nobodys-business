-- DKP in the raid: points (on time, bosses, interval, raid end, standby, manual), loot auctions, and the log for the site.
-- The rules come from the site in the import string (ns.data.dkp); the log goes back as an upload string.
local ADDON, ns = ...
-- newer game clients moved these into C_Item
local GetItemInfo = GetItemInfo or (C_Item and C_Item.GetItemInfo)
local GetItemIcon = GetItemIcon or (C_Item and C_Item.GetItemIconByID)
local GetItemQualityColor = GetItemQualityColor or (C_Item and C_Item.GetItemQualityColor)
local PREFIX = "NBDKP"
local norm = function(s) return (s or ""):lower():gsub("[%s%-]", "") end

local function rules() return ns.data and ns.data.dkp end
local function store()
	ns.db.dkp = ns.db.dkp or {}
	local d = ns.db.dkp
	d.log = d.log or {}
	d.standby = d.standby or {}
	d.session = d.session or {}
	return d
end
local function chat(msg, warn)
	local ch = IsInRaid() and ((warn and (UnitIsGroupLeader("player") or UnitIsGroupAssistant("player"))) and "RAID_WARNING" or "RAID") or (IsInGroup() and "PARTY") or nil
	if ch then SendChatMessage(msg, ch) else ns.Print(msg) end
end
local function whisper(name, msg) SendChatMessage("[DKP] " .. msg, "WHISPER", nil, name) end
local function fmt(n) n = n or 0; return (n == math.floor(n)) and tostring(n) or string.format("%.1f", n) end
ns.fmtPoints = fmt
local function changed() if ns.OnDkpChanged then ns.OnDkpChanged() end end

-- ---------- who's who ----------
-- the site's name for an in-game name ("Mira", "Mira-Ashford"...): roster first, then every character with points
function ns.DkpName(gameName)
	local n = norm(gameName)
	-- my own site name, as a manager told me
	if ns.myBalance and ns.myBalance.name and n == norm(UnitName("player")) then return ns.myBalance.name end
	local d = ns.data
	if d then
		for _, p in ipairs(d.players) do if norm(p.full) == n then return p.full end end
		for _, p in ipairs(d.players) do if norm(p.name) == n then return p.full end end
	end
	local k = rules()
	if k then
		local a = k.byName[n]
		if a then for _, c in ipairs(a.chars) do if norm(c) == n then return c end end end
		local hit
		for key, acct in pairs(k.byName) do
			for _, c in ipairs(acct.chars) do
				if norm(c:match("^(%S+)")) == n then if hit and hit ~= c then return gameName end hit = c end
			end
		end
		if hit then return hit end
	end
	return gameName
end
-- account key for a name: the site's account when known (alts share it), otherwise the name
local function accountOf(name)
	local k = rules()
	local a = k and k.byName[norm(name)]
	if a and k.shareAlts then return "a" .. a.index, a end
	if a then return "c" .. norm(name), a end
	return "c" .. norm(name), nil
end

-- balance = the site's balance + this log's events not on the site yet
function ns.DkpBalance(name)
	local k = rules()
	if not k then return 0 end
	name = ns.DkpName(name)
	-- not allowed to see everyone's points: our own comes from a manager
	if not k.viewAll and ns.myBalance and norm(name) == norm(ns.DkpName(UnitName("player"))) and (k.balancesAt or 0) <= ns.myBalance.at then return ns.myBalance.value end
	local key, acct = accountOf(name)
	local bal = (acct and (k.shareAlts and acct.balance or 0)) or 0
	if acct and not k.shareAlts then bal = acct.balance end
	for _, e in ipairs(store().log) do
		if not e.undone and e.kind ~= "reversal" and not k.synced[e.uid] then
			local seen = false
			for _, n in ipairs(e.names) do
				if not seen and accountOf(n) == key then bal = bal + e.amount; seen = (e.kind == "award") end
			end
		end
	end
	return math.floor(bal * 10 + 0.5) / 10
end
function ns.DkpPending()
	local k, n = rules(), 0
	for _, e in ipairs(store().log) do if not (k and k.synced[e.uid]) then n = n + 1 end end
	return n
end

-- ---------- the log ----------
-- 6 bytes: the time (so ids from different sessions can't collide), then 3 random bytes
local function newUid()
	local t = { string.format("%06x", time() % 16777216) }
	for i = 1, 3 do t[#t + 1] = string.format("%02x", math.random(0, 255)) end
	return table.concat(t)
end
-- one event: kind award|spend|adjust|reversal, reason on_time|boss|raid_end|interval|standby|zero_sum|item|manual
function ns.DkpRecord(kind, reason, amount, names, extra)
	if not rules() then ns.Print("Import a raid with DKP from the site first."); return end
	if ns.IsDkpManager and not ns.IsDkpManager() then ns.Print("Only DKP managers can give or take points."); return end
	if #names == 0 or (amount == 0 and kind ~= "reversal") then return end
	local e = { uid = newUid(), kind = kind, reason = reason, amount = math.floor(amount * 10 + 0.5) / 10, at = time(), names = names }
	if extra then for k, v in pairs(extra) do e[k] = v end end
	table.insert(store().log, e)
	if ns.SyncEvents then ns.SyncEvents({ e }) end
	changed()
	return e
end
-- undo: a reversal, which syncs to others and goes to the site with the log
function ns.DkpUndo(e)
	if not e or e.undone or e.kind == "reversal" then return end
	if not ns.DkpRecord("reversal", "manual", 0, { ns.DkpName(UnitName("player")) }, { reverts = e.uid, note = "Undo" }) then return end
	e.undone = true
	if e.linked then for _, x in ipairs(store().log) do if x.uid == e.linked and not x.undone then ns.DkpUndo(x) end end end
	ns.Print("Undone: " .. ns.DkpDescribe(e))
	changed()
end
-- loot handed out by rolls, soft reserve or council (no points): kept in the same log, uploaded to the site's loot history
function ns.RecordLoot(mode, name, itemID, note)
	local e = { uid = newUid(), kind = "loot", reason = mode, amount = 0, at = time(), names = { name }, item = itemID, note = note }
	table.insert(store().log, e)
	if rules() and ns.SyncEvents and ns.IsDkpManager and ns.IsDkpManager() then ns.SyncEvents({ e }) end
	changed()
	return e
end
function ns.DkpDescribe(e)
	if e.kind == "loot" then
		local name = e.item and GetItemInfo(e.item)
		return string.format("%s won %s%s", e.names[1] or "?", name or ("item " .. tostring(e.item)), e.note and (" (" .. e.note .. ")") or "")
	end
	local what = ({ on_time = "On time", boss = e.boss or "Boss kill", raid_end = "Raid end", interval = "Time in raid", standby = "Standby (" .. (e.note or "") .. ")",
		zero_sum = "Zero-sum share", item = "Item", manual = e.note or "Manual" })[e.reason] or e.reason
	if e.kind == "reversal" then return "Undo" end
	local who = #e.names == 1 and e.names[1] or (#e.names .. " players")
	return string.format("%s%s %s · %s", e.amount > 0 and "+" or "", fmt(e.amount), what, who)
end
-- the upload string (marks everything in it as copied, so a later undo becomes a reversal)
function ns.DkpUploadString()
	local k = rules()
	local list = {}
	for _, e in ipairs(store().log) do
		if not (k and k.synced[e.uid]) then list[#list + 1] = e; e.copied = true end
	end
	local att = ns.AttendanceList()
	if #list == 0 and not att then return nil end
	local me = ns.DkpName(UnitName("player"))
	local raidId = (att and att.raidId) or (ns.data and ns.data.raidId) or 0
	return ns.EncodeLog(list, me, raidId, nil, att), #list, att and #att.list or 0
end
-- after an import: drop events the site already has
function ns.DkpCleanLog()
	local k = rules()
	if not k then return end
	local log, kept = store().log, {}
	for _, e in ipairs(log) do if not k.synced[e.uid] then kept[#kept + 1] = e end end
	ns.db.dkp.log = kept
end

-- ---------- who gets raid awards ----------
local function raidNames()
	local out = {}
	for _, m in pairs(ns.GroupMembers()) do out[#out + 1] = ns.DkpName(m.name) end
	if #out == 0 then out[1] = ns.DkpName(UnitName("player")) end
	return out
end
function ns.DkpStandby()
	local here = {}
	for _, n in ipairs(raidNames()) do here[norm(n)] = true end
	local out = {}
	for name in pairs(store().standby) do if not here[norm(name)] then out[#out + 1] = name end end
	table.sort(out)
	return out
end
-- a raid award: everyone present gets it in full, standby gets their share as its own event
function ns.DkpAward(reason, amount, extra, names)
	local k = rules()
	if not k or not amount or amount == 0 then return end
	local e = ns.DkpRecord("award", reason, amount, names or raidNames(), extra)
	local sb = ns.DkpStandby()
	if #sb > 0 and k.standbyPercent > 0 and not names then
		local what = (extra and extra.boss) or ({ on_time = "on time", raid_end = "raid end", interval = "time", manual = extra and extra.note or "award" })[reason] or reason
		local s = ns.DkpRecord("award", "standby", amount * k.standbyPercent / 100, sb, { note = what, boss = extra and extra.boss })
		if e and s then e.linked = s.uid end -- undoing the award undoes the standby share too
	end
	return e
end

-- ---------- attendance ----------
-- once a minute while the raid runs: who's in the raid, and who's on standby (not in it)
function ns.SampleAttendance()
	local s = store().session
	if not s.active then return end
	local now = time()
	if s.lastSample and now - s.lastSample < 60 then return end
	local first = not s.lastSample or s.lastSample == 0
	s.lastSample = now
	s.att = s.att or {}
	local here = {}
	for _, n in ipairs(raidNames()) do
		here[norm(n)] = true
		local a = s.att[n] or { first = now, mins = 0, standby = 0 }
		a.last = now
		if not first then a.mins = a.mins + 1 end
		s.att[n] = a
	end
	for name in pairs(store().standby) do
		if not here[norm(name)] then
			local a = s.att[name] or { mins = 0, standby = 0 }
			if not first then a.standby = a.standby + 1 end
			s.att[name] = a
		end
	end
end
-- the last (or current) raid's attendance, for the upload
function ns.AttendanceList()
	local s = store().session
	if not s.att or not next(s.att) then return nil end
	local list = {}
	for name, a in pairs(s.att) do list[#list + 1] = { name = name, first = a.first, last = a.last, mins = a.mins, standby = a.standby } end
	table.sort(list, function(x, y) return x.name < y.name end)
	return { started = s.started, raidId = s.raidId, list = list }
end

-- ---------- the raid session ----------
local function session() return store().session end
function ns.DkpSessionText()
	local s, k = session(), rules()
	if not s.active then return k and "Not running." or "Start the raid to record attendance." end
	if not k then
		local n = 0; for _ in pairs(s.att or {}) do n = n + 1 end
		return string.format("Running since %s · %d players seen", date("%H:%M", s.started), n)
	end
	local parts = { "Running since " .. date("%H:%M", s.started) }
	if not s.onTimeDone and ns.data then parts[#parts + 1] = "on-time points at " .. date("%H:%M", ns.data.starts) end
	if k.intervalPoints > 0 and s.nextInterval then parts[#parts + 1] = string.format("+%s in %d min", fmt(k.intervalPoints), math.max(0, math.ceil((s.nextInterval - time()) / 60))) end
	local sb = #ns.DkpStandby()
	if sb > 0 then parts[#parts + 1] = sb .. " on standby" end
	return table.concat(parts, " · ")
end
local function giveOnTime()
	local s, k = session(), rules()
	if s.onTimeDone or not k then return end
	s.onTimeDone = true
	-- everyone in the raid now, plus anyone seen in it during the early window
	local names, seen = {}, {}
	for _, n in ipairs(raidNames()) do if not seen[norm(n)] then seen[norm(n)] = true; names[#names + 1] = n end end
	for n in pairs(s.early or {}) do if not seen[norm(n)] then seen[norm(n)] = true; names[#names + 1] = n end end
	if k.onTime > 0 then
		ns.DkpAward("on_time", k.onTime, nil, nil)
		-- people seen early but gone at start still get it (no standby share for them)
		local present = {}
		for _, n in ipairs(raidNames()) do present[norm(n)] = true end
		local gone = {}
		for _, n in ipairs(names) do if not present[norm(n)] then gone[#gone + 1] = n end end
		if #gone > 0 then ns.DkpRecord("award", "on_time", k.onTime, gone, { note = "in the raid early" }) end
		chat(string.format("[DKP] +%s on-time points to %d players.", fmt(k.onTime), #names))
	end
end
local function noteEarly()
	local s = session()
	if not s.active or s.onTimeDone or not ns.data then return end
	local k = rules()
	if time() >= ns.data.starts - (k.onTimeEarly or 0) * 60 then
		s.early = s.early or {}
		for _, n in ipairs(raidNames()) do s.early[n] = true end
	end
end
-- who can run the raid session: DKP managers, or (with DKP off) the raid leader and assists
function ns.CanRunRaid()
	if rules() then return ns.IsDkpManager() end
	return (IsInRaid() and (UnitIsGroupLeader("player") or UnitIsGroupAssistant("player"))) or (not IsInRaid() and ns.IsGuildOfficer and ns.IsGuildOfficer()) or false
end
function ns.DkpStartRaid()
	local k = rules()
	if not ns.data then return ns.Print("Import the raid from the site first.") end
	if not ns.CanRunRaid() then return ns.Print(k and "Only DKP managers can run the raid's points." or "The raid leader or an assist runs the raid.") end
	local s = session()
	if s.active then return ns.Print("The raid is already running.") end
	wipe(s)
	s.active, s.started, s.raidId, s.bosses, s.early = true, time(), ns.data.raidId, {}, {}
	s.att, s.lastSample = {}, 0
	ns.SampleAttendance()
	if not k then ns.Print("Raid started. Attendance is being recorded; upload it to the site when the raid ends."); changed(); return end
	if k.intervalPoints > 0 then s.nextInterval = time() + k.intervalMinutes * 60 end
	-- the site's bench goes on standby
	for _, p in ipairs(ns.data.players) do if p.bench then store().standby[p.full] = true end end
	noteEarly()
	if time() >= ns.data.starts then giveOnTime()
	else ns.Print(string.format("Raid started. On-time points go out at %s to everyone in the raid from %s.", date("%H:%M", ns.data.starts), date("%H:%M", ns.data.starts - (k.onTimeEarly or 0) * 60))) end
	changed()
end
function ns.DkpEndRaid()
	local s, k = session(), rules()
	if not s.active then return end
	s.lastSample = 0; ns.SampleAttendance()
	s.ended = time()
	if not k then s.active = false; ns.Print("Raid ended. Upload the attendance to the site from the Raid tab."); changed(); return end
	if not s.onTimeDone then giveOnTime() end
	if k and k.raidEnd > 0 then
		ns.DkpAward("raid_end", k.raidEnd)
		chat(string.format("[DKP] +%s raid-end points. Thanks everyone!", fmt(k.raidEnd)))
	end
	s.active = false
	ns.Print("Raid ended. Upload the log to the site from the DKP tab when you're ready.")
	changed()
end
local function bossKilled(name)
	local s, k = session(), rules()
	if not s.active or not k or not name then return end
	s.bosses = s.bosses or {}
	if s.bosses[name] then return end
	s.bosses[name] = true
	local pts = k.boss[name:lower()] or k.bossDefault
	if pts and pts > 0 then
		ns.DkpAward("boss", pts, { boss = name })
		chat(string.format("[DKP] %s down: +%s points.", name, fmt(pts)))
	end
end
local function tick()
	local s, k = session(), rules()
	if not s.active then return end
	ns.SampleAttendance()
	if not k then if ns.OnDkpTick then ns.OnDkpTick() end return end
	noteEarly()
	if not s.onTimeDone and ns.data and time() >= ns.data.starts then giveOnTime() end
	if k.intervalPoints > 0 and s.nextInterval and time() >= s.nextInterval and IsInRaid() then
		s.nextInterval = s.nextInterval + k.intervalMinutes * 60
		ns.DkpAward("interval", k.intervalPoints)
		chat(string.format("[DKP] +%s for time in the raid.", fmt(k.intervalPoints)))
	end
	if ns.OnDkpTick then ns.OnDkpTick() end
end

-- ---------- prices ----------
local EQUIP_SLOT = {
	INVTYPE_HEAD = "head", INVTYPE_NECK = "neck", INVTYPE_SHOULDER = "shoulder", INVTYPE_CLOAK = "back", INVTYPE_CHEST = "chest", INVTYPE_ROBE = "chest",
	INVTYPE_WRIST = "wrist", INVTYPE_HAND = "hands", INVTYPE_WAIST = "waist", INVTYPE_LEGS = "legs", INVTYPE_FEET = "feet", INVTYPE_FINGER = "finger",
	INVTYPE_TRINKET = "trinket", INVTYPE_2HWEAPON = "weapon_2h", INVTYPE_WEAPON = "weapon_1h", INVTYPE_WEAPONMAINHAND = "weapon_1h",
	INVTYPE_WEAPONOFFHAND = "offhand", INVTYPE_SHIELD = "offhand", INVTYPE_HOLDABLE = "offhand", INVTYPE_RANGED = "ranged", INVTYPE_RANGEDRIGHT = "ranged",
	INVTYPE_THROWN = "ranged", INVTYPE_RELIC = "ranged",
}
function ns.DkpPrice(itemID)
	local k = rules()
	if not k then return 0, 0 end
	local own = k.prices[itemID]
	local _, _, quality, _, _, _, _, _, equipLoc = GetItemInfo(itemID)
	local base = k.slotPrice[EQUIP_SLOT[equipLoc or ""] or "other"] or k.slotPrice.other or 0
	local auto = (quality or 4) >= 4 and base or base * k.rarePercent / 100
	return (own and own.price) or auto, (own and own.minBid) or k.minBid
end

-- ---------- auctions ----------
-- one at a time: { id, item, link, ends, min, price, bids = { name = { amount, os, at } }, closed }
local auction
ns.auction = function() return auction end
local function maxBidFor(name)
	local k = rules()
	return ns.DkpBalance(name) + (k and k.maxNegative or 0)
end
local function leading()
	local list = {}
	for name, b in pairs(auction.bids) do if not b.pass then list[#list + 1] = { name = name, amount = b.amount, os = b.os, at = b.at, roll = b.roll } end end
	local k = rules()
	table.sort(list, function(a, b)
		if a.os ~= b.os then return not a.os end -- main spec first
		if a.amount ~= b.amount then return a.amount > b.amount end
		if k.tie == "balance" then local ba, bb = ns.DkpBalance(a.name), ns.DkpBalance(b.name); if ba ~= bb then return ba > bb end end
		if k.tie == "first" then return a.at < b.at end
		return (a.roll or 0) > (b.roll or 0)
	end)
	return list
end
ns.AuctionBids = function() return auction and leading() or {} end
local function send(msg, target)
	if not C_ChatInfo then return end
	if target then C_ChatInfo.SendAddonMessage(PREFIX, msg, "WHISPER", target)
	elseif IsInRaid() then C_ChatInfo.SendAddonMessage(PREFIX, msg, "RAID")
	elseif IsInGroup() then C_ChatInfo.SendAddonMessage(PREFIX, msg, "PARTY") end
end

function ns.AuctionStart(link)
	local k = rules()
	if not k then return ns.Print("Import a raid with DKP from the site first.") end
	if not ns.IsDkpManager() then return ns.Print("Only DKP managers can auction loot.") end
	if auction and not auction.closed then return ns.Print("Finish the current auction first.") end
	local id = tonumber(tostring(link or ""):match("item:(%d+)") or link)
	if not id then return ns.Print("Shift-click an item into the box first.") end
	local _, ilink = GetItemInfo(id)
	local price, minBid = ns.DkpPrice(id)
	auction = { id = newUid():sub(1, 6), item = id, link = ilink or link, ends = time() + k.timer, min = minBid, price = price, bids = {}, static = k.mode == "static" }
	if auction.static then
		chat(string.format("[DKP] %s: %s points. Whisper me !need (or !need os). %ds.", auction.link, fmt(price), k.timer), true)
	else
		chat(string.format("[DKP] Bidding: %s, min %s. Whisper me !bid <points> (!bid os <points> for off-spec, !bid all). %ds.", auction.link, fmt(minBid), k.timer), true)
	end
	send(string.format("A|%s|%d|%d|%s|%s|%s", auction.id, id, k.timer, fmt(minBid), k.mode, fmt(price)))
	changed()
end

-- a bid from a whisper or the bid window. amount: number, "all", or nil (static "need"). Returns ok, message
function ns.AuctionBid(sender, amount, os, viaAddon)
	local k = rules()
	if not auction or auction.closed then return false, "No auction running." end
	os = os and true or false
	local name = ns.DkpName(sender)
	if amount == "pass" then auction.bids[name] = { pass = true, at = GetTime() }; changed(); return true, "Passed." end
	local cap = maxBidFor(name)
	if auction.static then amount = auction.price
	elseif amount == "all" then amount = math.floor(cap / k.increment) * k.increment end
	amount = tonumber(amount)
	if not amount then return false, "Bid like this: !bid 50" end
	local cost = os and amount * k.osPercent / 100 or amount
	if not auction.static and amount < auction.min then return false, "The minimum bid is " .. fmt(auction.min) .. "." end
	if cost > cap then return false, string.format("You can bid up to %s (you have %s).", fmt(os and cap * 100 / math.max(k.osPercent, 1) or cap), fmt(ns.DkpBalance(name))) end
	if k.mode == "open" and not auction.static then
		local top = leading()[1]
		if top and top.name ~= name and (not top.os or os) and (top.os == os) and amount < top.amount + k.increment then
			return false, "Bid at least " .. fmt(top.amount + k.increment) .. "."
		end
	end
	local old = auction.bids[name]
	auction.bids[name] = { amount = amount, os = os and true or false, at = old and old.at or GetTime(), roll = old and old.roll or math.random(1, 100) }
	-- anti-snipe: a late bid buys a little more time
	if k.antiSnipe > 0 and auction.ends - time() < k.antiSnipe then auction.ends = time() + k.antiSnipe; send("T|" .. auction.id .. "|" .. (auction.ends - time())) end
	if k.mode == "open" and k.showBids and not auction.static then
		local top = leading()[1]
		if top and top.name == name then chat(string.format("[DKP] %s leads with %s%s.", name, fmt(amount), os and " (OS)" or "")) end
		send(string.format("H|%s|%s|%s", auction.id, fmt(amount), os and "1" or "0"))
	end
	changed()
	return true, auction.static and "You're in." or string.format("Bid %s%s received.", fmt(amount), os and " (off-spec)" or "")
end

-- the price the winner pays
local function priceOf(list)
	local k = rules()
	local w = list[1]
	local p
	if auction.static then p = auction.price
	elseif k.mode == "second_price" then
		local second
		for i = 2, #list do if list[i].os == w.os then second = list[i]; break end end
		p = second and math.min(w.amount, second.amount + k.increment) or auction.min
	else p = w.amount end
	if w.os then p = p * k.osPercent / 100 end
	return math.floor(p * 10 + 0.5) / 10
end

function ns.AuctionClose(force)
	if not auction or auction.closed then return end
	auction.closed = true
	local list = leading()
	local k = rules()
	if force then -- award to a chosen bidder at their price
		for i, b in ipairs(list) do if b.name == force then table.remove(list, i); table.insert(list, 1, b) end end
	end
	if #list == 0 then
		chat(string.format("[DKP] No bids for %s.", auction.link), true)
		send("X|" .. auction.id)
		changed()
		return
	end
	local w = list[1]
	local price = priceOf(list)
	local e = ns.DkpRecord("spend", "item", -price, { w.name }, { item = auction.item, note = w.os and "OS" or "MS" })
	auction.winner, auction.paid, auction.event = w.name, price, e
	chat(string.format("[DKP] %s wins %s for %s%s.", w.name, auction.link, fmt(price), w.os and " (off-spec)" or ""), true)
	send(string.format("W|%s|%s|%s", auction.id, w.name, fmt(price)))
	if k.zeroSum and price > 0 then
		local names = raidNames()
		ns.DkpRecord("award", "zero_sum", price / math.max(#names, 1), names, { item = auction.item })
	end
	changed()
end
function ns.AuctionCancel()
	if not auction or auction.closed then return end
	auction.closed = true
	chat(string.format("[DKP] Bidding on %s cancelled.", auction.link))
	send("X|" .. auction.id)
	changed()
end

-- ---------- chat ----------
local function onWhisper(text, sender)
	local k = rules()
	if not k then return end
	local msg = text:lower():match("^%s*(.-)%s*$")
	local me = session().active or (auction and not auction.closed)
	if msg == "!dkp" and me then
		local name = ns.DkpName(sender)
		whisper(sender, string.format("%s has %s points.", name, fmt(ns.DkpBalance(name))))
	elseif (msg == "!standby" or msg == "!sb") and session().active then
		store().standby[ns.DkpName(sender)] = true
		whisper(sender, "You're on standby: you'll get " .. k.standbyPercent .. "% of raid points while you're not in the raid. Whisper !standby off to stop.")
		changed()
	elseif (msg == "!standby off" or msg == "!sb off") and session().active then
		store().standby[ns.DkpName(sender)] = nil
		whisper(sender, "You're off standby.")
		changed()
	elseif auction and not auction.closed then
		local os = msg:find("^!bid%s+os") or msg:find("^!need%s+os") or msg:find("^!os")
		local amount
		if msg:find("^!pass") then amount = "pass"
		elseif msg:find("^!need") then amount = auction.static and "need" or nil
		elseif msg:find("^!bid") or msg:find("^!os") then
			amount = msg:match("(%d+%.?%d*)%s*$") or (msg:find("all%s*$") and "all") or (msg:find("max%s*$") and "all")
		else return end
		if amount == "need" then amount = auction.price end
		local ok, reply = ns.AuctionBid(sender, amount, os)
		whisper(sender, reply)
	end
end

local function onAddon(prefix, text, channel, sender)
	if prefix ~= PREFIX then return end
	sender = Ambiguate and Ambiguate(sender, "none") or sender
	local cmd, a1, a2, a3, a4, a5, a6 = strsplit("|", text)
	if cmd == "B" then -- a bid from someone's bid window: B|auction|amount|os
		if auction and auction.id == a1 then
			local ok, reply = ns.AuctionBid(sender, a2 == "all" and "all" or a2 == "pass" and "pass" or tonumber(a2), a3 == "1", true)
			send(string.format("R|%s|%s|%s", a1, ok and "1" or "0", reply), sender)
		end
	elseif ns.OnAuctionMessage then
		ns.OnAuctionMessage(cmd, sender, a1, a2, a3, a4, a5, a6)
	end
end
function ns.SendBid(auctionId, to, amount, os)
	if auction and auction.id == auctionId and not auction.closed and norm(to) == norm(UnitName("player")) then
		local ok, reply = ns.AuctionBid(UnitName("player"), amount, os, true)
		if ns.OnAuctionMessage then ns.OnAuctionMessage("R", to, auctionId, ok and "1" or "0", reply) end
		return
	end
	send(string.format("B|%s|%s|%s", auctionId, tostring(amount), os and "1" or "0"), to)
end

-- ---------- events ----------
local ev = CreateFrame("Frame")
ev:RegisterEvent("PLAYER_LOGIN")
ev:RegisterEvent("ENCOUNTER_END")
ev:RegisterEvent("CHAT_MSG_WHISPER")
ev:RegisterEvent("CHAT_MSG_ADDON")
ev:RegisterEvent("GROUP_ROSTER_UPDATE")
ev:SetScript("OnEvent", function(_, event, ...)
	if event == "PLAYER_LOGIN" then
		if C_ChatInfo and C_ChatInfo.RegisterAddonMessagePrefix then C_ChatInfo.RegisterAddonMessagePrefix(PREFIX) end
		C_Timer.NewTicker(1, function()
			if auction and not auction.closed and time() >= auction.ends then ns.AuctionClose() end
			tick()
		end)
	elseif event == "ENCOUNTER_END" then
		local _, name, _, _, success = ...
		if success == 1 then bossKilled(name) end
	elseif event == "CHAT_MSG_WHISPER" then
		local text, sender = ...
		onWhisper(text, Ambiguate and Ambiguate(sender, "none") or sender)
	elseif event == "CHAT_MSG_ADDON" then
		onAddon(...)
	elseif event == "GROUP_ROSTER_UPDATE" then
		noteEarly()
	end
end)
-- whisper replies the addon sends shouldn't clutter the sender's chat
if ChatFrame_AddMessageEventFilter then
	ChatFrame_AddMessageEventFilter("CHAT_MSG_WHISPER_INFORM", function(_, _, msg) return msg:find("^%[DKP%] ") ~= nil end)
end
