-- Guild sync: everyone running the addon shares the raid data and DKP changes over guild addon messages.
--
-- Trust: data and point changes are only accepted from DKP managers (listed by the site in the data), or, before
-- someone has any data, from the guild's top two ranks. Visibility: the public part (raid, roster, upgrades, DKP
-- rules) goes to the whole guild; balances and point changes only to people the site allows to see everyone's
-- points (all members, when the site says so). Others ask a manager for their own balance.
--
-- Messages (prefix NBSYNC), all sent in chunks of up to 230 characters: "C|<id>|<n>|<of>|<piece>", where the joined
-- pieces are <kind><text>:
--   H <exported>:<balancesAt>   hello (login, import): what I have
--   P <public part>             raid data (to the guild)
--   V <private part>            balances (whisper, or guild when everyone may see them)
--   E <log string>              point changes
--   I <uid,uid,...>             a manager's unsynced changes, so others can ask for what they're missing
--   G <uid,uid,...>             please send me these changes
--   Q                           what's my balance? (guild; managers answer by whisper)
--   Y <balance>:<at>            your balance
--   R                           please send me my upgrades (whisper to whoever sent the raid data)
--   S <sims part>               upgrades: the requester's own, or everyone's for those allowed to see them
local ADDON, ns = ...
local PREFIX = "NBSYNC"
local CHUNK = 230
local norm = function(s) return (s or ""):lower():gsub("[%s%-]", "") end
ns.sync = { from = nil, at = nil }

-- ---------- sending, within WoW's allowance (about 10 at once, then one a second per prefix) ----------
local queue, tokens = {}, 8
local function pump()
	while tokens >= 1 and #queue > 0 do
		local m = table.remove(queue, 1)
		tokens = tokens - 1
		C_ChatInfo.SendAddonMessage(PREFIX, m[1], m[2], m[3])
	end
