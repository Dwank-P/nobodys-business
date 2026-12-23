-- Reads an export string from the website ("!NB1!...") into a table.
-- Format (see server/addonexport.js on the site): 91-character text -> raw DEFLATE -> payload + Adler-32.
-- Pure Lua 5.1 with no WoW API, so it can be tested outside the game.
local _, ns = ...
ns = ns or {}

local PREFIX = "!NB1!"
local byte, char, sub, floor = string.byte, string.char, string.sub, math.floor
local concat = table.concat

-- the 91 characters: printable ASCII except | " \
local VALUE = {}
do
	local n = 0
	for c = 33, 126 do
		if c ~= 124 and c ~= 34 and c ~= 92 then VALUE[c] = n; n = n + 1 end
	end
end

-- 2 characters -> 13 bits (a lone last character -> 6 bits), little-endian bit stream -> bytes
local function decode91(s)
	local out, n = {}, 0
	local acc, bits = 0, 0
	local len = #s
	local i = 1
	while i <= len do
		local a = VALUE[byte(s, i)]
		if not a then return nil, "The string has a character that doesn't belong in it. Copy it again from the site." end
		if i == len then
			acc = acc + a * 2 ^ bits; bits = bits + 6
		else
			local b = VALUE[byte(s, i + 1)]
			if not b then return nil, "The string has a character that doesn't belong in it. Copy it again from the site." end
			acc = acc + (a + b * 91) * 2 ^ bits; bits = bits + 13
		end
		while bits >= 8 do
			local v = acc % 256
			acc = (acc - v) / 256; bits = bits - 8
			n = n + 1; out[n] = char(v)
			if n % 4096 == 0 then out = { concat(out) }; n = 1 end
		end
		i = i + 2
	end
	return concat(out)
end

-- a cursor over the payload
local function reader(s)
	local pos = 1
	local r = {}
	function r.byte()
		local v = byte(s, pos); pos = pos + 1
		if not v then error("truncated", 0) end
		return v
	end
	function r.uint()
		local v, mul = 0, 1
		while true do
			local b = r.byte()
			if b >= 128 then v = v + (b - 128) * mul else return v + b * mul end
			mul = mul * 128
		end
	end
	function r.int() -- zigzag
		local u = r.uint()
		if u % 2 == 0 then return u / 2 end
		return -(u + 1) / 2
	end
	function r.str()
		local n = r.uint()
		local v = sub(s, pos, pos + n - 1)
		if #v < n then error("truncated", 0) end
		pos = pos + n
		return v
	end
	function r.left() return #s - pos + 1 end
	function r.raw(n)
		local v = sub(s, pos, pos + n - 1)
		if #v < n then error("truncated", 0) end
		pos = pos + n
		return v
	end
	return r
end

local ROLES = { [0] = "tank", "healer", "melee", "ranged" }
local STATUS = { [0] = "signed", "tentative", "late" }

local function bit(flags, b) return floor(flags / b) % 2 == 1 end

