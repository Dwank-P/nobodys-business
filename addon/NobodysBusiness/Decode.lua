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
	return r
end

local ROLES = { [0] = "tank", "healer", "melee", "ranged" }
local STATUS = { [0] = "signed", "tentative", "late" }

local function bit(flags, b) return floor(flags / b) % 2 == 1 end

local function parse(payload)
	local r = reader(payload)
	if r.byte() ~= 1 then error("This export is from a newer version of the site. Update the addon.", 0) end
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
		counts[i] = r.uint()
		d.items[i] = { id = id, boss = boss > 0 and boss or nil, bossName = boss > 0 and d.bosses[boss] or nil, results = {} }
		d.byItem[id] = d.items[i]
	end
	-- results: column by column, in item order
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
	if r.left() ~= 0 then error("Unexpected data at the end of the string.", 0) end
	return d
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
	local raw, err = decode91(sub(text, at + #PREFIX))
	if not raw then return nil, err end
	local payload = LibDeflate:DecompressDeflate(raw)
	if not payload or #payload < 5 then return nil, "The string is incomplete or damaged. Copy it again from the site." end
	local body, tail = sub(payload, 1, -5), sub(payload, -4)
	local b1, b2, b3, b4 = byte(tail, 1, 4)
	if adler32(body) ~= ((b1 * 256 + b2) * 256 + b3) * 256 + b4 then
		return nil, "The string is incomplete or damaged. Copy it again from the site."
	end
	local ok, data = pcall(parse, body)
	if not ok then return nil, "Couldn't read the string: " .. tostring(data) end
	data.length = #text
	return data
end

ns.decode91 = decode91
return ns