end
local function send(kind, text, channel, target)
	if not C_ChatInfo or not C_ChatInfo.SendAddonMessage then return end
	if channel == "GUILD" and not (IsInGuild and IsInGuild()) then return end
	local blob = kind .. (text or "")
	local id = string.format("%04x", math.random(0, 65535))
	local n = math.max(1, math.ceil(#blob / CHUNK))
	for i = 1, n do queue[#queue + 1] = { string.format("C|%s|%d|%d|%s", id, i, n, blob:sub((i - 1) * CHUNK + 1, i * CHUNK)), channel, target } end
	pump()
end
ns.SyncSend = send

-- ---------- who's who ----------
local function rules() return ns.data and ns.data.dkp end
local function siteName(gameName) return ns.DkpName and ns.DkpName(gameName) or gameName end
local function guildRank(name)
	if not GetNumGuildMembers then return nil end
	local n = norm(name)
	for i = 1, (GetNumGuildMembers() or 0) do
		local gname, _, rankIndex = GetGuildRosterInfo(i)
		if gname and norm(Ambiguate and Ambiguate(gname, "none") or gname) == n then return rankIndex end
	end
end
function ns.IsGuildOfficer(name) local r = guildRank(name or UnitName("player")); return r ~= nil and r <= 1 end
function ns.IsDkpManager(name)
	local k = rules()
	name = name or UnitName("player")
	return k and (k.managers[norm(siteName(name))] or k.managers[norm(name)]) or false
end
local function trusted(sender)
	local k = rules()
	-- the site lists who may share raid data: raid leaders, this raid's managers and DKP managers
	if ns.data and ns.data.trusted and next(ns.data.trusted) then
		if ns.data.trusted[norm(siteName(sender))] or ns.data.trusted[norm(sender)] then return true end
		if not k or not next(k.managers) then return false end
	end
	if k and next(k.managers) then return ns.IsDkpManager(sender) end
	local rank = guildRank(sender)   -- nothing imported yet: guild master and officers
	return rank ~= nil and rank <= 1
end
ns.CanShare = function() return trusted(UnitName("player")) end
-- may this person see everyone's upgrades?
local function seesAllSims(name)
	local d = ns.data
	if not d then return false end
	return d.simsOpen or (d.simViewers and (d.simViewers[norm(siteName(name))] or d.simViewers[norm(name)])) or false
end
local function canSeeAll(name)
	local k = rules()
	if not k then return false end
	return k.open or k.viewers[norm(siteName(name))] or k.viewers[norm(name)] or false
end
ns.CanSeeAllPoints = function() return canSeeAll(UnitName("player")) end
-- online guild members who may see everyone's points (for whispering balances and changes)
local function onlineViewers()
	local out = {}
	if not GetNumGuildMembers then return out end
	local me = norm(UnitName("player"))
	for i = 1, (GetNumGuildMembers() or 0) do
		local gname, _, _, _, _, _, _, _, online = GetGuildRosterInfo(i)
		local plain = gname and (Ambiguate and Ambiguate(gname, "none") or gname)
		if plain and online and norm(plain) ~= me and canSeeAll(plain) then out[#out + 1] = plain end
	end
	return out
end

-- ---------- my state ----------
local function myVersion()
	local k = rules()
	return (ns.data and ns.data.exported or 0), (k and k.balancesAt or 0)
end
function ns.SyncHello()
	local e, b = myVersion()
	send("H", e .. ":" .. b, "GUILD")
end

-- point changes: to the guild if everyone may see points, otherwise whispered to each viewer online
function ns.SyncEvents(events)
	local k = rules()
	if not k or #events == 0 or not ns.IsDkpManager() then return end
	local text = ns.EncodeLog(events, siteName(UnitName("player")), ns.data.raidId)
	if k.open then send("E", text, "GUILD")
	else for _, v in ipairs(onlineViewers()) do send("E", text, "WHISPER", v) end end
end

-- ---------- receiving ----------
local offerTimer
local function offerData(to, theirExported, theirBalances)
	local e, b = myVersion()
	if not ns.data or not ns.CanShare() then return end
	if e > theirExported then
		-- wait a moment: if another manager sends the same or newer data first, don't send it twice
		if offerTimer then return end
		offerTimer = true
		C_Timer.After(1 + math.random() * 2, function()
			offerTimer = nil
			if (ns.sync.lastPublicSeen or 0) >= e then return end
			send("P", ns.data.publicText, "GUILD")
			ns.sync.lastPublicSeen = e
		end)
	end
	local k = rules()
	if k and ns.data.privateText and k.viewAll and b > theirBalances and canSeeAll(to) then
		if k.open then send("V", ns.data.privateText, "GUILD") else send("V", ns.data.privateText, "WHISPER", to) end
	end
	-- and the point changes the site hasn't seen yet, so they can ask for any they're missing
	if k and canSeeAll(to) then
		local uids = {}
		for _, ev in ipairs(ns.db.dkp and ns.db.dkp.log or {}) do if not k.synced[ev.uid] then uids[#uids + 1] = ev.uid end end
		if #uids > 0 then send("I", table.concat(uids, ","), "WHISPER", to) end
	end
end

local function mergeEvents(events, from)
	local log = ns.db.dkp and ns.db.dkp.log
	if not log then ns.db.dkp = ns.db.dkp or {}; ns.db.dkp.log = {}; log = ns.db.dkp.log end
	local have = {}
	for _, e in ipairs(log) do have[e.uid] = e end
	local added = 0
	for _, e in ipairs(events) do
		if not have[e.uid] then
			e.remote = from
			log[#log + 1] = e; have[e.uid] = e; added = added + 1
			if e.kind == "reversal" and have[e.reverts] then have[e.reverts].undone = true end
		end
	end
	if added > 0 and ns.OnDkpChanged then ns.OnDkpChanged() end
	return added
end

local handlers = {}
function handlers.H(text, sender)
	local e, b = text:match("^(%d+):(%d+)$")
	offerData(sender, tonumber(e) or 0, tonumber(b) or 0)
end
function handlers.P(text, sender)
	if not trusted(sender) then return end
	local d = ns.Decode(text)
	if not d then return end
	ns.sync.lastPublicSeen = math.max(ns.sync.lastPublicSeen or 0, d.exported)
	if ns.data and d.exported <= ns.data.exported then return end
	-- keep the balances we have; they're updated separately
	local keepPrivate = ns.data and ns.data.privateText
	ns.ImportSynced(text .. (keepPrivate and ('"' .. keepPrivate) or ""), sender)
	-- and ask the sender for my upgrades (they only send what the site lets me see)
	if ns.data and ns.data.exported == d.exported and #ns.data.items > 0 then send("R", tostring(d.exported), "WHISPER", sender) end
end
function handlers.R(text, sender)
	local d = ns.data
	if not d or not d.simsAll or not ns.CanShare() then return end
	if tonumber(text) and tonumber(text) ~= d.exported then return end
	local all = seesAllSims(sender)
	local packed = ns.EncodeSims(d, (not all) and { [norm(siteName(sender))] = true } or nil, all)
	if packed then send("S", d.exported .. ":" .. packed, "WHISPER", sender) end
end
function handlers.S(text, sender)
	local d = ns.data
	if not d or not trusted(sender) then return end
	local exported, packed = text:match("^(%d+):(.+)$")
	if not packed or tonumber(exported) ~= d.exported then return end
	local sims = ns.unpackSims(packed)
	if not sims then return end
	-- only my own results, unless I may see everyone's
	if sims.all and not seesAllSims(UnitName("player")) then return end
	if not sims.all then
		local me = norm(siteName(UnitName("player")))
		for _, pl in ipairs(sims.players) do if norm(pl.name) ~= me then return end end
	end
	ns.ApplySims(d, sims)
	if sims.all or not d.simsAll then d.simsText = packed end
	ns.SaveText()
	if ns.OnDataChanged then ns.OnDataChanged() end
end
function handlers.V(text, sender)
	if not trusted(sender) or not ns.data or not rules() then return end
	local priv = ns.unpackPrivate(text)
	if not priv or priv.at <= (rules().balancesAt or 0) then return end
	ns.ApplyPrivate(rules(), priv)
	ns.data.privateText = text
	ns.db.text = ns.data.publicText .. '"' .. text
	ns.sync.from, ns.sync.at = sender, time()
	if ns.DkpCleanLog then ns.DkpCleanLog() end
	if ns.OnDkpChanged then ns.OnDkpChanged() end
end
function handlers.E(text, sender)
	if not trusted(sender) or not canSeeAll(UnitName("player")) then return end
	local l = ns.DecodeLog(text)
	if l then mergeEvents(l.events, sender) end
end
function handlers.I(text, sender)
	if not trusted(sender) then return end
	local have = {}
	for _, e in ipairs(ns.db.dkp and ns.db.dkp.log or {}) do have[e.uid] = true end
	local missing = {}
	for uid in text:gmatch("[0-9a-f]+") do if not have[uid] then missing[#missing + 1] = uid end end
	if #missing > 0 then send("G", table.concat(missing, ","), "WHISPER", sender) end
end
function handlers.G(text, sender)
	if not ns.IsDkpManager() or not canSeeAll(sender) then return end
	local want = {}
	for uid in text:gmatch("[0-9a-f]+") do want[uid] = true end
	local list = {}
	for _, e in ipairs(ns.db.dkp and ns.db.dkp.log or {}) do if want[e.uid] then list[#list + 1] = e end end
	if #list > 0 then send("E", ns.EncodeLog(list, siteName(UnitName("player")), ns.data.raidId), "WHISPER", sender) end
end
function handlers.Q(_, sender)
	if not ns.IsDkpManager() or not rules() then return end
	local name = siteName(sender)
	send("Y", string.format("%s:%d:%s", ns.fmtPoints(ns.DkpBalance(name)), time(), name), "WHISPER", sender)
end
function handlers.Y(text, sender)
	if not trusted(sender) then return end
	local bal, at, name = text:match("^([%-%d%.]+):(%d+):?(.*)$")
	if bal then ns.myBalance = { value = tonumber(bal), at = tonumber(at), from = sender, name = name ~= "" and name or nil }; if ns.OnDkpChanged then ns.OnDkpChanged() end end
end

local buffers = {}
local function onMessage(prefix, msg, channel, sender)
	if prefix ~= PREFIX then return end
	sender = Ambiguate and Ambiguate(sender, "none") or sender
	if norm(sender) == norm(UnitName("player")) then return end
	local id, i, n, piece = msg:match("^C|(%x+)|(%d+)|(%d+)|(.*)$")
	if not id then return end
	i, n = tonumber(i), tonumber(n)
	local key = sender .. ":" .. id
	local b = buffers[key] or { parts = {}, got = 0, n = n, t = GetTime() }
	buffers[key] = b
	if not b.parts[i] then b.parts[i] = piece; b.got = b.got + 1 end
	if b.got < b.n then return end
	buffers[key] = nil
	local blob = table.concat(b.parts)
	local h = handlers[blob:sub(1, 1)]
	if h then h(blob:sub(2), sender, channel) end
end

-- my own balance when I can't see everyone's (asks the managers online)
function ns.AskMyBalance() send("Q", "", "GUILD") end

-- ---------- events ----------
local ev = CreateFrame("Frame")
ev:RegisterEvent("PLAYER_LOGIN")
ev:RegisterEvent("CHAT_MSG_ADDON")
ev:SetScript("OnEvent", function(_, event, ...)
	if event == "PLAYER_LOGIN" then
		if C_ChatInfo and C_ChatInfo.RegisterAddonMessagePrefix then C_ChatInfo.RegisterAddonMessagePrefix(PREFIX) end
		C_Timer.NewTicker(0.25, function()
			tokens = math.min(8, tokens + 0.25)
			pump()
			-- forget half-received messages after a minute
			local now = GetTime()
			for k, b in pairs(buffers) do if now - b.t > 60 then buffers[k] = nil end end
		end)
		-- say hello once the guild roster has loaded
		C_Timer.After(8, function()
			ns.SyncHello()
			if rules() and not ns.CanSeeAllPoints() then ns.AskMyBalance() end
		end)
	elseif event == "CHAT_MSG_ADDON" then
		onMessage(...)
	end
end)