local function parse(payload)
	local r = reader(payload)
	local version = r.byte()
	if version ~= 1 and version ~= 3 and version ~= 4 and version ~= 5 then error("This export is from a different version of the site. Update the addon and the site.", 0) end
	local strings = {}
	for i = 1, r.uint() do strings[i] = r.str() end
	local function ref() return strings[r.uint() + 1] or "" end

	local d = { players = {}, bosses = {}, items = {}, byItem = {} }
	d.exported = r.uint()
	d.raidId = r.uint()
	d.title = ref()
	d.instance = ref()
	d.starts = r.uint()
	d.size = r.uint()
	d.teams = r.uint()
	d.groupsPerTeam = r.uint()

	for i = 1, r.uint() do
		local p = { index = i }
		p.name = ref(); p.surname = ref()
		p.full = (p.surname ~= "" and (p.name .. " " .. p.surname)) or p.name
		p.classID = r.byte()
		p.spec = ref()
		p.group = r.uint()
		local f = r.byte()
		p.role = ROLES[f % 4]
		p.status = STATUS[floor(f / 4) % 4] or "signed"
		p.roster = bit(f, 16); p.bench = bit(f, 32)
		p.leader = bit(f, 64); p.assist = bit(f, 128)
		p.team = (p.group > 0 and d.groupsPerTeam > 0) and (floor((p.group - 1) / d.groupsPerTeam) + 1) or 0
		p.raidGroup = p.group > 0 and ((p.group - 1) % math.max(d.groupsPerTeam, 1) + 1) or 0
		d.players[i] = p
	end

	for i = 1, r.uint() do d.bosses[i] = ref() end

	local id = 0
	local counts = {}
	for i = 1, r.uint() do
		id = id + r.uint()
		local boss = r.uint()
		counts[i] = version < 4 and r.uint() or 0 -- version 4: results come in the sims part
		d.items[i] = { id = id, boss = boss > 0 and boss or nil, bossName = boss > 0 and d.bosses[boss] or nil, results = {} }
		d.byItem[id] = d.items[i]
	end
	d.byFull = {}
	for _, p in ipairs(d.players) do d.byFull[p.full:lower()] = p end
	-- results (versions 1 and 3): column by column, in item order
	local rows = {}
	for i, it in ipairs(d.items) do
		for _ = 1, counts[i] do
			local row = {}
			it.results[#it.results + 1] = row
			rows[#rows + 1] = row
		end
	end
	for _, row in ipairs(rows) do row.player = d.players[r.uint() + 1] end
	for _, row in ipairs(rows) do
		local f = r.byte()
		row.simmed = bit(f, 1); row.tank = bit(f, 2); row.already = bit(f, 4)
		row.metric = row.simmed and (row.tank and "tps" or "dps") or nil
	end
	for _, row in ipairs(rows) do local k = r.uint(); row.rank = k > 0 and k or nil end
	for _, row in ipairs(rows) do if row.simmed then row.pct = r.int() / 10 end end
	for _, row in ipairs(rows) do if row.simmed then row.gain = r.int() end end
	-- best first: biggest % change, then BiS rank
	for _, it in ipairs(d.items) do
		table.sort(it.results, function(a, b)
			local pa, pb = a.pct or -1e9, b.pct or -1e9
			if pa ~= pb then return pa > pb end
			return (a.rank or 99) < (b.rank or 99)
		end)
	end
	if version >= 3 then d.dkp = ns.ParseDkp(r, ref) end
	if version >= 4 then
		-- who may share raid data, and who sees everyone's upgrades
		-- keyed by full name and by first name (the in-game name, unique on the realm)
		local function addName(set, full)
			set[full:lower():gsub("[%s%-]", "")] = true
			local first = full:match("^[^%s%-]+")
			if first then set[first:lower()] = true end
		end
		d.trusted = {}
		for _ = 1, r.uint() do addName(d.trusted, ref()) end
		d.simsOpen = r.byte() == 1
		d.simViewers = {}
		for _ = 1, r.uint() do addName(d.simViewers, ref()) end
		-- gear problems from the site's readiness check
		for _ = 1, r.uint() do
			local p = d.players[r.uint() + 1]
			local list = {}
			for k = 1, r.uint() do list[k] = ref() end
			if p then p.issues = list end
		end
		-- upcoming raids, for the in-game calendar
		d.upcoming = {}
		for i = 1, r.uint() do d.upcoming[i] = { id = r.uint(), title = ref(), instance = ref(), starts = r.uint(), minutes = r.uint() } end
		-- loot rules, soft reserves and the council
		d.lootMode = ({ [0] = "dkp", "roll", "softres", "council" })[r.byte()] or "roll"
		d.srCount = r.uint()
		d.reserves = {} -- item id -> { player, ... }
		for _ = 1, r.uint() do
			local p, item = d.players[r.uint() + 1], r.uint()
			if p then d.reserves[item] = d.reserves[item] or {}; table.insert(d.reserves[item], p); p.reserves = p.reserves or {}; table.insert(p.reserves, item) end
		end
		d.council = {}
		for _ = 1, r.uint() do addName(d.council, ref()) end
		-- version 5: tier tokens (what actually drops) and the class pieces each turns into
		d.tokens, d.pieceToken = {}, {}
		if version >= 5 then
			for _ = 1, r.uint() do
				local id, pieces = r.uint(), {}
				for k = 1, r.uint() do pieces[k] = r.uint(); d.pieceToken[pieces[k]] = id end
				d.tokens[id] = pieces
			end
		end
	else
		d.simsOpen, d.simsAll = true, true -- older strings carried everyone's results
	end
	if r.left() ~= 0 then error("Unexpected data at the end of the string.", 0) end
	ns.BuildTokens(d)
	return d
end

-- A token gets the upgrade results of the pieces it turns into (each marked with its piece), so tooltips, the loot panel
-- and bidding work on what actually drops. Rebuilt whenever results change.
function ns.BuildTokens(d)
	if not d or not d.tokens then return end
	for id, pieces in pairs(d.tokens) do
		local results = {}
		for _, p in ipairs(pieces) do
			local it = d.byItem[p]
			if it then for _, row in ipairs(it.results) do
				local copy = {}
				for k, v in pairs(row) do copy[k] = v end
				copy.via = p
				results[#results + 1] = copy
			end end
		end
		table.sort(results, function(a, b)
			local pa, pb = a.pct or -1e9, b.pct or -1e9
			if pa ~= pb then return pa > pb end
			return (a.rank or 99) < (b.rank or 99)
		end)
		d.byItem[id] = { id = id, token = true, pieces = pieces, results = results }
	end
end
-- who soft reserved an item: { { player, via = piece id or nil } }. A token counts its pieces' reserves.
function ns.ReservesFor(itemID, d)
	d = d or ns.data
	local out, seen = {}, {}
	if not d or not d.reserves then return out end
	for _, p in ipairs(d.reserves[itemID] or {}) do
		local via
		if d.tokens and d.tokens[itemID] then
			for _, r in ipairs(p.reserves or {}) do if d.pieceToken[r] == itemID then via = r end end
		end
		if not seen[p] then seen[p] = true; out[#out + 1] = { player = p, via = via } end
	end
	return out
end

-- ---------- the sims part: upgrade results by player ----------
function ns.ParseSims(payload)
	local r = reader(payload)
	if r.byte() ~= 1 then error("version", 0) end
	local strings = {}
	for i = 1, r.uint() do strings[i] = r.str() end
	local function ref() return strings[r.uint() + 1] or "" end
	local out = { all = r.byte() == 1, players = {} }
	for _ = 1, r.uint() do
		local pl = { name = ref(), rows = {} }
		local id = 0
		for k = 1, r.uint() do
			id = id + r.uint()
			local f = r.byte()
			local row = { item = id, simmed = bit(f, 1), tank = bit(f, 2), already = bit(f, 4) }
			local rank = r.uint(); row.rank = rank > 0 and rank or nil
			row.metric = row.simmed and (row.tank and "tps" or "dps") or nil
			if row.simmed then row.pct = r.int() / 10; row.gain = r.int() end
			pl.rows[k] = row
		end
		out.players[#out.players + 1] = pl
	end
	if r.left() ~= 0 then error("Unexpected data at the end of the sims.", 0) end
	return out
end
-- puts results into the raid data (replacing any for the same players); returns how many players were added
function ns.ApplySims(d, sims)
	if not d or not sims then return 0 end
	local n = 0
	for _, pl in ipairs(sims.players) do
		local p = d.byFull and d.byFull[pl.name:lower()]
		if p then
			n = n + 1
			for _, it in ipairs(d.items) do
				for i = #it.results, 1, -1 do if it.results[i].player == p then table.remove(it.results, i) end end
			end
			for _, row in ipairs(pl.rows) do
				local it = d.byItem[row.item]
				if it then
					it.results[#it.results + 1] = { player = p, simmed = row.simmed, tank = row.tank, already = row.already, rank = row.rank, metric = row.metric, pct = row.pct, gain = row.gain }
				end
			end
		end
	end
	if sims.all then d.simsAll = true end
	for _, it in ipairs(d.items) do
		table.sort(it.results, function(a, b)
			local pa, pb = a.pct or -1e9, b.pct or -1e9
			if pa ~= pb then return pa > pb end
			return (a.rank or 99) < (b.rank or 99)
		end)
	end
	ns.BuildTokens(d)
	return n
end
-- my (or one player's) upgrade for an item, if the data has it
function ns.UpgradeFor(itemID, full)
	local d = ns.data
	local it = d and d.byItem[itemID]
	if not it then return nil end
	full = (full or ""):lower():gsub("[%s%-]", "")
	for _, row in ipairs(it.results) do
		if row.player.full:lower():gsub("[%s%-]", "") == full or row.player.name:lower() == full then return row end
	end
end

-- DKP rules, balances and the events the site already has (export version 2)
ns.SLOTS = { "head", "neck", "shoulder", "back", "chest", "wrist", "hands", "waist", "legs", "feet", "finger", "trinket", "weapon_2h", "weapon_1h", "offhand", "ranged", "other" }
function ns.ParseDkp(r, ref)
	if r.byte() ~= 1 then return nil end -- DKP is off on the site
	local function t() return r.int() / 10 end
	local k = { shareAlts = r.byte() == 1 }
	k.onTime = t(); k.onTimeEarly = r.uint(); k.raidEnd = t(); k.bossDefault = t(); k.intervalPoints = t(); k.intervalMinutes = r.uint(); k.standbyPercent = r.uint()
	k.boss = {}
	for _ = 1, r.uint() do local name = ref(); k.boss[name:lower()] = t() end
	k.mode = ({ [0] = "open", "second_price", "static" })[r.byte()] or "second_price"
	k.zeroSum = r.byte() == 1
	k.minBid = t(); k.increment = t(); k.timer = r.uint(); k.antiSnipe = r.uint(); k.osPercent = r.uint(); k.maxNegative = t()
	k.tie = ({ [0] = "roll", "balance", "first" })[r.byte()] or "roll"
	k.showBids = r.byte() == 1
	k.rarePercent = r.uint()
	k.slotPrice = {}
	for _, slot in ipairs(ns.SLOTS) do k.slotPrice[slot] = t() end
	k.maxBalance = t()
	k.prices = {}
	local id = 0
	for _ = 1, r.uint() do
		id = id + r.uint()
		local price, minBid = t(), t()
		k.prices[id] = { price = price >= 0 and price or nil, minBid = minBid >= 0 and minBid or nil }
	end
	k.accounts, k.byName, k.synced = {}, {}, {}
	-- trust: DKP managers (accepted as senders of synced data and points) and who may see everyone's points
	k.open = r.byte() == 1
	k.managers, k.viewers = {}, {}
	for _ = 1, r.uint() do k.managers[(ref() or ""):lower():gsub("[%s%-]", "")] = true end
	for _ = 1, r.uint() do k.viewers[(ref() or ""):lower():gsub("[%s%-]", "")] = true end
	return k
end

-- the private part: balances (all, or just the exporter's own) and the addon events the site has
function ns.ParsePrivate(payload, k)
	local r = reader(payload)
	if r.byte() ~= 1 then error("unknown balances format", 0) end
	local strings = {}
	for i = 1, r.uint() do strings[i] = r.str() end
	local function ref() return strings[r.uint() + 1] or "" end
	local p = { at = r.uint(), viewAll = r.byte() == 1, accounts = {}, byName = {}, synced = {} }
	for i = 1, r.uint() do
		local a = { index = i, balance = r.int() / 10, chars = {} }
		for c = 1, r.uint() do a.chars[c] = ref(); p.byName[a.chars[c]:lower():gsub("[%s%-]", "")] = a end
		a.name = a.chars[1]
		p.accounts[i] = a
	end
	for _ = 1, r.uint() do
		local b = { byte(r.raw(6), 1, 6) }
		p.synced[string.format("%02x%02x%02x%02x%02x%02x", unpack(b))] = true
	end
	if r.left() ~= 0 then error("unexpected data", 0) end
	return p
end

local function adler32(s)
	local a, b = 1, 0
	for i = 1, #s do a = (a + byte(s, i)) % 65521; b = (b + a) % 65521 end
	return b * 65536 + a
end

-- text -> data table, or nil and a message for the player
function ns.Decode(text, LibDeflate)
	LibDeflate = LibDeflate or (LibStub and LibStub("LibDeflate", true))
	if not LibDeflate then return nil, "LibDeflate is missing. Reinstall the addon." end
	text = (text or ""):gsub("%s", "")
	local at = text:find(PREFIX, 1, true)
	if not at then return nil, "That isn't a Nobody's Business export. On the site, open the raid and copy the addon string." end
	local rest = sub(text, at + #PREFIX)
	local q = rest:find('"', 1, true)
	local publicText, privateText = q and sub(rest, 1, q - 1) or rest, q and sub(rest, q + 1) or nil
	local simsText
	local q2 = privateText and privateText:find('"', 1, true)
	if q2 then simsText = sub(privateText, q2 + 1); privateText = sub(privateText, 1, q2 - 1) end
	local function unpackPart(part)
		local raw, err = decode91(part)
		if not raw then return nil, err end
		local payload = LibDeflate:DecompressDeflate(raw)
		if not payload or #payload < 5 then return nil, "The string is incomplete or damaged. Copy it again from the site." end
		local body, tail = sub(payload, 1, -5), sub(payload, -4)
		local b1, b2, b3, b4 = byte(tail, 1, 4)
		if adler32(body) ~= ((b1 * 256 + b2) * 256 + b3) * 256 + b4 then
			return nil, "The string is incomplete or damaged. Copy it again from the site."
		end
		return body
	end
	local body, err = unpackPart(publicText)
	if not body then return nil, err end
	local ok, data = pcall(parse, body)
	if not ok then return nil, "Couldn't read the string: " .. tostring(data) end
	data.publicText = PREFIX .. publicText
	if privateText and privateText ~= "" and data.dkp then
		local pbody, perr = unpackPart(privateText)
		if not pbody then return nil, perr end
		local pok, priv = pcall(ns.ParsePrivate, pbody)
		if not pok then return nil, "Couldn't read the balances: " .. tostring(priv) end
		ns.ApplyPrivate(data.dkp, priv)
		data.privateText = privateText
	end
	if simsText and simsText ~= "" then
		local sbody, serr = unpackPart(simsText)
		if not sbody then return nil, serr end
		local sok, sims = pcall(ns.ParseSims, sbody)
		if not sok then return nil, "Couldn't read the upgrades: " .. tostring(sims) end
		ns.ApplySims(data, sims)
		data.simsText = simsText
	end
	data.length = #text
	return data
end

-- ---------- encoding the addon's DKP log ("!NBL1!") for the site ----------
local ALPHA = {}
for c, v in pairs(VALUE) do ALPHA[v] = char(c) end
local function encode91(bytes)
	local out, n = {}, 0
	local acc, bits = 0, 0
	for i = 1, #bytes do
		acc = acc + byte(bytes, i) * 2 ^ bits; bits = bits + 8
		while bits >= 13 do
			local v = acc % 8192
			acc = (acc - v) / 8192; bits = bits - 13
			n = n + 1; out[n] = ALPHA[v % 91] .. ALPHA[floor(v / 91)]
		end
	end
	if bits > 0 then
		n = n + 1
		out[n] = bits <= 6 and ALPHA[acc] or (ALPHA[acc % 91] .. ALPHA[floor(acc / 91)])
	end
	return concat(out)
end

local function writer()
	local parts, n = {}, 0
	local w = { strings = {}, table = {} }
	local function put(s) n = n + 1; parts[n] = s end
	function w.byte(v) put(char(v % 256)) end
	function w.uint(v)
		v = floor(math.max(v or 0, 0))
		repeat
			local b = v % 128; v = (v - b) / 128
			if v > 0 then b = b + 128 end
			put(char(b))
		until v == 0
	end
	function w.int(v) v = floor((v or 0) + 0.5); if v >= 0 then w.uint(v * 2) else w.uint(-v * 2 - 1) end end
	function w.str(v) v = v or ""; w.uint(#v); put(v) end
	function w.hex(h) for i = 1, 12, 2 do put(char(tonumber(h:sub(i, i + 1), 16) or 0)) end end
	function w.ref(v) -- 0 = none
		if v == nil or v == "" then return 0 end
		if not w.strings[v] then w.table[#w.table + 1] = v; w.strings[v] = #w.table end
		return w.strings[v]
	end
	function w.put(s) put(s) end
	function w.bytes() return concat(parts) end
	return w
end

local KIND = { award = 0, spend = 1, adjust = 2, reversal = 3, loot = 4 }
local REASON = { on_time = 0, boss = 1, raid_end = 2, interval = 3, standby = 4, zero_sum = 5, item = 6, manual = 7, roll = 8, softres = 9, council = 10 }

-- events: { uid (12 hex), kind, reason, amount, at, item, boss, note, reverts, names = {} } -> "!NBL1!..."
-- att (optional): { started = t, list = { { name, first, last, mins, standby } } } → version 2
function ns.EncodeLog(events, recorder, raidId, LibDeflate, att)
	LibDeflate = LibDeflate or (LibStub and LibStub("LibDeflate", true))
	local body = writer()
	body.uint(body.ref(recorder)); body.uint(raidId or 0)
	body.uint(#events)
	for _, e in ipairs(events) do
		body.hex(e.uid); body.byte(KIND[e.kind] or 0); body.byte(REASON[e.reason] or 7)
		body.int((e.amount or 0) * 10); body.uint(e.at or 0); body.uint(e.item or 0)
		body.uint(body.ref(e.boss)); body.uint(body.ref(e.note))
		if e.kind == "reversal" then body.hex(e.reverts) end
		body.uint(#e.names)
		for _, name in ipairs(e.names) do body.uint(body.ref(name)) end
	end
	if att then
		body.uint(att.started or 0); body.uint(#att.list)
		for _, a in ipairs(att.list) do
			body.uint(body.ref(a.name)); body.uint(a.first or 0); body.uint(a.last or 0); body.uint(a.mins or 0); body.uint(a.standby or 0)
		end
	end
	local head = writer()
	head.byte(att and 2 or 1)
	head.uint(#body.table)
	for _, v in ipairs(body.table) do head.str(v) end
	local payload = head.bytes() .. body.bytes()
	local sum = adler32(payload)
	local b4 = sum % 256; sum = (sum - b4) / 256
	local b3 = sum % 256; sum = (sum - b3) / 256
	local b2 = sum % 256; local b1 = (sum - b2) / 256
	payload = payload .. char(b1, b2, b3, b4)
	return "!NBL1!" .. encode91(LibDeflate:CompressDeflate(payload, { level = 9 }))
end

-- the sims part for some players (all = true marks it as everyone's), packed like the site's
function ns.EncodeSims(d, wanted, all, LibDeflate)
	LibDeflate = LibDeflate or (LibStub and LibStub("LibDeflate", true))
	local byPlayer, order = {}, {}
	for _, it in ipairs(d.items) do
		for _, row in ipairs(it.results) do
			local p = row.player
			if not wanted or wanted[p.full:lower():gsub("[%s%-]", "")] then
				if not byPlayer[p] then byPlayer[p] = {}; order[#order + 1] = p end
				local list = byPlayer[p]; list[#list + 1] = { item = it.id, row = row }
			end
		end
	end
	if #order == 0 then return nil end
	local body = writer()
	body.byte(all and 1 or 0)
	body.uint(#order)
	for _, p in ipairs(order) do
		body.uint(body.ref(p.full) - 1)
		local list = byPlayer[p]
		table.sort(list, function(x, y) return x.item < y.item end)
		body.uint(#list)
		local prev = 0
		for _, e in ipairs(list) do
			local row = e.row
			body.uint(e.item - prev); prev = e.item
			body.byte((row.simmed and 1 or 0) + (row.tank and 2 or 0) + (row.already and 4 or 0))
			body.uint(row.rank or 0)
			if row.simmed then body.int((row.pct or 0) * 10); body.int(row.gain or 0) end
		end
	end
	local head = writer()
	head.byte(1)
	head.uint(#body.table)
	for _, v in ipairs(body.table) do head.str(v) end
	local payload = head.bytes() .. body.bytes()
	local sum = adler32(payload)
	local b4 = sum % 256; sum = (sum - b4) / 256
	local b3 = sum % 256; sum = (sum - b3) / 256
	local b2 = sum % 256; local b1 = (sum - b2) / 256
	return encode91(LibDeflate:CompressDeflate(payload .. char(b1, b2, b3, b4), { level = 9 }))
end
-- reads a sims part sent over sync
ns.unpackSims = function(text, LibDeflate)
	LibDeflate = LibDeflate or (LibStub and LibStub("LibDeflate", true))
	local raw = decode91(text or ""); if not raw then return nil end
	local payload = LibDeflate:DecompressDeflate(raw); if not payload or #payload < 5 then return nil end
	local body, tail = sub(payload, 1, -5), sub(payload, -4)
	local b1, b2, b3, b4 = byte(tail, 1, 4)
	if adler32(body) ~= ((b1 * 256 + b2) * 256 + b3) * 256 + b4 then return nil end
	local ok, sims = pcall(ns.ParseSims, body)
	return ok and sims or nil
end

-- put balances into the rules table (also used when balances arrive later by sync)
function ns.ApplyPrivate(k, priv)
	k.accounts, k.byName, k.synced, k.viewAll, k.balancesAt = priv.accounts, priv.byName, priv.synced, priv.viewAll, priv.at
	return k
end
ns.unpackPrivate = function(text, LibDeflate)
	LibDeflate = LibDeflate or (LibStub and LibStub("LibDeflate", true))
	local raw = decode91(text or ""); if not raw then return nil end
	local payload = LibDeflate:DecompressDeflate(raw); if not payload or #payload < 5 then return nil end
	local body, tail = sub(payload, 1, -5), sub(payload, -4)
	local b1, b2, b3, b4 = byte(tail, 1, 4)
	if adler32(body) ~= ((b1 * 256 + b2) * 256 + b3) * 256 + b4 then return nil end
	local ok, priv = pcall(ns.ParsePrivate, body)
	return ok and priv or nil
end

-- reading a log string (events synced from another manager)
local KIND_NAME = { [0] = "award", "spend", "adjust", "reversal", "loot" }
local REASON_NAME = { [0] = "on_time", "boss", "raid_end", "interval", "standby", "zero_sum", "item", "manual", "roll", "softres", "council" }
function ns.DecodeLog(text, LibDeflate)
	LibDeflate = LibDeflate or (LibStub and LibStub("LibDeflate", true))
	local at = (text or ""):find("!NBL1!", 1, true)
	if not at then return nil end
	local raw = decode91(sub(text, at + 6)); if not raw then return nil end
	local payload = LibDeflate:DecompressDeflate(raw); if not payload or #payload < 5 then return nil end
	local body, tail = sub(payload, 1, -5), sub(payload, -4)
	local b1, b2, b3, b4 = byte(tail, 1, 4)
	if adler32(body) ~= ((b1 * 256 + b2) * 256 + b3) * 256 + b4 then return nil end
	local ok, res = pcall(function()
		local r = reader(body)
		local version = r.byte()
		if version ~= 1 and version ~= 2 then error("version", 0) end
		local strings = {}
		for i = 1, r.uint() do strings[i] = r.str() end
		local function ref() local i = r.uint(); return i > 0 and strings[i] or nil end
		local function hex() local b = { byte(r.raw(6), 1, 6) }; return string.format("%02x%02x%02x%02x%02x%02x", unpack(b)) end
		local out = { recorder = ref(), raidId = r.uint(), events = {} }
		for i = 1, r.uint() do
			local e = { uid = hex(), kind = KIND_NAME[r.byte()], reason = REASON_NAME[r.byte()] }
			e.amount = r.int() / 10; e.at = r.uint(); local item = r.uint(); e.item = item > 0 and item or nil
			e.boss = ref(); e.note = ref()
			if e.kind == "reversal" then e.reverts = hex() end
			e.names = {}
			for k = 1, r.uint() do e.names[k] = ref() end
			out.events[i] = e
		end
		if version == 2 then
			out.att = { started = r.uint(), list = {} }
			for i = 1, r.uint() do out.att.list[i] = { name = ref(), first = r.uint(), last = r.uint(), mins = r.uint(), standby = r.uint() } end
		end
		return out
	end)
	return ok and res or nil
end

ns.decode91 = decode91
ns.encode91 = encode91
return ns
