-- Raid combat logging (for Warcraft Logs and the like):
--   auto: turn the combat log on when you enter a raid instance in a raid group, and off when you leave (if we turned it on)
--   warn: a small movable warning while you're in a raid group and the combat log is off, with a button to turn it on
local ADDON, ns = ...
local GOLD = ns.GOLD

local function settings()
	ns.db.combatLog = ns.db.combatLog or { auto = false, warn = true }
	return ns.db.combatLog
end
local function isLogging() return LoggingCombat and LoggingCombat() and true or false end
local function inRaidInstance()
	local inside, kind = IsInInstance()
	return inside and kind == "raid"
end
local function setAdvanced()
	-- Warcraft Logs needs advanced combat logging
	if C_CVar and C_CVar.SetCVar then pcall(C_CVar.SetCVar, "advancedCombatLogging", "1") elseif SetCVar then pcall(SetCVar, "advancedCombatLogging", "1") end
end
function ns.StartCombatLog(quiet)
	if not LoggingCombat then return end
	setAdvanced()
	if not isLogging() then LoggingCombat(true); if not quiet then ns.Print("Combat log on: Logs\\WoWCombatLog.txt") end end
	if ns.UpdateLogWarning then ns.UpdateLogWarning() end
end

-- ---------- the warning ----------
local warn
local function buildWarning()
	local U = ns.ui
	warn = CreateFrame("Frame", "NobodysBusinessLogWarning", UIParent, BackdropTemplateMixin and "BackdropTemplate" or nil)
	warn:SetSize(250, 54); warn:SetFrameStrata("HIGH"); warn:SetClampedToScreen(true)
	U.fill(warn, "BACKGROUND", 0.07, 0.07, 0.09, 0.92):SetAllPoints()
	U.border(warn, 0.85, 0.35, 0.25, 0.9)
	warn:SetMovable(true); warn:EnableMouse(true); warn:RegisterForDrag("LeftButton")
	warn:SetScript("OnDragStart", warn.StartMoving)
	warn:SetScript("OnDragStop", function(self)
		self:StopMovingOrSizing()
		local p, _, rp, x, y = self:GetPoint()
		settings().pos = { p, rp, x, y }
	end)
	local pos = settings().pos
	if pos then warn:SetPoint(pos[1], UIParent, pos[2], pos[3], pos[4]) else warn:SetPoint("TOP", 0, -140) end
	local t = U.text(warn, "GameFontNormal"); t:SetPoint("TOPLEFT", 10, -8); t:SetText("Combat log is off"); t:SetTextColor(1, 0.45, 0.35)
	local s = U.text(warn, "GameFontDisableSmall"); s:SetPoint("TOPLEFT", t, "BOTTOMLEFT", 0, -3); s:SetText("Drag to move")
	local on = U.button(warn, "Turn on", "primary", 76); on:SetHeight(22); on:SetPoint("RIGHT", -28, 0)
	on:SetScript("OnClick", function() ns.StartCombatLog() end)
	local x = CreateFrame("Button", nil, warn, "UIPanelCloseButton"); x:SetSize(22, 22); x:SetPoint("TOPRIGHT", 2, 2)
	x:SetScript("OnClick", function() warn.dismissed = true; warn:Hide() end)
	U.tip(on, "Turn on the combat log", "Writes the raid to Logs\\WoWCombatLog.txt for Warcraft Logs. You can have it switch on by itself: Nobody's Business → Import → Options.")
	warn:Hide()
end
function ns.UpdateLogWarning()
	local st = settings()
	local show = st.warn and IsInRaid() and not isLogging()
	if not show then if warn then warn:Hide(); warn.dismissed = nil end return end
	if not warn then buildWarning() end
	if not warn.dismissed then warn:Show() end
end
function ns.ResetLogWarning() -- back to its first place, and shown again if needed
	settings().pos = nil
	if warn then warn:ClearAllPoints(); warn:SetPoint("TOP", 0, -140); warn.dismissed = nil end
	ns.UpdateLogWarning()
end

-- ---------- automatic logging ----------
local startedByUs = false
local function check()
	local st = settings()
	if st.auto then
		if IsInRaid() and inRaidInstance() then
			if not isLogging() then ns.StartCombatLog(); startedByUs = true end
		elseif startedByUs and isLogging() then
			LoggingCombat(false); startedByUs = false
			ns.Print("Left the raid: combat log off.")
		end
	end
	ns.UpdateLogWarning()
end
ns.CheckCombatLog = check

local ev = CreateFrame("Frame")
for _, e in ipairs({ "PLAYER_LOGIN", "PLAYER_ENTERING_WORLD", "ZONE_CHANGED_NEW_AREA", "GROUP_ROSTER_UPDATE" }) do ev:RegisterEvent(e) end
ev:SetScript("OnEvent", function(_, event)
	if event == "PLAYER_LOGIN" then
		-- /combatlog typed by hand changes the state without an event, so look every few seconds too
		C_Timer.NewTicker(5, function() if ns.db then ns.UpdateLogWarning() end end)
	end
	if ns.db then C_Timer.After(1, check) end
end)
