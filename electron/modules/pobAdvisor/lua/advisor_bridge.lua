-- Headless PoB JSON-RPC bridge for 流放助手 (PoB Build Advisor)
-- Runs inside PathOfBuildingCommunity-Portable using PoB's bundled lua51.dll.
-- Never mutates any file in the user's PoB installation.

io.stdout:setvbuf("no")
io.stderr:setvbuf("no")

package.path = "./?.lua;./lua/?.lua;./lua/?/init.lua;" .. package.path
package.cpath = "./?.dll;" .. package.cpath

local dkjson = require("dkjson")
local ffi = require("ffi")
local pobDir = __HOST_POB_DIR or "."
local logBuffer = {}

ffi.cdef[[
	unsigned long compressBound(unsigned long sourceLen);
	int compress(unsigned char *dest, unsigned long *destLen, const unsigned char *source, unsigned long sourceLen);
	int uncompress(unsigned char *dest, unsigned long *destLen, const unsigned char *source, unsigned long sourceLen);
]]

local zlibOk, zlibLib = pcall(ffi.load, "zlib1")
if not zlibOk then
	zlibOk, zlibLib = pcall(ffi.load, "z")
end

function GetTime()
	return math.floor(os.clock() * 1000)
end

function Deflate(data)
	if not zlibOk or type(data) ~= "string" then return nil end
	local srcLen = #data
	local bound = zlibLib.compressBound(srcLen)
	local dest = ffi.new("unsigned char[?]", bound)
	local destLen = ffi.new("unsigned long[1]", bound)
	if zlibLib.compress(dest, destLen, data, srcLen) ~= 0 then return nil end
	return ffi.string(dest, destLen[0])
end

function Inflate(data)
	if not zlibOk or type(data) ~= "string" then return nil end
	local cap = math.max(#data * 8, 65536)
	for _ = 1, 6 do
		local dest = ffi.new("unsigned char[?]", cap)
		local destLen = ffi.new("unsigned long[1]", cap)
		local rc = zlibLib.uncompress(dest, destLen, data, #data)
		if rc == 0 then
			return ffi.string(dest, destLen[0])
		elseif rc == -5 then -- Z_BUF_ERROR
			cap = cap * 4
		else
			return nil
		end
	end
	return nil
end

-- ---------------------------------------------------------------------------
-- SimpleGraphic Host Stubs (aligned with PoB HeadlessWrapper)
-- ---------------------------------------------------------------------------
local mainObject = nil
local function noop() end

function SetWindowTitle() end
function ConExecute() end
function ConClear() end
function ConPrintf(fmt, ...)
	if type(fmt) == "string" then
		local ok, msg = pcall(string.format, fmt, ...)
		if ok then
			logBuffer[#logBuffer + 1] = msg
			if #logBuffer > 200 then
				table.remove(logBuffer, 1)
			end
		end
	end
end
function ConPrintTable() end
function SetMainObject(obj) mainObject = obj end
function RenderInit() end
function GetScriptPath() return pobDir end
function GetRuntimePath() return pobDir end
function GetUserPath() return pobDir end
function MakeDir() end
function SetDrawLayer() end
function SetDrawColor() end
function DrawImage() end
function DrawImageQuad() end
function DrawString() end
function DrawStringWidth() return 10 end
function DrawStringCursorIndex() return 0 end
function StripEscapes(text)
	return type(text) == "string" and text:gsub("%^%d", ""):gsub("%^x%x%x%x%x%x%x", "") or ""
end
function GetAsyncCount() return 0 end
function GetScreenSize() return 1920, 1080 end
function GetScreenScale() return 1 end
function GetVirtualScreenSize() return 1920, 1080 end
function GetCursorPos() return 0, 0 end
function SetCursorPos() end
function ShowCursor() end
function IsKeyDown() return false end
function Copy() end
function Paste() return "" end
function SetViewport() end
function SetClearColor() end
function GetDPIScaleOverridePercent() return 0 end
function SetDPIScaleOverridePercent() end
function SpawnProcess() end
function OpenURL() end
function LaunchSubScript() return 0 end
function AbortSubScript() end
function IsSubScriptRunning() return false end
function Exit() end
function Restart() end
function TakeScreenshot() end
function SetProfiling() end
function SetForeground() end
function NewImageHandle()
	return {
		Load = noop,
		Unload = noop,
		IsValid = function() return false end,
		IsLoading = function() return false end,
		SetLoadingPriority = noop,
		ImageSize = function() return 1, 1 end,
	}
end

function NewFileSearch(pattern, dirsOnly)
	local entries = __host_list_glob and __host_list_glob(pattern, dirsOnly == true) or {}
	if not entries or #entries == 0 then
		return nil
	end
	local idx = 1
	local handle = {}
	function handle:GetFileName()
		return entries[idx] and entries[idx].name or nil
	end
	function handle:GetFileSize()
		return entries[idx] and entries[idx].size or 0
	end
	function handle:GetFileModifiedTime()
		return entries[idx] and entries[idx].mtime or 0
	end
	function handle:NextFile()
		idx = idx + 1
		return entries[idx] ~= nil
	end
	return handle
end

function LoadModule(fileName, ...)
	if not fileName:match("%.lua$") then
		fileName = fileName .. ".lua"
	end
	local func, err = loadfile(fileName)
	if func then
		return func(...)
	else
		error("LoadModule() error loading '" .. fileName .. "': " .. tostring(err))
	end
end

function PLoadModule(fileName, ...)
	if not fileName:match("%.lua$") then
		fileName = fileName .. ".lua"
	end
	local func, err = loadfile(fileName)
	if func then
		return PCall(func, ...)
	else
		error("PLoadModule() error loading '" .. fileName .. "': " .. tostring(err))
	end
end

function PCall(func, ...)
	local ret = { pcall(func, ...) }
	if ret[1] then
		table.remove(ret, 1)
		return nil, unpack(ret)
	else
		return ret[2]
	end
end

arg = {}

-- ---------------------------------------------------------------------------
-- Bootstrap PoB in Read-Only Headless Mode
-- ---------------------------------------------------------------------------
dofile("Launch.lua")

-- Prevent any network update check or disk writes to Settings.xml
if launch then
	launch.CheckForUpdate = noop
	launch.ApplyUpdate = noop
	launch.DownloadPage = function(_, _, callback)
		if callback then callback(nil, "Disabled in headless advisor") end
	end
end

mainObject:OnInit()
if launch then
	launch.devMode = true
	launch.CheckForUpdate = noop
end
if main then
	main.SaveSettings = noop
	main.showWarnings = false
end

local function runFrames(count)
	for _ = 1, (count or 2) do
		mainObject:OnFrame()
	end
end

runFrames(3)

-- ---------------------------------------------------------------------------
-- Metric Extraction & Helpers
-- ---------------------------------------------------------------------------
local function num(v, fallback)
	local n = tonumber(v)
	if n == nil or n ~= n or n == math.huge or n == -math.huge then
		return fallback or 0
	end
	return n
end

local function scoreMetricsDelta(delta, objective)
	if not delta then return 0 end
	local obj = objective or "balanced"
	local dpsW = obj == "dps" and 0.9 or (obj == "ehp" and 0.25 or 0.6)
	local ehpW = obj == "dps" and 0.1 or (obj == "ehp" and 0.75 or 0.4)
	return num(delta.dpsPct, 0) * dpsW + num(delta.ehpPct, 0) * ehpW
end

local function isArmourEldritchSlot(slotName)
	return slotName == "Helmet" or slotName == "Body Armour" or slotName == "Gloves" or slotName == "Boots"
end

local function itemHasSearing(item)
	if not item then return false end
	if item.cleansing == true or item.searing == true then return true end
	return type(item.raw) == "string" and item.raw:find("Searing Exarch Item", 1, true) ~= nil
end

local function itemHasTangled(item)
	if not item then return false end
	if item.tangle == true or item.tangled == true then return true end
	return type(item.raw) == "string" and item.raw:find("Eater of Worlds Item", 1, true) ~= nil
end

local function itemHasSpecialInfluence(item)
	if not item then return false end
	if item.shaper == true or item.elder == true or item.crusader == true
		or item.basilisk == true or item.eyrie == true or item.adjudicator == true
		or item.hunter == true or item.redeemer == true or item.warlord == true
		or item.synthesised == true then
		return true
	end
	if type(item.raw) == "string" then
		local raw = item.raw
		if raw:find("Shaper Item", 1, true) or raw:find("Elder Item", 1, true)
			or raw:find("Crusader Item", 1, true) or raw:find("Hunter Item", 1, true)
			or raw:find("Redeemer Item", 1, true) or raw:find("Warlord Item", 1, true)
			or raw:find("Synthesised Item", 1, true) then
			return true
		end
	end
	return false
end

local function extractEldritchImplicits(item, slotName)
	local out = {}
	if not item or not isArmourEldritchSlot(slotName) then return out end
	local isUnique = (item.rarity == "UNIQUE" or item.rarity == "RELIC")
	local hasExplicitTags = false
	for _, line in ipairs(item.implicitModLines or {}) do
		if line.exarch or line.eater then
			hasExplicitTags = true
			local text = StripEscapes(line.line or "")
			if text ~= "" then out[#out + 1] = text end
		end
	end
	if not hasExplicitTags and not isUnique and not itemHasSpecialInfluence(item) and (itemHasSearing(item) or itemHasTangled(item)) then
		for _, line in ipairs(item.implicitModLines or {}) do
			local text = StripEscapes(line.line or "")
			if text ~= "" then out[#out + 1] = text end
		end
	end
	return out
end

local function buildKeystoneState(buildObj, ctx)
	local ksSet = {}
	local removedSet = {}
	local addedSet = {}
	if ctx and type(ctx.removeNodes) == "table" then
		for k, v in pairs(ctx.removeNodes) do
			if v then
				local nid = type(k) == "table" and k.id or tonumber(k)
				if nid then removedSet[nid] = true end
			end
		end
	end
	if ctx and type(ctx.addNodes) == "table" then
		for k, v in pairs(ctx.addNodes) do
			if v then
				local node = type(k) == "table" and k or (buildObj and buildObj.spec and buildObj.spec.nodes and buildObj.spec.nodes[tonumber(k)])
				if node and node.id then addedSet[node.id] = node end
			end
		end
	end
	if buildObj and buildObj.spec and buildObj.spec.allocNodes then
		for nid, node in pairs(buildObj.spec.allocNodes) do
			if not removedSet[nid] and node and node.type == "Keystone" and node.dn and node.dn ~= "" then
				ksSet[node.dn] = true
			end
		end
	end
	for nid, node in pairs(addedSet) do
		if not removedSet[nid] and node and node.type == "Keystone" and node.dn and node.dn ~= "" then
			ksSet[node.dn] = true
		end
	end
	local ksList = {}
	for name in pairs(ksSet) do
		ksList[#ksList + 1] = name
	end
	table.sort(ksList)
	return ksList, ksSet, removedSet, addedSet
end

local function isActiveSkillReservation(sk)
	if not sk or not sk.activeEffect or not sk.activeEffect.grantedEffect then return true end
	local ge = sk.activeEffect.grantedEffect
	if ge.support then return true end
	if sk.skillTypes and SkillType and SkillType.ReservationBecomesCost and sk.skillTypes[SkillType.ReservationBecomesCost] then
		return false
	end
	if sk.skillFlags and (sk.skillFlags.aura or sk.skillFlags.herald or sk.skillFlags.banner) then
		return true
	end
	local name = ge.name or ""
	if name:match("^Aspect of ") or name == "Tempest Shield" or name == "Arctic Armour"
		or name == "Blood and Sand" or name == "Flesh and Stone" or name == "Petrified Blood"
		or name == "Precision" or name == "Vitality" or name == "Clarity" then
		return true
	end
	local lvl = sk.activeEffect.grantedEffectLevel
	if lvl and (num(lvl.manaReservationPercent, 0) > 0 or num(lvl.manaReservationFlat, 0) > 0
		or num(lvl.lifeReservationPercent, 0) > 0 or num(lvl.lifeReservationFlat, 0) > 0) then
		return true
	end
	return false
end

local function computeMaxActiveSkillManaCost(player, output, mainSkillManaCost)
	local maxCost = num(mainSkillManaCost, 0)
	if not player or type(player.activeSkillList) ~= "table" then
		return maxCost
	end
	for _, sk in ipairs(player.activeSkillList) do
		if sk and sk.activeEffect and sk.activeEffect.grantedEffect and not sk.activeEffect.grantedEffect.support then
			local sml = sk.skillModList
			local cfg = sk.skillCfg
			local skip = false
			if isActiveSkillReservation(sk) then
				skip = true
			elseif sml and (sml:Flag(cfg, "HasNoCost") or sml:Flag(cfg, "CostLifeInsteadOfMana") or sml:Flag(cfg, "CostESInsteadOfManaOrLife")) then
				skip = true
			elseif sk.skillData and (sk.skillData.triggeredOnDeath or sk.skillData.triggeredBySaviour) then
				skip = true
			end
			if not skip then
				local cost = 0
				if sk == player.mainSkill then
					cost = num(output and output.ManaCost, num(sk.skillData and sk.skillData.manaCost, 0))
				else
					local sdCost = num(sk.skillData and sk.skillData.manaCost, 0)
					local geLvl = sk.activeEffect.grantedEffectLevel
					local baseMana = (geLvl and geLvl.cost and num(geLvl.cost.Mana, 0)) or 0
					if sk.skillTypes and SkillType and SkillType.ReservationBecomesCost and sk.skillTypes[SkillType.ReservationBecomesCost] then
						local resFlat = num((sk.skillData and sk.skillData.manaReservationFlat) or (geLvl and geLvl.manaReservationFlat), 0)
						local resPct = num((sk.skillData and sk.skillData.manaReservationPercent) or (geLvl and geLvl.manaReservationPercent), 0)
						baseMana = baseMana + resFlat + math.floor(num(output and output.Mana, 0) * resPct / 100)
					end
					if baseMana > 0 or sdCost > 0 then
						local mult = sml and num(sml:More(cfg, "SupportManaMultiplier"), 1) or 1
						local flatMod = sml and num(sml:Sum("BASE", cfg, "ManaCost", "Cost"), 0) or 0
						local incMod = sml and num(sml:Sum("INC", cfg, "ManaCost", "Cost"), 0) or 0
						local moreMod = sml and num(sml:More(cfg, "ManaCost", "Cost"), 1) or 1
						local est = math.max(0, math.floor(baseMana * mult * math.max(0, 1 + incMod / 100) * moreMod + flatMod))
						cost = math.max(sdCost, est)
					end
				end
				if cost > maxCost then
					maxCost = cost
				end
			end
		end
	end
	return maxCost
end

local function nodeModBaseSum(node, modName)
	local total = 0
	if node and type(node.modList) == "table" then
		for _, m in ipairs(node.modList) do
			if m and m.name == modName and m.type == "BASE" then
				total = total + num(m.value, 0)
			end
		end
	end
	return total
end

local function serializeShiftTable(tbl)
	if type(tbl) ~= "table" then return nil end
	local dmgTypes = {
		{ poB = "Physical", key = "physical" },
		{ poB = "Fire", key = "fire" },
		{ poB = "Cold", key = "cold" },
		{ poB = "Lightning", key = "lightning" },
		{ poB = "Chaos", key = "chaos" },
	}
	local out = {}
	for _, src in ipairs(dmgTypes) do
		local srcRow = tbl[src.poB]
		if type(srcRow) == "table" then
			local row = {}
			for _, dst in ipairs(dmgTypes) do
				row[dst.key] = num(srcRow[dst.poB], 0)
			end
			out[src.key] = row
		end
	end
	return out
end

local function itemTextMatchesPattern(item, pattern)
	if type(item) ~= "table" then return false end
	local title = StripEscapes(item.title or item.name or ""):lower()
	if title ~= "" and title:find(pattern, 1, false) then
		return true
	end
	local lists = {
		item.explicitModLines,
		item.implicitModLines,
		item.enchantModLines,
		item.scourgeModLines,
		item.crucibleModLines,
	}
	for _, list in ipairs(lists) do
		if type(list) == "table" then
			for _, entry in ipairs(list) do
				local line = StripEscapes(type(entry) == "table" and (entry.line or "") or tostring(entry or "")):lower()
				if line ~= "" and line:find(pattern, 1, false) then
					return true
				end
			end
		end
	end
	return false
end

local function inspectPlayerItemsForMechanics(player)
	local taintedPact = false
	local eternalDamnation = false
	local itemList = player and player.itemList
	if type(itemList) ~= "table" then
		return taintedPact, eternalDamnation
	end
	for _, item in pairs(itemList) do
		if type(item) == "table" then
			if not taintedPact and (
				itemTextMatchesPattern(item, "tainted pact")
				or itemTextMatchesPattern(item, "taking chaos damage over time heals you instead while leeching life")
			) then
				taintedPact = true
			end
			if not eternalDamnation and (
				itemTextMatchesPattern(item, "eternal damnation")
				or itemTextMatchesPattern(item, "gain additional elemental damage reduction equal to half your chaos resistance")
			) then
				eternalDamnation = true
			end
		end
	end
	return taintedPact, eternalDamnation
end

local function itemMayAffectDefenseExemption(item)
	if type(item) ~= "table" then return false end
	local patterns = {
		"taken as",
		"resistance.-zero",
		"resistances are zero",
		"does not affect.-damage taken",
		"chaos damage over time heals",
		"doryani",
		"veil of the night",
		"tainted pact",
		"mahuxotl",
		"dawnbreaker",
		"font of thunder",
		"sublime vision",
		"watcher's eye",
		"eyes of the greatwolf",
		"divine flesh",
		"tempered by war",
		"chaos inoculation",
		"transcendence",
		"cloak of flame",
		"lightning coil",
		"crystal vault",
		"incandescent heart",
		"taste of hate",
		"avian twins",
		"bound by destiny",
		"rat cage",
	}
	for _, pat in ipairs(patterns) do
		if itemTextMatchesPattern(item, pat) then
			return true
		end
	end
	return false
end

local function nodesMayAffectDefenseExemption(nodeSet)
	if type(nodeSet) ~= "table" then return false end
	for node in pairs(nodeSet) do
		if type(node) == "table" then
			if node.type == "Keystone" or node.type == "Socket" then
				return true
			end
			local dn = (node.dn or ""):lower()
			if dn:find("divine flesh", 1, true)
				or dn:find("tempered by war", 1, true)
				or dn:find("chaos inoculation", 1, true)
				or dn:find("transcendence", 1, true) then
				return true
			end
			if type(node.sd) == "table" then
				for _, line in ipairs(node.sd) do
					local lower = tostring(line or ""):lower()
					if lower:find("taken as", 1, true)
						or lower:find("chaos inoculation", 1, true)
						or lower:find("divine flesh", 1, true)
						or lower:find("tempered by war", 1, true)
						or lower:find("resistances are zero", 1, true) then
						return true
					end
				end
			end
		end
	end
	return false
end

local function hasNonMeldingResistMaxOverride(modDB, modName)
	if not modDB or type(modDB.Tabulate) ~= "function" then
		return false
	end
	local ok, list = pcall(modDB.Tabulate, modDB, "OVERRIDE", nil, modName)
	if not ok or type(list) ~= "table" then
		return false
	end
	for _, entry in ipairs(list) do
		local src = entry and entry.mod and tostring(entry.mod.source or "") or ""
		if not src:find("Melding of the Flesh", 1, true) then
			return true
		end
	end
	return false
end

local function extractDefenseMechanics(player, output, ksSet, chaosInoculation)
	local modDB = player and player.modDB or nil
	local hitShift = player and serializeShiftTable(player.damageShiftTable) or nil
	local dotShift = player and serializeShiftTable(player.damageOverTimeShiftTable) or nil

	local ignoreLightningRes = false
	local meldingOfTheFlesh = false
	local armourAppliesToLightning = 0
	local armourAppliesToChaos = 0
	local armourAppliesToFire = 0
	local armourDoesNotApplyToPhys = false
	local fireMaxResToColdLight = false
	local fireResToColdLight = false
	local curseImmune = false
	local chaosDoesNotBypassES = false
	local overrideRes = {}
	local overrideResMax = {}
	local taintedPact, eternalDamnation = inspectPlayerItemsForMechanics(player)

	if modDB then
		ignoreLightningRes = modDB:Flag(nil, "SelfIgnoreLightningResistance") == true
		meldingOfTheFlesh = modDB:Flag(nil, "ElementalResistMaxIsHighestResistMax") == true
		armourAppliesToLightning = num(modDB:Sum("BASE", nil, "ArmourAppliesToLightningDamageTaken"), 0)
		armourAppliesToChaos = num(modDB:Sum("BASE", nil, "ArmourAppliesToChaosDamageTaken"), 0)
		armourAppliesToFire = num(modDB:Sum("BASE", nil, "ArmourAppliesToFireDamageTaken"), 0)
		armourDoesNotApplyToPhys = modDB:Flag(nil, "ArmourDoesNotApplyToPhysicalDamageTaken") == true
		fireMaxResToColdLight = (num(modDB:Sum("BASE", nil, "FireMaxResConvertToCold"), 0) > 0)
			or (num(modDB:Sum("BASE", nil, "FireMaxResConvertToLightning"), 0) > 0)
		fireResToColdLight = (num(modDB:Sum("BASE", nil, "FireResConvertToCold"), 0) > 0)
			or (num(modDB:Sum("BASE", nil, "FireResConvertToLightning"), 0) > 0)

		-- Match PoB CalcDefence.lua:1655-1663 (CurseImmune / AvoidCurse / CurseEffectOnSelf MORE+INC)
		local outCurseEff = (output and output.CurseEffectOnSelf ~= nil) and num(output.CurseEffectOnSelf, 100) or nil
		local outCurseAvoid = (output and output.CurseAvoidChance ~= nil) and num(output.CurseAvoidChance, 0) or nil
		local computedCurseEff = num(modDB:More(nil, "CurseEffectOnSelf"), 1) * (100 + num(modDB:Sum("INC", nil, "CurseEffectOnSelf"), 0))
		curseImmune = (modDB:Flag(nil, "CurseImmune") == true)
			or (outCurseEff ~= nil and outCurseEff <= 0)
			or (outCurseAvoid ~= nil and outCurseAvoid >= 100)
			or (computedCurseEff <= 0)

		-- Match PoB CalcDefence.lua:2365 & ModParser.lua:4831,5251 (ChaosNotBypassEnergyShield)
		chaosDoesNotBypassES = (modDB:Flag(nil, "ChaosNotBypassEnergyShield") == true)
			or (num(modDB:Sum("BASE", nil, "ChaosEnergyShieldBypass"), 0) <= -100)
			or (output and output.ChaosEnergyShieldBypass ~= nil and num(output.ChaosEnergyShieldBypass, 100) <= 0)

		local ovChaosMax = modDB:Override(nil, "ChaosResistMax")
		for _, pair in ipairs({ { "Fire", "fire" }, { "Cold", "cold" }, { "Lightning", "lightning" }, { "Chaos", "chaos" } }) do
			local ov = modDB:Override(nil, pair[1] .. "Resist")
			if ov ~= nil then overrideRes[pair[2]] = num(ov, 0) end
			local modMaxName = pair[1] .. "ResistMax"
			local ovMax = modDB:Override(nil, modMaxName)
			if ovMax ~= nil then
				-- PoB injects synthetic elem.."ResistMax" OVERRIDE for Melding of the Flesh (CalcDefence.lua:590);
				-- do not expose Melding's synthetic override as a Loreweave max-res lock unless a real non-Melding override exists.
				if pair[2] ~= "chaos" and meldingOfTheFlesh and ovChaosMax == nil and not hasNonMeldingResistMaxOverride(modDB, modMaxName) then
					-- skip synthetic Melding override
				else
					overrideResMax[pair[2]] = num(ovMax, 0)
				end
			end
		end
	end

	local divineFlesh = (ksSet and ksSet["Divine Flesh"] == true)
		or (hitShift and hitShift.fire and hitShift.cold and hitShift.lightning
			and num(hitShift.fire.chaos, 0) >= 49 and num(hitShift.cold.chaos, 0) >= 49 and num(hitShift.lightning.chaos, 0) >= 49)
	local temperedByWar = (ksSet and ksSet["Tempered by War"] == true)
	local transcendence = (ksSet and ksSet["Transcendence"] == true)
		or (armourAppliesToFire > 0 and armourDoesNotApplyToPhys)

	local exemptResists = {}
	local function addExempt(k)
		exemptResists[#exemptResists + 1] = k
	end
	if (overrideRes.fire == 0) or (hitShift and hitShift.fire and num(hitShift.fire.fire, 100) <= 0.5) then
		addExempt("fire")
	end
	if (overrideRes.cold == 0) or (hitShift and hitShift.cold and num(hitShift.cold.cold, 100) <= 0.5) then
		addExempt("cold")
	end
	if ignoreLightningRes or (overrideRes.lightning == 0) or (hitShift and hitShift.lightning and num(hitShift.lightning.lightning, 100) <= 0.5) then
		addExempt("lightning")
	end
	local chaosFullShift = (hitShift and hitShift.chaos and num(hitShift.chaos.chaos, 100) <= 0.5)
		and (dotShift and dotShift.chaos and num(dotShift.chaos.chaos, 100) <= 0.5)
	if chaosInoculation or taintedPact or (overrideRes.chaos == 0) or chaosFullShift then
		addExempt("chaos")
	end

	return {
		damageShift = (hitShift or dotShift) and { hit = hitShift, dot = dotShift } or nil,
		ignoreLightningRes = ignoreLightningRes,
		meldingOfTheFlesh = meldingOfTheFlesh,
		divineFlesh = divineFlesh == true,
		temperedByWar = temperedByWar == true,
		transcendence = transcendence == true,
		taintedPact = taintedPact == true,
		eternalDamnation = eternalDamnation == true,
		armourAppliesToLightning = armourAppliesToLightning,
		armourAppliesToChaos = armourAppliesToChaos,
		armourAppliesToFire = armourAppliesToFire,
		armourDoesNotApplyToPhys = armourDoesNotApplyToPhys,
		fireMaxResToColdLight = fireMaxResToColdLight,
		fireResToColdLight = fireResToColdLight,
		curseImmune = curseImmune,
		chaosDoesNotBypassES = chaosDoesNotBypassES,
		overrideRes = overrideRes,
		overrideResMax = overrideResMax,
		exemptResists = exemptResists,
	}
end

local function compactDefenseMechanics(dm)
	if type(dm) ~= "table" then return nil end
	local out = {
		exemptResists = dm.exemptResists or {},
	}
	if dm.ignoreLightningRes then out.ignoreLightningRes = true end
	if dm.divineFlesh then out.divineFlesh = true end
	if dm.taintedPact then out.taintedPact = true end
	if type(dm.overrideRes) == "table" and next(dm.overrideRes) ~= nil then
		out.overrideRes = dm.overrideRes
	end
	return out
end

local function evalDefenseMechanicsForOverride(buildObj, override, ksSet)
	local calcsMod = buildObj and buildObj.calcsTab and buildObj.calcsTab.calcs
	if not calcsMod or not calcsMod.initEnv or not calcsMod.perform then
		return nil
	end
	local okEnv, env = pcall(calcsMod.initEnv, buildObj, "CALCULATOR", override)
	if not okEnv or not env then
		return nil
	end
	env.triggerSourceCache = {}
	local okPerf = pcall(calcsMod.perform, env)
	if not okPerf or not env.player then
		return nil
	end
	local p = env.player
	local out = p.output or {}
	local ci = false
	if out.ChaosInoculation ~= nil then
		ci = out.ChaosInoculation == true
	elseif p.modDB then
		ci = (p.modDB:Flag(nil, "ChaosInoculation") == true) or (num(out.Life, 0) == 1)
	else
		ci = (num(out.Life, 0) == 1) or (ksSet and ksSet["Chaos Inoculation"] == true)
	end
	return compactDefenseMechanics(extractDefenseMechanics(p, out, ksSet, ci))
end

local function exemptListEqual(a, b)
	local la = type(a) == "table" and a or {}
	local lb = type(b) == "table" and b or {}
	if #la ~= #lb then return false end
	local setA = {}
	for _, k in ipairs(la) do setA[k] = true end
	for _, k in ipairs(lb) do
		if not setA[k] then return false end
	end
	return true
end

local function isResistExemptInMetrics(metrics, key)
	local dm = metrics and metrics.defenseMechanics
	if not dm or type(dm.exemptResists) ~= "table" then return false end
	for _, k in ipairs(dm.exemptResists) do
		if k == key then return true end
	end
	return false
end

local function extractMetrics(output, buildObj, ctx)
	output = output or {}
	local fullDps = num(output.FullDPS, 0)
	local combinedDps = num(output.CombinedDPS, 0)
	local totalDps = num(output.TotalDPS, 0)
	local totalDotDps = num(output.TotalDotDPS, 0)
	local minionCombined = output.Minion and num(output.Minion.CombinedDPS, num(output.Minion.TotalDPS, 0)) or 0
	local minionLimit = num(output.ActiveMinionLimit, 0)
	local spectreLimit = num(output.ActiveSpectreLimit, 0)
	local configuredSpectreCount = (buildObj and type(buildObj.spectreList) == "table") and #buildObj.spectreList or 0
	local playerDps = combinedDps > 0 and combinedDps or (totalDps + totalDotDps)
	local activeDpsField = "CombinedDPS"
	local primaryDps = playerDps
	if fullDps > 0 then
		activeDpsField = "FullDPS"
		primaryDps = fullDps
	elseif minionCombined > playerDps then
		activeDpsField = "MinionDPS"
		primaryDps = minionCombined
	end
	local ehp = num(output.TotalEHP, 0)
	if ehp == math.huge or ehp > 1e12 then
		ehp = num(output.Life, 0) + num(output.EnergyShield, 0)
	end

	local player = buildObj and buildObj.calcsTab and buildObj.calcsTab.mainEnv and buildObj.calcsTab.mainEnv.player or nil
	local isMainOutput = (buildObj and buildObj.calcsTab and output == buildObj.calcsTab.mainOutput) == true
	local mainSkillManaCost = 0
	local triggerRate = num(output.SkillTriggerRate_used, num(output.TriggerRateCap, 0))
	local manaEfficiency = 0

	local curseLimit = num(output.EnemyCurseLimit, 0)
	local totemLimit = num(output.ActiveTotemLimit, 0)
	local brandLimit = num(output.ActiveBrandLimit, 0)
	local zombieLimit = num(output.ActiveZombieLimit, 0)
	local skeletonLimit = num(output.ActiveSkeletonLimit, 0)
	local golemLimit = num(output.ActiveGolemLimit, 0)

	if player then
		local mainSkill = player.mainSkill
		if mainSkill and mainSkill.skillData then
			mainSkillManaCost = num(output.ManaCost, num(mainSkill.skillData.manaCost, 0))
		end
		manaEfficiency = num(player.ManaEfficiency, 0)
		if manaEfficiency == 0 and player.modDB then
			manaEfficiency = num(player.modDB:Sum("INC", nil, "ManaReservationEfficiency", "ReservationEfficiency"), 0)
		end
		if curseLimit <= 0 and player.modDB then
			curseLimit = num(player.modDB:Sum("BASE", nil, "EnemyCurseLimit"), 0)
		end
		if brandLimit <= 0 and player.modDB then
			brandLimit = num(player.modDB:Sum("BASE", nil, "ActiveBrandLimit"), 0)
		end
		if player.activeSkillList then
			for _, sk in ipairs(player.activeSkillList) do
				if sk and sk.skillModList then
					if spectreLimit <= 0 and sk.skillFlags and sk.skillFlags.spectre then
						local lim = num(sk.skillModList:Sum("BASE", sk.skillCfg, "ActiveSpectreLimit"), 0)
						if lim > spectreLimit then spectreLimit = lim end
					end
					if totemLimit <= 0 and sk.skillFlags and sk.skillFlags.totem then
						local lim = num(sk.skillModList:Sum("BASE", sk.skillCfg, "ActiveTotemLimit", "ActiveBallistaLimit"), 0)
						if lim > totemLimit then totemLimit = lim end
					end
					if sk.minion and sk.minion.minionData then
						local limName = sk.minion.minionData.limit
						if limName == "ActiveZombieLimit" and zombieLimit <= 0 then
							zombieLimit = math.max(zombieLimit, num(sk.skillModList:Sum("BASE", sk.skillCfg, "ActiveZombieLimit"), 0))
						elseif limName == "ActiveSkeletonLimit" and skeletonLimit <= 0 then
							skeletonLimit = math.max(skeletonLimit, num(sk.skillModList:Sum("BASE", sk.skillCfg, "ActiveSkeletonLimit"), 0))
						elseif limName == "ActiveGolemLimit" and golemLimit <= 0 then
							golemLimit = math.max(golemLimit, num(sk.skillModList:Sum("BASE", sk.skillCfg, "ActiveGolemLimit"), 0))
						end
					end
				end
			end
		end
		if zombieLimit <= 0 and player.modDB then
			zombieLimit = num(player.modDB:Sum("BASE", nil, "ActiveZombieLimit"), 0)
		end
		if skeletonLimit <= 0 and player.modDB then
			skeletonLimit = num(player.modDB:Sum("BASE", nil, "ActiveSkeletonLimit"), 0)
		end
		if golemLimit <= 0 and player.modDB then
			golemLimit = num(player.modDB:Sum("BASE", nil, "ActiveGolemLimit"), 0)
		end
		if totemLimit <= 0 and player.modDB then
			totemLimit = num(player.modDB:Sum("BASE", nil, "ActiveTotemLimit", "ActiveBallistaLimit"), 0)
		end
	end

	local allocatedKeystones, ksSet, removedSet, addedSet = buildKeystoneState(buildObj, ctx)

	-- Adjust off-skill limits when evaluating speculative node add/remove overrides
	if ctx and not isMainOutput then
		local function deltaForMod(modName)
			local d = 0
			if buildObj and buildObj.spec and buildObj.spec.nodes then
				for nid in pairs(removedSet) do
					d = d - nodeModBaseSum(buildObj.spec.nodes[nid], modName)
				end
			end
			for _, node in pairs(addedSet) do
				d = d + nodeModBaseSum(node, modName)
			end
			return d
		end
		if num(output.ActiveZombieLimit, 0) <= 0 and zombieLimit > 0 then
			zombieLimit = math.max(0, zombieLimit + deltaForMod("ActiveZombieLimit"))
		end
		if num(output.ActiveSkeletonLimit, 0) <= 0 and skeletonLimit > 0 then
			skeletonLimit = math.max(0, skeletonLimit + deltaForMod("ActiveSkeletonLimit"))
		end
		if num(output.ActiveGolemLimit, 0) <= 0 and golemLimit > 0 then
			golemLimit = math.max(0, golemLimit + deltaForMod("ActiveGolemLimit"))
		end
		if num(output.ActiveSpectreLimit, 0) <= 0 and spectreLimit > 0 then
			spectreLimit = math.max(0, spectreLimit + deltaForMod("ActiveSpectreLimit"))
		end
		if num(output.ActiveBrandLimit, 0) <= 0 and brandLimit > 0 then
			brandLimit = math.max(0, brandLimit + deltaForMod("ActiveBrandLimit"))
		end
	end

	local lifeVal = num(output.Life, 0)
	local lifeUnreserved = num(output.LifeUnreserved, 0)
	local esVal = num(output.EnergyShield, 0)
	local manaVal = num(output.Mana, 0)
	local manaUnreserved = num(output.ManaUnreserved, 0)

	local mainModDB = player and player.modDB or nil
	local chaosInoculation = false
	if output.ChaosInoculation ~= nil then
		chaosInoculation = output.ChaosInoculation == true
	elseif isMainOutput and mainModDB then
		chaosInoculation = mainModDB:Flag(nil, "ChaosInoculation") or (lifeVal == 1)
	else
		chaosInoculation = (lifeVal == 1) or (ksSet["Chaos Inoculation"] == true)
	end

	local eldritchBattery = false
	if output.EnergyShieldProtectsMana ~= nil then
		eldritchBattery = output.EnergyShieldProtectsMana == true
	elseif output.ManaCostPayablePool ~= nil and esVal > 1 then
		eldritchBattery = (num(output.ManaCostPayablePool, 0) > manaUnreserved + 1)
	elseif isMainOutput and mainModDB then
		eldritchBattery = mainModDB:Flag(nil, "EnergyShieldProtectsMana") or false
	else
		local mainEB = (mainModDB and mainModDB:Flag(nil, "EnergyShieldProtectsMana")) or false
		if ksSet["Eldritch Battery"] then
			eldritchBattery = true
		elseif mainEB then
			-- Check if Eldritch Battery keystone was explicitly removed in ctx
			local removedEB = false
			if buildObj and buildObj.spec and buildObj.spec.nodes then
				for nid in pairs(removedSet) do
					local rn = buildObj.spec.nodes[nid]
					if rn and rn.dn == "Eldritch Battery" then removedEB = true; break end
				end
			end
			eldritchBattery = not removedEB
		end
	end

	local bloodMagic = false
	if isMainOutput and mainModDB then
		bloodMagic = mainModDB:Flag(nil, "BloodMagic") or false
	else
		local mainBM = (mainModDB and mainModDB:Flag(nil, "BloodMagic")) or false
		if ksSet["Blood Magic"] then
			bloodMagic = true
		elseif manaVal == 0 and lifeVal > 1 and num(output.LifeCost, 0) > 0 then
			bloodMagic = true
		elseif mainBM then
			local removedBM = false
			if buildObj and buildObj.spec and buildObj.spec.nodes then
				for nid in pairs(removedSet) do
					local rn = buildObj.spec.nodes[nid]
					if rn and rn.dn == "Blood Magic" then removedBM = true; break end
				end
			end
			bloodMagic = not removedBM
		end
	end

	local effectiveCastPool = manaUnreserved
	if bloodMagic then
		effectiveCastPool = lifeUnreserved
	elseif eldritchBattery then
		effectiveCastPool = manaUnreserved + esVal
	end

	local maxActiveSkillManaCost = computeMaxActiveSkillManaCost(player, output, mainSkillManaCost)
	local defenseMechanics = nil
	if ctx and ctx.defenseMechanics ~= nil then
		defenseMechanics = ctx.defenseMechanics
	elseif isMainOutput or (ctx and ctx.fullDefenseMechanics == true) then
		defenseMechanics = extractDefenseMechanics(player, output, ksSet, chaosInoculation)
	elseif ctx and ctx.overrideForDefense then
		defenseMechanics = evalDefenseMechanicsForOverride(buildObj, ctx.overrideForDefense, ksSet)
			or compactDefenseMechanics(extractDefenseMechanics(player, output, ksSet, chaosInoculation))
	else
		defenseMechanics = compactDefenseMechanics(extractDefenseMechanics(player, output, ksSet, chaosInoculation))
	end

	return {
		activeDpsField = activeDpsField,
		primaryDps = primaryDps,
		fullDps = fullDps,
		combinedDps = combinedDps,
		minionDps = minionCombined,
		activeMinionLimit = minionLimit,
		spectreLimit = spectreLimit,
		configuredSpectreCount = configuredSpectreCount,
		curseLimit = curseLimit,
		totemLimit = totemLimit,
		zombieLimit = zombieLimit,
		skeletonLimit = skeletonLimit,
		golemLimit = golemLimit,
		brandLimit = brandLimit,
		totalDps = totalDps,
		totalDotDps = totalDotDps,
		ehp = ehp,
		life = lifeVal,
		lifeUnreserved = lifeUnreserved,
		energyShield = esVal,
		ward = num(output.Ward, 0),
		mana = manaVal,
		manaReserved = num(output.ManaReserved, 0),
		manaReservedPct = num(output.ManaReservedPercent, 0),
		manaUnreserved = manaUnreserved,
		manaUnreservedPct = num(output.ManaUnreservedPercent, 0),
		manaEfficiency = manaEfficiency,
		manaCost = mainSkillManaCost,
		maxActiveSkillManaCost = maxActiveSkillManaCost,
		effectiveCastPool = effectiveCastPool,
		allocatedKeystones = allocatedKeystones,
		armour = num(output.Armour, 0),
		evasion = num(output.Evasion, 0),
		fireRes = num(output.FireResist, 0),
		coldRes = num(output.ColdResist, 0),
		lightningRes = num(output.LightningResist, 0),
		chaosRes = num(output.ChaosResist, 0),
		fireResMax = num(output.FireResistMax, 75),
		coldResMax = num(output.ColdResistMax, 75),
		lightningResMax = num(output.LightningResistMax, 75),
		chaosResMax = num(output.ChaosResistMax, 75),
		fireResOverCap = num(output.FireResistOverCap, 0),
		coldResOverCap = num(output.ColdResistOverCap, 0),
		lightningResOverCap = num(output.LightningResistOverCap, 0),
		chaosResOverCap = num(output.ChaosResistOverCap, 0),
		spellSuppressionChance = num(output.SpellSuppressionChance, 0),
		hitChance = num(output.HitChance, 100),
		critChance = num(output.CritChance, 0),
		critMultiplier = num(output.CritMultiplier, 1.5),
		attackBlockChance = num(output.EffectiveBlockChance, num(output.BlockChance, 0)),
		spellBlockChance = num(output.EffectiveSpellBlockChance, num(output.SpellBlockChance, 0)),
		physMaxHit = num(output.PhysicalMaximumHitTaken, 0),
		fireMaxHit = num(output.FireMaximumHitTaken, 0),
		coldMaxHit = num(output.ColdMaximumHitTaken, 0),
		lightningMaxHit = num(output.LightningMaximumHitTaken, 0),
		chaosMaxHit = num(output.ChaosMaximumHitTaken, 0),
		str = num(output.Str, 0),
		dex = num(output.Dex, 0),
		int = num(output.Int, 0),
		reqStr = num(output.ReqStr, 0),
		reqDex = num(output.ReqDex, 0),
		reqInt = num(output.ReqInt, 0),
		speed = num(output.Speed, 0),
		triggerRate = triggerRate,
		energyShieldRecharge = num(output.EnergyShieldRecharge, 0),
		lifeRegen = num(output.LifeRegenRecovery, num(output.LifeRegen, 0)),
		chaosInoculation = chaosInoculation,
		eldritchBattery = eldritchBattery,
		bloodMagic = bloodMagic,
		defenseMechanics = defenseMechanics,
	}
end

local function isHardConstraintBroken(before, after, configuredSpectres, opts)
	if not before or not after then return false end
	opts = opts or {}
	-- 1. Core life/mana model break
	if before.chaosInoculation and not after.chaosInoculation then return true, "CI_LOST" end
	if before.bloodMagic and not after.bloodMagic then return true, "BM_LOST" end
	-- 2. Negative unreserved mana or insufficient cast pool (EB protection)
	if before.manaUnreserved >= 0 and after.manaUnreserved < -0.5 then return true, "MANA_NEGATIVE" end
	local reqBeforeCost = math.max(num(before.manaCost, 0), num(before.maxActiveSkillManaCost, 0))
	local reqAfterCost = math.max(num(after.manaCost, 0), num(after.maxActiveSkillManaCost, 0))
	if not after.bloodMagic and reqAfterCost > 0 and after.effectiveCastPool < reqAfterCost
		and (before.effectiveCastPool >= reqBeforeCost or before.eldritchBattery) then
		return true, "MANA_INSUFFICIENT"
	end
	-- 3. Limit regressions
	local cfgSpec = tonumber(configuredSpectres) or num(before.configuredSpectreCount, 0)
	if cfgSpec > 0 and before.spectreLimit > 0 and after.spectreLimit < math.min(before.spectreLimit, cfgSpec) then
		return true, "SPECTRE_LIMIT_DROP"
	end
	if before.curseLimit > 0 and after.curseLimit < before.curseLimit then
		return true, "CURSE_LIMIT_DROP"
	end
	if before.totemLimit > 1 and after.totemLimit < before.totemLimit then
		return true, "TOTEM_LIMIT_DROP"
	end
	if before.zombieLimit > 0 and after.zombieLimit < before.zombieLimit then
		return true, "ZOMBIE_LIMIT_DROP"
	end
	if before.skeletonLimit > 0 and after.skeletonLimit < before.skeletonLimit then
		return true, "SKELETON_LIMIT_DROP"
	end
	if before.golemLimit > 0 and after.golemLimit < before.golemLimit then
		return true, "GOLEM_LIMIT_DROP"
	end
	if before.brandLimit > 0 and after.brandLimit < before.brandLimit then
		return true, "BRAND_LIMIT_DROP"
	end
	-- 4. Attribute requirements (unless explicitly skipped)
	if not opts.ignoreAttributes then
		if after.str < after.reqStr and (before.str >= before.reqStr or (after.reqStr - after.str) > (before.reqStr - before.str)) then
			return true, "STR_DEFICIT"
		end
		if after.dex < after.reqDex and (before.dex >= before.reqDex or (after.reqDex - after.dex) > (before.reqDex - before.dex)) then
			return true, "DEX_DEFICIT"
		end
		if after.int < after.reqInt and (before.int >= before.reqInt or (after.reqInt - after.int) > (before.reqInt - before.int)) then
			return true, "INT_DEFICIT"
		end
	end
	-- 5. Resistance cap break (evaluate post-change `after` exemptions; block lost exemptions!)
	if not opts.ignoreResists then
		local function checkEleRes(key, bRes, bMax, aRes, aMax, code)
			if isResistExemptInMetrics(after, key) then
				return false
			end
			if isResistExemptInMetrics(before, key) then
				if aRes < aMax - 0.5 then
					return true, code
				end
				return false
			end
			if bRes >= bMax - 0.5 and aRes < aMax - 0.5 then
				return true, code
			end
			return false
		end
		local bFire, cFire = checkEleRes("fire", before.fireRes, before.fireResMax, after.fireRes, after.fireResMax, "FIRE_RES_UNCAP")
		if bFire then return true, cFire end
		local bCold, cCold = checkEleRes("cold", before.coldRes, before.coldResMax, after.coldRes, after.coldResMax, "COLD_RES_UNCAP")
		if bCold then return true, cCold end
		local bLight, cLight = checkEleRes("lightning", before.lightningRes, before.lightningResMax, after.lightningRes, after.lightningResMax, "LIGHTNING_RES_UNCAP")
		if bLight then return true, cLight end
		if not isResistExemptInMetrics(after, "chaos") and not after.chaosInoculation
			and isResistExemptInMetrics(before, "chaos") and not before.chaosInoculation then
			if after.chaosRes < 0 then
				return true, "CHAOS_RES_UNCAP"
			end
		end
	end
	return false, nil
end

local function computeDelta(before, after)
	local dpsDiff = after.primaryDps - before.primaryDps
	local dpsPct = before.primaryDps > 0 and (dpsDiff / before.primaryDps * 100) or 0
	local ehpDiff = after.ehp - before.ehp
	local ehpPct = before.ehp > 0 and (ehpDiff / before.ehp * 100) or 0
	return {
		dpsDiff = dpsDiff,
		dpsPct = dpsPct,
		ehpDiff = ehpDiff,
		ehpPct = ehpPct,
		lifeDiff = after.life - before.life,
		esDiff = after.energyShield - before.energyShield,
		physMaxHitDiff = after.physMaxHit - before.physMaxHit,
		chaosResDiff = after.chaosRes - before.chaosRes,
		fireResDiff = after.fireRes - before.fireRes,
		coldResDiff = after.coldRes - before.coldRes,
		lightningResDiff = after.lightningRes - before.lightningRes,
		suppressionDiff = after.spellSuppressionChance - before.spellSuppressionChance,
		hitChanceDiff = after.hitChance - before.hitChance,
		triggerRateDiff = after.triggerRate - before.triggerRate,
	}
end

local currentBuildXml = nil

local function getBuild()
	return main.modes["BUILD"]
end

local function flushBuild()
	local b = getBuild()
	if not b then return end
	b.buildFlag = true
	b:OnFrame({})
	if b.buildFlag then
		b:OnFrame({})
	end
end

local function applySkillOverridesToBuild(b, skillOverrides)
	if type(skillOverrides) ~= "table" or not b or not b.skillsTab or not b.skillsTab.socketGroupList then
		return
	end
	for _, ov in ipairs(skillOverrides) do
		local group = b.skillsTab.socketGroupList[tonumber(ov.groupIndex)]
		if group and group.gemList then
			local gem = group.gemList[tonumber(ov.gemIndex)]
			if gem then
				if ov.enabled ~= nil then gem.enabled = ov.enabled == true end
				if ov.enableGlobal1 ~= nil then gem.enableGlobal1 = ov.enableGlobal1 == true end
				if ov.enableGlobal2 ~= nil then gem.enableGlobal2 = ov.enableGlobal2 == true end
			end
		end
	end
end

local function applyMinionConfigToBuild(b, minionConfig)
	if type(minionConfig) ~= "table" or not b then return end

	-- 1. Configure Spectres (native b.spectreList + Raise Spectre skillMinion)
	local spectres = minionConfig.spectres
	if type(spectres) == "table" and #spectres > 0 then
		local validIds = {}
		local seen = {}
		for _, id in ipairs(spectres) do
			if type(id) == "string" and b.data and b.data.spectres and b.data.spectres[id] and not seen[id] then
				seen[id] = true
				validIds[#validIds + 1] = id
			end
		end
		if #validIds > 0 then
			b.spectreList = validIds
			-- Find existing Raise Spectre gem(s)
			local existingGroups = {}
			if b.skillsTab and b.skillsTab.socketGroupList then
				for gIdx, group in ipairs(b.skillsTab.socketGroupList) do
					if group.enabled ~= false and group.gemList then
						for _, gem in ipairs(group.gemList) do
							if gem.enabled ~= false and gem.gemData and gem.gemData.name and gem.gemData.name:match("^Raise Spectre") then
								existingGroups[#existingGroups + 1] = { group = group, gem = gem, gIdx = gIdx }
							end
						end
					end
				end
			end

			local templateLevel = existingGroups[1] and existingGroups[1].gem.level or 20
			local spectreGemData = existingGroups[1] and existingGroups[1].gem.gemData or nil
			if not spectreGemData and b.data and b.data.gems then
				for _, gd in pairs(b.data.gems) do
					if gd.name == "Raise Spectre" then spectreGemData = gd; break end
				end
			end

			local startExtra = 1
			if existingGroups[1] then
				existingGroups[1].gem.skillMinion = validIds[1]
				existingGroups[1].gem.skillMinionCalcs = validIds[1]
				startExtra = 2
			end
			-- Add auxiliary Raise Spectre socket groups so multiple support spectres all apply their auras/buffs
			if spectreGemData and b.skillsTab and b.skillsTab.socketGroupList then
				for i = startExtra, #validIds do
					local sid = validIds[i]
					local auxGem = {
						nameSpec = spectreGemData.name,
						gemData = spectreGemData,
						gemId = spectreGemData.id,
						level = templateLevel,
						quality = 0,
						enabled = true,
						enableGlobal1 = true,
						enableGlobal2 = false,
						count = 1,
						skillMinion = sid,
						skillMinionCalcs = sid,
					}
					b.skillsTab.socketGroupList[#b.skillsTab.socketGroupList + 1] = {
						label = "Advisor Spectre: " .. (b.data.spectres[sid].name or sid),
						enabled = true,
						includeInFullDPS = false,
						gemList = { auxGem },
					}
				end
			end
		end
	end

	-- 2. Configure Animate Guardian (native ItemSet + skillMinionItemSet)
	local ag = minionConfig.animateGuardian
	if type(ag) == "table" and ag.enabled == true and type(ag.rawItems) == "table" then
		local hasAnyItem = false
		for _ in pairs(ag.rawItems) do hasAnyItem = true; break end
		if hasAnyItem and b.itemsTab then
			local agSet = b.itemsTab:NewItemSet()
			agSet.title = "Animate Guardian (Advisor)"
			if b.itemsTab.itemSetOrderList then
				b.itemsTab.itemSetOrderList[#b.itemsTab.itemSetOrderList + 1] = agSet.id
			end
			for slotName, rawText in pairs(ag.rawItems) do
				if type(rawText) == "string" and #rawText > 10 and agSet[slotName] then
					local okItem, item = pcall(function()
						local it = new("Item"):Item(rawText)
						if not it or not it.base then error("invalid AG item") end
						it:NormaliseQuality()
						return it
					end)
					if okItem and item then
						b.itemsTab:AddItem(item, true)
						agSet[slotName].selItemId = item.id
					end
				end
			end

			-- Bind existing Animate Guardian gem (or add an auxiliary gem if enabled without one)
			local bound = false
			if b.skillsTab and b.skillsTab.socketGroupList then
				for _, group in ipairs(b.skillsTab.socketGroupList) do
					if group.enabled ~= false and group.gemList then
						for _, gem in ipairs(group.gemList) do
							if gem.enabled ~= false and gem.gemData and gem.gemData.name and gem.gemData.name:match("^Animate Guardian") then
								gem.skillMinionItemSet = agSet.id
								gem.skillMinionItemSetCalcs = agSet.id
								bound = true
							end
						end
					end
				end
			end
			if not bound and b.data and b.data.gems and b.skillsTab and b.skillsTab.socketGroupList then
				local agGemData = nil
				for _, gd in pairs(b.data.gems) do
					if gd.name == "Animate Guardian" then agGemData = gd; break end
				end
				if agGemData then
					b.skillsTab.socketGroupList[#b.skillsTab.socketGroupList + 1] = {
						label = "Advisor Animate Guardian",
						enabled = true,
						includeInFullDPS = false,
						gemList = {
							{
								nameSpec = agGemData.name,
								gemData = agGemData,
								gemId = agGemData.id,
								level = 20,
								quality = 0,
								enabled = true,
								enableGlobal1 = true,
								enableGlobal2 = false,
								count = 1,
								skillMinionItemSet = agSet.id,
								skillMinionItemSetCalcs = agSet.id,
							}
						},
					}
				end
			end

			-- Add Level 1 native Curse skill groups for AG on-hit curses (e.g. glove Vaal implicit / Asenath's)
			if type(ag.curseSkills) == "table" and #ag.curseSkills > 0 and b.data and b.data.gems and b.skillsTab and b.skillsTab.socketGroupList then
				for _, curseName in ipairs(ag.curseSkills) do
					local curseGemData = nil
					for _, gd in pairs(b.data.gems) do
						if gd.name == curseName then curseGemData = gd; break end
					end
					if curseGemData then
						b.skillsTab.socketGroupList[#b.skillsTab.socketGroupList + 1] = {
							label = "Advisor AG Curse: " .. curseName,
							enabled = true,
							includeInFullDPS = false,
							gemList = {
								{
									nameSpec = curseGemData.name,
									gemData = curseGemData,
									gemId = curseGemData.id,
									level = 1,
									quality = 0,
									enabled = true,
									enableGlobal1 = true,
									enableGlobal2 = false,
									count = 1,
								}
							},
						}
					end
				end
			end

			-- PoB's native CalcPerform only evaluates AG itemSet when AG is mainSkill;
			-- propagate AG nearby ally/enemy buffs into ConfigTab customModsList & config inputs
			-- (matching how players configure Animate Guardian buffs in PoB Desktop).
			local configChanged = false
			if b.configTab and b.configTab.configSets and b.configTab.activeConfigSetId then
				local configSet = b.configTab.configSets[b.configTab.activeConfigSetId]
				if configSet then
					if type(ag.allyModLines) == "table" and #ag.allyModLines > 0 then
						if not configSet.customModsList then
							configSet.customModsList = {}
							if configSet.input and type(configSet.input.customMods) == "string" and #configSet.input.customMods > 0 then
								configSet.customModsList[1] = {
									title = "Default",
									enabled = true,
									text = configSet.input.customMods,
								}
							end
						end
						-- Replace any prior Advisor AG block to stay idempotent
						local agText = table.concat(ag.allyModLines, "\n")
						local replaced = false
						for _, blk in ipairs(configSet.customModsList) do
							if blk.title == "Advisor: Animate Guardian" then
								blk.enabled = true
								blk.text = agText
								replaced = true
								break
							end
						end
						if not replaced then
							configSet.customModsList[#configSet.customModsList + 1] = {
								title = "Advisor: Animate Guardian",
								enabled = true,
								text = agText,
							}
						end
						configChanged = true
					end
					if type(ag.configInputs) == "table" and configSet.input then
						if ag.configInputs.buffFortification then
							if not configSet.input.buffFortification then
								configSet.input.buffFortification = true
								if ag.configInputs.overrideFortification then
									configSet.input.overrideFortification = ag.configInputs.overrideFortification
								end
								configChanged = true
							end
						end
						if ag.configInputs.conditionEnemyScorched then
							configSet.input.conditionEnemyScorched = true
							local curVal = tonumber(configSet.input.conditionScorchedEffect) or 0
							local newVal = tonumber(ag.configInputs.conditionScorchedEffect) or 13
							if curVal < newVal then
								configSet.input.conditionScorchedEffect = newVal
							end
							configChanged = true
						end
						if ag.configInputs.conditionEnemyShocked then
							configSet.input.conditionEnemyShocked = true
							local curShock = tonumber(configSet.input.conditionShockEffect) or 0
							local newShock = tonumber(ag.configInputs.conditionShockEffect) or 15
							if curShock < newShock then
								configSet.input.conditionShockEffect = newShock
							end
							configChanged = true
						end
					end
				end
				if configChanged and b.configTab.BuildModList then
					b.configTab:BuildModList()
				end
			end
		end
	end
end

local function loadXmlIntoPoB(xmlText, configOverrides, mainSocketGroup, skillOverrides, minionConfig)
	main:SetMode("BUILD", false, "AdvisorBuild", xmlText)
	runFrames(2)
	local b = getBuild()
	if not b or not b.calcsTab then
		error("PoB failed to initialize build from XML")
	end
	if type(configOverrides) == "table" and b.configTab and b.configTab.input then
		for k, v in pairs(configOverrides) do
			if v == dkjson.null then
				b.configTab.input[k] = nil
			else
				b.configTab.input[k] = v
			end
		end
		if b.configTab.BuildModList then
			b.configTab:BuildModList()
		end
	end
	applySkillOverridesToBuild(b, skillOverrides)
	applyMinionConfigToBuild(b, minionConfig)
	if mainSocketGroup and tonumber(mainSocketGroup) then
		local idx = tonumber(mainSocketGroup)
		if b.skillsTab and b.skillsTab.socketGroupList and b.skillsTab.socketGroupList[idx] then
			b.mainSocketGroup = idx
		end
	end
	flushBuild()
	currentBuildXml = xmlText
	return b
end

local function serializeSlots(b)
	local result = {}
	local slotOrder = {
		"Weapon 1", "Weapon 2", "Helmet", "Body Armour", "Gloves", "Boots",
		"Amulet", "Ring 1", "Ring 2", "Belt"
	}
	for _, slotName in ipairs(slotOrder) do
		local slot = b.itemsTab and b.itemsTab.slots and b.itemsTab.slots[slotName]
		local item = slot and slot.selItemId and slot.selItemId > 0 and b.itemsTab.items[slot.selItemId] or nil
		local anoints = {}
		local modLines = {}
		if item then
			for _, line in ipairs(item.enchantModLines or {}) do
				local text = StripEscapes(line.line or "")
				if text ~= "" then
					modLines[#modLines + 1] = text
					local a = text:match("^Allocates (.+)$")
					if a then anoints[#anoints + 1] = a end
				end
			end
			for _, line in ipairs(item.implicitModLines or {}) do
				local text = StripEscapes(line.line or "")
				if text ~= "" then modLines[#modLines + 1] = text end
			end
			for _, line in ipairs(item.explicitModLines or {}) do
				local text = StripEscapes(line.line or "")
				if text ~= "" then modLines[#modLines + 1] = text end
			end
		end
		result[#result + 1] = {
			slotName = slotName,
			equipped = item ~= nil,
			itemId = item and item.id or 0,
			name = item and StripEscapes(item.name or item.title or "") or "",
			baseName = item and StripEscapes(item.baseName or "") or "",
			itemType = item and item.type or "",
			rarity = item and item.rarity or "",
			isUnique = item ~= nil and (item.rarity == "UNIQUE" or item.rarity == "RELIC"),
			corrupted = item and item.corrupted == true or false,
			searing = itemHasSearing(item),
			tangled = itemHasTangled(item),
			hasSpecialInfluence = itemHasSpecialInfluence(item),
			eldritchImplicits = extractEldritchImplicits(item, slotName),
			anoints = anoints,
			modCount = #modLines,
			mods = modLines,
			raw = item and item.raw or "",
		}
	end
	return result
end

local function serializeFlasks(b)
	local flasks = {}
	for i = 1, 5 do
		local slotName = "Flask " .. i
		local slot = b.itemsTab and b.itemsTab.slots and b.itemsTab.slots[slotName]
		local item = slot and slot.selItemId and slot.selItemId > 0 and b.itemsTab.items[slot.selItemId] or nil
		if item then
			local mods = {}
			for _, line in ipairs(item.explicitModLines or {}) do
				mods[#mods + 1] = StripEscapes(line.line or "")
			end
			flasks[#flasks + 1] = {
				slotName = slotName,
				name = StripEscapes(item.title or item.name or ""),
				baseName = StripEscapes(item.baseName or ""),
				active = slot.active == true,
				quality = num(item.quality, 0),
				rarity = item.rarity or "",
				isUnique = (item.rarity == "UNIQUE" or item.rarity == "RELIC"),
				mods = mods,
				raw = item.raw or "",
			}
		end
	end
	return flasks
end

local function serializeJewels(b)
	local jewels = {}
	if not b.itemsTab or not b.itemsTab.slots then return jewels end
	local seenSlots = {}
	-- Passive tree jewel sockets (allocated)
	if b.spec and b.spec.allocNodes then
		for nodeId, node in pairs(b.spec.allocNodes) do
			if node and node.type == "Socket" then
				local slotName = "Jewel " .. tostring(nodeId)
				local slot = b.itemsTab.slots[slotName]
				local item = slot and slot.selItemId and slot.selItemId > 0 and b.itemsTab.items[slot.selItemId] or nil
				if item then
					seenSlots[slotName] = true
					local mods = {}
					for _, line in ipairs(item.enchantModLines or {}) do
						local t = StripEscapes(line.line or "")
						if t ~= "" then mods[#mods + 1] = t end
					end
					for _, line in ipairs(item.implicitModLines or {}) do
						local t = StripEscapes(line.line or "")
						if t ~= "" then mods[#mods + 1] = t end
					end
					for _, line in ipairs(item.explicitModLines or {}) do
						local t = StripEscapes(line.line or "")
						if t ~= "" then mods[#mods + 1] = t end
					end
					local isCluster = (item.clusterJewel ~= nil) or ((item.baseName or ""):match("Cluster Jewel") ~= nil)
					jewels[#jewels + 1] = {
						slotName = slotName,
						nodeId = nodeId,
						name = StripEscapes(item.title or item.name or ""),
						baseName = StripEscapes(item.baseName or ""),
						rarity = item.rarity or "",
						isUnique = (item.rarity == "UNIQUE" or item.rarity == "RELIC"),
						isCluster = isCluster,
						mods = mods,
						raw = item.raw or "",
					}
				end
			end
		end
	end
	-- Abyssal sockets on equipped gear (e.g. Stygian Vise / Darkness Enthroned)
	for slotName, slot in pairs(b.itemsTab.slots) do
		if not seenSlots[slotName] and type(slotName) == "string" and slotName:find("Abyssal Socket", 1, true) then
			local item = slot and slot.selItemId and slot.selItemId > 0 and b.itemsTab.items[slot.selItemId] or nil
			if item then
				local mods = {}
				for _, line in ipairs(item.explicitModLines or {}) do
					local t = StripEscapes(line.line or "")
					if t ~= "" then mods[#mods + 1] = t end
				end
				jewels[#jewels + 1] = {
					slotName = slotName,
					nodeId = nil,
					name = StripEscapes(item.title or item.name or ""),
					baseName = StripEscapes(item.baseName or ""),
					rarity = item.rarity or "",
					isUnique = (item.rarity == "UNIQUE" or item.rarity == "RELIC"),
					isCluster = false,
					isAbyssal = true,
					mods = mods,
					raw = item.raw or "",
				}
			end
		end
	end
	table.sort(jewels, function(a, b2) return tostring(a.slotName) < tostring(b2.slotName) end)
	return jewels
end

local function serializeAllocatedPassives(b)
	local out = {}
	if not b.spec or not b.spec.allocNodes then return out end
	for id, node in pairs(b.spec.allocNodes) do
		if node and (node.type == "Notable" or node.type == "Keystone" or node.type == "Mastery") and not node.ascendancyName then
			local effectId = (node.type == "Mastery" and b.spec.masterySelections) and b.spec.masterySelections[id] or nil
			local stats = node.sd or {}
			if effectId and b.spec.tree and b.spec.tree.masteryEffects and b.spec.tree.masteryEffects[effectId] then
				stats = b.spec.tree.masteryEffects[effectId].sd or stats
			end
			out[#out + 1] = {
				id = id,
				name = node.dn or ("Node " .. tostring(id)),
				type = node.type,
				effectId = effectId,
				stats = stats,
			}
		end
	end
	table.sort(out, function(a, b2) return (tonumber(a.id) or 0) < (tonumber(b2.id) or 0) end)
	return out
end

local function gemHasSkillType(ge, typeName)
	if not ge or not ge.skillTypes or not SkillType then return false end
	local key = SkillType[typeName]
	return key ~= nil and ge.skillTypes[key] == true
end

local function isGemReservation(ge, name)
	if not ge then return false end
	if gemHasSkillType(ge, "Aura") or gemHasSkillType(ge, "Herald") or gemHasSkillType(ge, "AuraAffectsEnemies") or gemHasSkillType(ge, "Banner") then
		return true
	end
	local lvl = ge.levels and ge.levels[1]
	if lvl and (num(lvl.manaReservationPercent, 0) > 0 or num(lvl.manaReservationFlat, 0) > 0 or num(lvl.lifeReservationPercent, 0) > 0 or num(lvl.lifeReservationFlat, 0) > 0) then
		return true
	end
	local statSets = ge.statSets and ge.statSets[1]
	if statSets and statSets.levels and statSets.levels[1] then
		local sl = statSets.levels[1]
		if num(sl.manaReservationPercent, 0) > 0 or num(sl.manaReservationFlat, 0) > 0 then
			return true
		end
	end
	if type(name) == "string" and (name:match("^Aspect of ") or name == "Tempest Shield" or name == "Arctic Armour" or name == "Blood and Sand" or name == "Flesh and Stone" or name == "Petrified Blood" or name == "Precision" or name == "Vitality" or name == "Clarity") then
		return true
	end
	return false
end

local function serializeSkills(b)
	local groups = {}
	if not b.skillsTab or not b.skillsTab.socketGroupList then
		return groups
	end
	for idx, group in ipairs(b.skillsTab.socketGroupList) do
		local gems = {}
		local activeName = nil
		for gIdx, gem in ipairs(group.gemList or {}) do
			local gData = gem.gemData
			local ge = gData and gData.grantedEffect
			local ge2 = gData and gData.secondaryGrantedEffect
			local isSupport = ge and ge.support == true or false
			local name = gem.nameSpec or (gData and gData.name) or ""
			local isVaal = (gData and gData.vaalGem == true) or (name:match("^Vaal ") ~= nil)
			local isReservation = (not isSupport) and (isGemReservation(ge, name) or isGemReservation(ge2, name))
			local isGuard = (not isSupport) and (gemHasSkillType(ge, "Guard") or gemHasSkillType(ge2, "Guard"))
			if not isSupport and not activeName and gem.enabled ~= false and name ~= "" then
				activeName = name
			end
			gems[#gems + 1] = {
				gemIndex = gIdx,
				name = name,
				gemId = gem.gemId or "",
				level = num(gem.level, 20),
				quality = num(gem.quality, 0),
				enabled = gem.enabled ~= false,
				enableGlobal1 = gem.enableGlobal1 ~= false,
				enableGlobal2 = gem.enableGlobal2 == true,
				isSupport = isSupport,
				isVaal = isVaal,
				isReservation = isReservation,
				isGuard = isGuard,
				isAwakened = (gData and gData.tags and gData.tags.awakened == true) or (name:match("^Awakened ") ~= nil),
			}
		end
		groups[#groups + 1] = {
			index = idx,
			label = (group.label and group.label ~= "" and group.label) or activeName or ("技能组 #" .. idx),
			slot = group.slot or "",
			enabled = group.enabled ~= false,
			includeInFullDPS = group.includeInFullDPS == true,
			isMain = (idx == b.mainSocketGroup),
			gems = gems,
		}
	end
	return groups
end

local function serializeConfig(b)
	local input = b.configTab and b.configTab.input or {}
	local snapshot = {}
	local keys = {
		"enemyIsBoss", "useFrenzyCharges", "usePowerCharges", "useEnduranceCharges",
		"buffOnslaught", "buffUnholyMight", "buffTailwind", "buffElusive",
		"conditionEnemyShocked", "conditionEnemyChilled", "conditionEnemyIgnited",
		"conditionEnemyIntimidated", "conditionEnemyUnnerved", "conditionEnemyCoveredInAsh",
		"multiplierWitheredStackCount", "conditionEnemyCursed", "conditionLeeching",
		"conditionFullLife", "conditionLowLife", "conditionOnConsecratedGround",
		"customMods"
	}
	for _, k in ipairs(keys) do
		if input[k] ~= nil then
			snapshot[k] = input[k]
		end
	end
	return snapshot
end

local function findBestMainSocketGroup(b)
	local bestIdx = b.mainSocketGroup or 1
	local bestScore = -1
	if not b.skillsTab or not b.skillsTab.socketGroupList then
		return bestIdx
	end
	local origIdx = b.mainSocketGroup
	for idx, group in ipairs(b.skillsTab.socketGroupList) do
		if group.enabled ~= false and group.gemList and #group.gemList >= 1 then
			local hasActive = false
			local supportCount = 0
			for _, g in ipairs(group.gemList) do
				if g.enabled ~= false and g.gemData and g.gemData.grantedEffect then
					if g.gemData.grantedEffect.support then
						supportCount = supportCount + 1
					else
						hasActive = true
					end
				end
			end
			if hasActive then
				b.mainSocketGroup = idx
				flushBuild()
				local out = b.calcsTab and b.calcsTab.mainOutput or {}
				local playerDps = num(out.CombinedDPS, num(out.TotalDPS, 0))
				local minionDps = out.Minion and num(out.Minion.CombinedDPS, num(out.Minion.TotalDPS, 0)) or 0
				local minionMult = math.max(1, num(out.ActiveMinionLimit, 1))
				local effectiveDps = math.max(playerDps, minionDps * minionMult)
				-- Favor linked main skills slightly when DPS is close or utility spells have minor reflect/proc DPS
				local score = effectiveDps * (1 + supportCount * 0.15)
				if score > bestScore then
					bestScore = score
					bestIdx = idx
				end
			end
		end
	end
	b.mainSocketGroup = origIdx
	flushBuild()
	return bestIdx
end

local function serializeManaReservations(b)
	local rows = {}
	local breakdown = b.calcsTab and b.calcsTab.calcsEnv and b.calcsTab.calcsEnv.player and b.calcsTab.calcsEnv.player.breakdown
	local list = breakdown and breakdown.ManaReserved and breakdown.ManaReserved.reservations
	if type(list) ~= "table" then return rows end
	for _, entry in ipairs(list) do
		rows[#rows + 1] = {
			skillName = tostring(entry.skillName or ""),
			base = tostring(entry.base or ""),
			mult = entry.mult and tostring(entry.mult) or "",
			more = entry.more and tostring(entry.more) or "",
			inc = entry.inc and tostring(entry.inc) or "",
			efficiency = entry.efficiency and tostring(entry.efficiency) or "",
			efficiencyMore = entry.efficiencyMore and tostring(entry.efficiencyMore) or "",
			total = tostring(entry.total or ""),
		}
	end
	return rows
end

local function buildSnapshot(b)
	local output = b.calcsTab and b.calcsTab.mainOutput or {}
	local skills = serializeSkills(b)
	local mainSkillName = ""
	for _, g in ipairs(skills) do
		if g.index == b.mainSocketGroup then
			mainSkillName = g.label
			break
		end
	end
	local allocatedCount = 0
	if b.spec and b.spec.allocNodes then
		for _ in pairs(b.spec.allocNodes) do
			allocatedCount = allocatedCount + 1
		end
	end
	local charLevel = math.floor(num(b.characterLevel, 1))
	local remainingLevelUpPoints = math.max(0, 100 - charLevel)
	return {
		summary = {
			className = b.spec and b.spec.curClassName or "",
			ascendClassName = b.spec and b.spec.curAscendClassName or "",
			level = charLevel,
			remainingLevelUpPoints = remainingLevelUpPoints,
			treeVersion = b.spec and b.spec.treeVersion or "",
			mainSocketGroup = b.mainSocketGroup or 1,
			mainSkillName = mainSkillName,
			allocatedNodeCount = allocatedCount,
		},
		metrics = extractMetrics(output, b),
		manaReservations = serializeManaReservations(b),
		spectreList = b.spectreList or {},
		skills = skills,
		slots = serializeSlots(b),
		flasks = serializeFlasks(b),
		jewels = serializeJewels(b),
		allocatedPassives = serializeAllocatedPassives(b),
		config = serializeConfig(b),
	}
end

-- ---------------------------------------------------------------------------
-- Patch Application (Single & Multi-Patch Bundle)
-- ---------------------------------------------------------------------------
local function findGemDataByName(b, gemName)
	if not b or not b.data or not b.data.gems or type(gemName) ~= "string" or gemName == "" then
		return nil
	end
	for _, gd in pairs(b.data.gems) do
		if gd.name == gemName then
			return gd
		end
	end
	-- Fallback match ignoring " Support" suffix
	local stripped = gemName:gsub(" Support$", "")
	for _, gd in pairs(b.data.gems) do
		if gd.name == stripped or gd.name == (stripped .. " Support") then
			return gd
		end
	end
	return nil
end

local function applyPatchToLoadedBuild(b, patch)
	local pType = patch.type
	if pType == "equipItem" or pType == "equipFlask" or pType == "equipJewel" or pType == "replaceJewel" then
		local slotName = patch.slotName
		if (not slotName or slotName == "") and patch.nodeId then
			slotName = "Jewel " .. tostring(patch.nodeId)
		end
		local slot = b.itemsTab and b.itemsTab.slots and b.itemsTab.slots[slotName]
		if not slot then error("Unknown slot: " .. tostring(slotName)) end
		local newItem = new("Item"):Item(patch.rawText)
		if not newItem or not newItem.base then
			error("Invalid item raw text for slot " .. tostring(slotName))
		end
		newItem:NormaliseQuality()
		b.itemsTab:AddItem(newItem, true)
		slot:SetSelItemId(newItem.id)
		b.itemsTab:PopulateSlots()
	elseif pType == "setAnoint" then
		local slot = b.itemsTab and b.itemsTab.slots and b.itemsTab.slots["Amulet"]
		if not slot then error("Amulet slot not found") end
		local item = slot.selItemId and slot.selItemId > 0 and b.itemsTab.items[slot.selItemId]
		if not item then error("No Amulet equipped to anoint") end
		local newItem = new("Item"):Item(item.raw)
		local filtered = {}
		for _, line in ipairs(newItem.enchantModLines or {}) do
			if not StripEscapes(line.line or ""):match("^Allocates ") then
				filtered[#filtered + 1] = line
			end
		end
		filtered[#filtered + 1] = { crafted = true, line = "Allocates " .. tostring(patch.nodeName) }
		newItem.enchantModLines = filtered
		newItem:BuildAndParseRaw()
		b.itemsTab:AddItem(newItem, true)
		slot:SetSelItemId(newItem.id)
		b.itemsTab:PopulateSlots()
	elseif pType == "upgradeGem" or pType == "replaceGem" then
		local gIdx = tonumber(patch.groupIndex) or b.mainSocketGroup
		local group = b.skillsTab and b.skillsTab.socketGroupList and b.skillsTab.socketGroupList[gIdx]
		if not group then error("Skill group not found: " .. tostring(gIdx)) end
		local gem = group.gemList and group.gemList[tonumber(patch.gemIndex)]
		if not gem then error("Gem not found at index " .. tostring(patch.gemIndex)) end
		if patch.gemName and patch.gemName ~= "" and patch.gemName ~= gem.nameSpec then
			local targetGem = findGemDataByName(b, patch.gemName)
			if not targetGem then error("Unknown gem name: " .. tostring(patch.gemName)) end
			gem.gemData = targetGem
			gem.gemId = targetGem.id
			gem.nameSpec = targetGem.name
		end
		if patch.level ~= nil then gem.level = tonumber(patch.level) end
		if patch.quality ~= nil then gem.quality = tonumber(patch.quality) end
		if patch.enabled ~= nil then gem.enabled = patch.enabled == true end
	elseif pType == "replaceSupports" or pType == "replaceSupportSet" or pType == "replaceMainSupports" or pType == "replaceSkillSupports" then
		local gIdx = tonumber(patch.groupIndex) or b.mainSocketGroup
		local group = b.skillsTab and b.skillsTab.socketGroupList and b.skillsTab.socketGroupList[gIdx]
		if not group or not group.gemList then error("Skill group not found: " .. tostring(gIdx)) end
		local newList = {}
		for _, g in ipairs(group.gemList) do
			local isSup = g.gemData and g.gemData.grantedEffect and g.gemData.grantedEffect.support == true
			if not isSup or g.enabled == false then
				newList[#newList + 1] = g
			end
		end
		for _, sup in ipairs(patch.supports or {}) do
			local gd = findGemDataByName(b, sup.name or sup.gemName)
			if gd then
				newList[#newList + 1] = {
					nameSpec = gd.name,
					gemData = gd,
					gemId = gd.id,
					level = tonumber(sup.level) or gd.naturalMaxLevel or 20,
					quality = tonumber(sup.quality) or 20,
					enabled = true,
					enableGlobal1 = true,
					enableGlobal2 = false,
					count = 1,
				}
			end
		end
		group.gemList = newList
		if b.skillsTab and b.skillsTab.ProcessSocketGroup then
			pcall(b.skillsTab.ProcessSocketGroup, b.skillsTab, group)
		end
	elseif pType == "modifyNodes" then
		if not b.spec then error("Passive spec not initialized") end
		for _, nid in ipairs(patch.removeNodeIds or {}) do
			local node = b.spec.nodes[tonumber(nid)]
			if node and b.spec.allocNodes[node.id] then
				b.spec:DeallocNode(node)
			end
		end
		for _, nid in ipairs(patch.addNodeIds or {}) do
			local node = b.spec.nodes[tonumber(nid)]
			if node and not b.spec.allocNodes[node.id] then
				b.spec:AllocNode(node)
			end
		end
		b.spec:BuildAllDependsAndPaths()
	elseif pType == "setMastery" then
		if not b.spec then error("Passive spec not initialized") end
		local nodeId = tonumber(patch.nodeId)
		local effectId = tonumber(patch.effectId)
		local node = nodeId and b.spec.nodes[nodeId]
		if not node then error("Mastery node not found: " .. tostring(patch.nodeId)) end
		local effect = effectId and b.spec.tree and b.spec.tree.masteryEffects and b.spec.tree.masteryEffects[effectId]
		if not effect then error("Mastery effect not found: " .. tostring(patch.effectId)) end
		for _, nid in ipairs(patch.removeNodeIds or {}) do
			local rn = b.spec.nodes[tonumber(nid)]
			if rn and b.spec.allocNodes[rn.id] then
				b.spec:DeallocNode(rn)
			end
		end
		for _, nid in ipairs(patch.addNodeIds or {}) do
			local pn = b.spec.nodes[tonumber(nid)]
			if pn and pn.id ~= node.id and not b.spec.allocNodes[pn.id] then
				b.spec:AllocNode(pn)
			end
		end
		b.spec.masterySelections = b.spec.masterySelections or {}
		b.spec.masterySelections[node.id] = effectId
		if not b.spec.allocNodes[node.id] then
			node.alloc = true
			b.spec.allocNodes[node.id] = node
		end
		node.sd = {}
		for i, line in ipairs(effect.sd or {}) do
			node.sd[i] = line
		end
		node.allMasteryOptions = false
		b.spec.tree:ProcessStats(node)
		b.spec:BuildAllDependsAndPaths()
	elseif pType == "toggleFlasks" then
		for i = 1, 5 do
			local slot = b.itemsTab and b.itemsTab.slots and b.itemsTab.slots["Flask " .. i]
			if slot and slot.selItemId and slot.selItemId > 0 then
				local item = b.itemsTab.items[slot.selItemId]
				if item then
					local isUtility = item.type == "Flask" and not (item.baseName or ""):match("Life Flask") and not (item.baseName or ""):match("Mana Flask")
					if patch.utilityOnly then
						if isUtility then slot.active = patch.active == true end
					else
						slot.active = patch.active == true
					end
				end
			end
		end
		if b.itemsTab and b.itemsTab.PopulateSlots then
			b.itemsTab:PopulateSlots()
		end
	elseif pType == "setConfig" then
		if b.configTab and b.configTab.input and type(patch.overrides) == "table" then
			for k, v in pairs(patch.overrides) do
				if v == dkjson.null then b.configTab.input[k] = nil else b.configTab.input[k] = v end
			end
			if b.configTab.BuildModList then b.configTab:BuildModList() end
		end
	else
		error("Unsupported patch type: " .. tostring(pType))
	end
end

-- ---------------------------------------------------------------------------
-- Optimizers: Gems, Anoints, Passive Nodes, Slot Stat Weights
-- ---------------------------------------------------------------------------
local PROTECTED_UTILITY_SUPPORTS = {
	["greater multiple projectiles"] = true,
	["lesser multiple projectiles"] = true,
	["multiple projectiles"] = true,
	["greater volley"] = true,
	["volley"] = true,
	["chain"] = true,
	["fork"] = true,
	["pierce"] = true,
	["returning projectiles"] = true,
	["increased area of effect"] = true,
	["intensify"] = true,
	["feeding frenzy"] = true,
	["meat shield"] = true,
	["minion life"] = true,
	["elemental army"] = true,
	["minion speed"] = true,
	["culling strike"] = true,
	["item rarity"] = true,
	["item quantity"] = true,
	["enlighten"] = true,
	["enhance"] = true,
	["lifetap"] = true,
	["inspiration"] = true,
	["energy leech"] = true,
	["life leech"] = true,
	["mana leech"] = true,
	["life gain on hit"] = true,
	["fortify"] = true,
	["hextouch"] = true,
	["mark on hit"] = true,
	["curse on hit"] = true,
	["cast on critical strike"] = true,
	["cast when damage taken"] = true,
	["cast while channelling"] = true,
	["cast on melee kill"] = true,
	["arcanist brand"] = true,
	["spellslinger"] = true,
	["spell totem"] = true,
	["ballista totem"] = true,
	["trap"] = true,
	["high-impact mine"] = true,
	["blastchain mine"] = true,
	["general's cry"] = true,
	["spell echo"] = true,
	["multistrike"] = true,
	["unleash"] = true,
	["mirage archer"] = true,
	["generosity"] = true,
	["arrogance"] = true,
	["divine blessing"] = true,
	["eternal blessing"] = true,
	["guardian's blessing"] = true,
	["second wind"] = true,
	["more duration"] = true,
	["increased duration"] = true,
	["less duration"] = true,
	["urgent orders"] = true,
	["automation"] = true,
	["call to arms"] = true,
	["elemental proliferation"] = true,
	["ignite proliferation"] = true,
	["melee splash"] = true,
	["ancestral call"] = true,
	["blind"] = true,
	["maim"] = true,
	["withering touch"] = true,
	["combust"] = true,
	["bonechill"] = true,
	["power charge on critical"] = true,
	["endurance charge on melee stun"] = true,
}

local function isAwakenedGem(gemData, nameSpec)
	if gemData and gemData.tags and gemData.tags.awakened == true then
		return true
	end
	local n = nameSpec or (gemData and gemData.name) or ""
	if type(n) == "string" and n:match("^Awakened%s+") then
		return true
	end
	return false
end

local function isProtectedUtilitySupport(gemName)
	if type(gemName) ~= "string" or gemName == "" then return false end
	local norm = gemName:lower():gsub("^awakened%s+", ""):gsub("%s+support$", ""):gsub("^%s+", ""):gsub("%s+$", "")
	if PROTECTED_UTILITY_SUPPORTS[norm] then return true end
	if norm:find("multiple projectiles", 1, true) or norm:find("cast on ", 1, true)
		or norm:find("cast when ", 1, true) or norm:find("cast while ", 1, true)
		or norm:find("proliferation", 1, true) or norm:find("blessing", 1, true) then
		return true
	end
	return false
end

local function resolveGroupLabel(group, idx)
	if group.label and group.label ~= "" then return group.label end
	for _, gem in ipairs(group.gemList or {}) do
		local ge = gem.gemData and gem.gemData.grantedEffect
		if gem.enabled ~= false and (not ge or not ge.support) then
			local n = gem.nameSpec or (gem.gemData and gem.gemData.name) or ""
			if n ~= "" then return n end
		end
	end
	return "技能组 #" .. tostring(idx)
end

local function runOptimizeGems(b, params)
	local objective = params.objective or "balanced"
	local mainGroupIdx = tonumber(params.groupIndex) or b.mainSocketGroup or 1
	local socketGroups = b.skillsTab and b.skillsTab.socketGroupList
	if not socketGroups or #socketGroups == 0 then
		return { upgrades = {}, replacements = {} }
	end

	local calcFunc, calcBase = b.calcsTab:GetMiscCalculator(b)
	local baseMetrics = extractMetrics(calcBase, b)
	local baseLightDM = baseMetrics.defenseMechanics
	local useFullDPS = baseMetrics.activeDpsField == "FullDPS"
	local upgrades = {}
	local replacements = {}

	-- 1. Level / Quality upgrades across ALL enabled socket groups (Awakened supports removed in current league)
	for gGroupIdx, group in ipairs(socketGroups) do
		local isSynthetic = type(group.label) == "string" and group.label:match("^Advisor ") ~= nil
		if group.enabled ~= false and not isSynthetic and group.gemList and #group.gemList > 0 then
			local groupLabel = resolveGroupLabel(group, gGroupIdx)
			local isMainGroup = (gGroupIdx == mainGroupIdx)
			for gIdx, gem in ipairs(group.gemList) do
				if gem.enabled ~= false and gem.gemData then
					local origLevel = gem.level
					local origQuality = gem.quality
					local origGemData = gem.gemData
					local origGemId = gem.gemId
					local origNameSpec = gem.nameSpec or origGemData.name or ""
					-- Legacy Standard builds may still socket removed Awakened supports: keep import/calc compatible,
					-- but never generate upgrade recommendations targeting Awakened gems.
					if not isAwakenedGem(origGemData, origNameSpec) then
						local maxNatLevel = origGemData.naturalMaxLevel or 20
						local isExceptional = (origGemData.tags and origGemData.tags.exceptional == true)
							or origNameSpec == "Empower Support" or origNameSpec == "Enhance Support" or origNameSpec == "Enlighten Support"

						local candidates = {}
						if origQuality < 20 then
							candidates[#candidates + 1] = { kind = "quality20", label = origNameSpec .. " 品质升至 20%", level = origLevel, quality = 20, gemData = origGemData }
						end
						if origLevel < maxNatLevel then
							candidates[#candidates + 1] = { kind = "levelMax", label = origNameSpec .. " 升至 " .. maxNatLevel .. "/20", level = maxNatLevel, quality = math.max(origQuality, 20), gemData = origGemData }
						end
						if maxNatLevel == 20 and origLevel < 21 then
							candidates[#candidates + 1] = { kind = "level21", label = origNameSpec .. " 升至 21/20", level = 21, quality = math.max(origQuality, 20), gemData = origGemData }
						elseif isExceptional and maxNatLevel == 3 and origLevel < 4 then
							candidates[#candidates + 1] = { kind = "level21", label = origNameSpec .. " 升至 4/20", level = 4, quality = math.max(origQuality, 20), gemData = origGemData }
						end
						if origQuality < 23 and origLevel >= maxNatLevel then
							candidates[#candidates + 1] = { kind = "quality23", label = origNameSpec .. " 升至 " .. origLevel .. "/23", level = origLevel, quality = 23, gemData = origGemData }
						end

						for _, cand in ipairs(candidates) do
							gem.level = cand.level
							gem.quality = cand.quality
							gem.gemData = cand.gemData
							gem.gemId = cand.gemData.id
							gem.nameSpec = cand.gemData.name
							local ok, out = pcall(calcFunc, {}, useFullDPS)
							gem.level = origLevel
							gem.quality = origQuality
							gem.gemData = origGemData
							gem.gemId = origGemId
							gem.nameSpec = origNameSpec
							if ok and out then
								local after = extractMetrics(out, b, { defenseMechanics = baseLightDM })
								local delta = computeDelta(baseMetrics, after)
								local sc = scoreMetricsDelta(delta, objective)
								if sc > 0.25 or delta.dpsPct > 0.3 or delta.ehpPct > 0.3 then
									upgrades[#upgrades + 1] = {
										kind = cand.kind,
										title = cand.label,
										groupIndex = gGroupIdx,
										groupLabel = groupLabel,
										isMainGroup = isMainGroup,
										gemIndex = gIdx,
										fromGem = origNameSpec,
										toGem = cand.gemData.name,
										fromLevel = origLevel,
										fromQuality = origQuality,
										toLevel = cand.level,
										toQuality = cand.quality,
										score = tonumber(string.format("%.2f", sc)),
										before = baseMetrics,
										after = after,
										delta = delta,
										patch = {
											type = "upgradeGem",
											groupIndex = gGroupIdx,
											gemIndex = gIdx,
											gemName = cand.gemData.name,
											level = cand.level,
											quality = cand.quality,
										},
									}
								end
							end
						end
					end
				end
			end
		end
	end

	-- 2. Support gem replacement scan on weakest non-protected support slot(s) in main group
	local mainGroup = socketGroups[mainGroupIdx]
	if mainGroup and mainGroup.gemList and #mainGroup.gemList > 0 then
		local mainGroupLabel = resolveGroupLabel(mainGroup, mainGroupIdx)
		local existingNames = {}
		local supportIndices = {}
		for gIdx, gem in ipairs(mainGroup.gemList) do
			if gem.nameSpec then existingNames[gem.nameSpec] = true end
			if gem.enabled ~= false and gem.gemData and gem.gemData.grantedEffect and gem.gemData.grantedEffect.support then
				if not isAwakenedGem(gem.gemData, gem.nameSpec) and not isProtectedUtilitySupport(gem.nameSpec or gem.gemData.name) then
					supportIndices[#supportIndices + 1] = gIdx
				end
			end
		end

		local supportImpact = {}
		for _, gIdx in ipairs(supportIndices) do
			local gem = mainGroup.gemList[gIdx]
			gem.enabled = false
			local ok, out = pcall(calcFunc, {}, useFullDPS)
			gem.enabled = true
			if ok and out then
				local withoutMetrics = extractMetrics(out, b, { defenseMechanics = baseLightDM })
				local lossDelta = computeDelta(withoutMetrics, baseMetrics)
				local contrib = scoreMetricsDelta(lossDelta, objective)
				supportImpact[#supportImpact + 1] = { gIdx = gIdx, contrib = contrib, name = gem.nameSpec }
			end
		end
		table.sort(supportImpact, function(a, b2) return a.contrib < b2.contrib end)

		local activeEffect = mainGroup.displaySkillList and mainGroup.displaySkillList[1] and mainGroup.displaySkillList[1].activeEffect
		local maxTargets = math.min(#supportImpact, 2)
		for tIdx = 1, maxTargets do
			local target = supportImpact[tIdx]
			local gem = mainGroup.gemList[target.gIdx]
			local origLevel, origQuality, origGemData, origGemId, origNameSpec = gem.level, gem.quality, gem.gemData, gem.gemId, gem.nameSpec
			local slotBest = {}

			local function evalReplacementCandidate(gd, lvl, qual)
				gem.gemData = gd
				gem.gemId = gd.id
				gem.nameSpec = gd.name
				gem.level = lvl
				gem.quality = qual
				local ok, out = pcall(calcFunc, {}, useFullDPS)
				if ok and out then
					local after = extractMetrics(out, b, { defenseMechanics = baseLightDM })
					local delta = computeDelta(baseMetrics, after)
					local sc = scoreMetricsDelta(delta, objective)
					if sc > 1.0 then
						slotBest[#slotBest + 1] = {
							kind = "replaceSupport",
							title = "辅助替换：" .. origNameSpec .. " -> " .. gd.name .. " (" .. tostring(lvl) .. "/" .. tostring(qual) .. ")",
							groupIndex = mainGroupIdx,
							groupLabel = mainGroupLabel,
							isMainGroup = true,
							gemIndex = target.gIdx,
							fromGem = origNameSpec,
							toGem = gd.name,
							toLevel = lvl,
							toQuality = qual,
							score = tonumber(string.format("%.2f", sc)),
							before = baseMetrics,
							after = after,
							delta = delta,
							patch = {
								type = "replaceGem",
								groupIndex = mainGroupIdx,
								gemIndex = target.gIdx,
								gemName = gd.name,
								level = lvl,
								quality = qual,
							},
						}
					end
				end
			end

			for _, gd in pairs(b.data.gems) do
				local ge = gd.grantedEffect
				local isAwakened = isAwakenedGem(gd, gd.name)
				local allowGem = ge and ge.support and not (gd.tags and gd.tags.vaalgem)
					and not existingNames[gd.name]
					and not isAwakened
				if allowGem then
					local compatible = true
					if activeEffect and calcLib and calcLib.canGrantedEffectSupportActiveSkill then
						local okCompat, resCompat = pcall(calcLib.canGrantedEffectSupportActiveSkill, ge, activeEffect)
						if okCompat and resCompat == false then compatible = false end
					end
					if compatible then
						if gd.name == "Empower Support" then
							evalReplacementCandidate(gd, 3, 20)
							evalReplacementCandidate(gd, 4, 20)
						else
							evalReplacementCandidate(gd, gd.naturalMaxLevel or 20, 20)
						end
					end
				end
			end

			gem.level, gem.quality, gem.gemData, gem.gemId, gem.nameSpec = origLevel, origQuality, origGemData, origGemId, origNameSpec
			table.sort(slotBest, function(a, b2) return a.score > b2.score end)
			for i = 1, math.min(#slotBest, 5) do
				replacements[#replacements + 1] = slotBest[i]
			end
		end
	end

	table.sort(upgrades, function(a, b2) return a.score > b2.score end)
	table.sort(replacements, function(a, b2) return a.score > b2.score end)
	return { upgrades = upgrades, replacements = replacements }
end

local function nodeGrantsSpectreLimit(node)
	if not node then return false end
	if type(node.modList) == "table" then
		for _, mod in ipairs(node.modList) do
			if mod and mod.name == "ActiveSpectreLimit" and (tonumber(mod.value) or 0) > 0 then
				return true
			end
		end
	end
	if type(node.sd) == "table" then
		for _, line in ipairs(node.sd) do
			local lower = tostring(line or ""):lower()
			if lower:match("maximum number of .*spectre") or lower:match("spectre limit") then
				return true
			end
		end
	end
	return false
end

local function isSpectreLimitProtected(b, baseMetrics)
	local configured = (b and type(b.spectreList) == "table") and #b.spectreList or 0
	if configured <= 0 then return false, 0 end
	local curLimit = (baseMetrics and tonumber(baseMetrics.spectreLimit)) or 0
	return (curLimit <= 0 or configured >= curLimit), configured
end

local function classifyOilCostTier(recipe)
	if type(recipe) ~= "table" or #recipe == 0 then return "low" end
	local tier = "low"
	for _, oil in ipairs(recipe) do
		if oil == "GoldenOil" or oil == "SilverOil" or oil == "TaintedOil" or oil == "ReflectiveOil" then
			return "high"
		elseif oil == "OpalescentOil" or oil == "BlackOil" or oil == "CrimsonOil" or oil == "VioletOil" or oil == "IndigoOil" then
			tier = "mid"
		end
	end
	return tier
end

local function runOptimizeAnoints(b, params)
	local objective = params.objective or "balanced"
	local limit = tonumber(params.limit) or 12
	local slot = b.itemsTab and b.itemsTab.slots and b.itemsTab.slots["Amulet"]
	local amulet = slot and slot.selItemId and slot.selItemId > 0 and b.itemsTab.items[slot.selItemId] or nil
	if not amulet or not b.spec or not b.spec.tree then
		return { currentAnoint = nil, candidates = {} }
	end

	local currentAnointName = nil
	for _, line in ipairs(amulet.enchantModLines or {}) do
		local name = StripEscapes(line.line or ""):match("^Allocates (.+)$")
		if name then
			currentAnointName = name
			break
		end
	end

	local currentAnointNode = nil
	if currentAnointName then
		for _, n in pairs(b.spec.tree.nodes or {}) do
			if n.dn == currentAnointName then
				currentAnointNode = n
				break
			end
		end
	end

	local amuletWithoutAnoint = nil
	if currentAnointName then
		amuletWithoutAnoint = new("Item"):Item(amulet.raw)
		local filtered = {}
		for _, line in ipairs(amuletWithoutAnoint.enchantModLines or {}) do
			if not StripEscapes(line.line or ""):match("^Allocates ") then
				filtered[#filtered + 1] = line
			end
		end
		amuletWithoutAnoint.enchantModLines = filtered
		amuletWithoutAnoint:BuildAndParseRaw()
	end

	local calcFunc, calcBase = b.calcsTab:GetMiscCalculator(b)
	local baseMetrics = extractMetrics(calcBase, b)
	local baseLightDM = baseMetrics.defenseMechanics
	local useFullDPS = baseMetrics.activeDpsField == "FullDPS"
	local protectSpectreLimit, configuredSpectres = isSpectreLimitProtected(b, baseMetrics)
	local currentAnointHasSpectreLimit = nodeGrantsSpectreLimit(currentAnointNode)
	local candidates = {}

	for _, node in pairs(b.spec.tree.nodes or {}) do
		if node.type == "Notable" and node.recipe and #node.recipe > 0 and not node.isBlighted then
			local alreadyAlloc = b.spec.allocNodes[node.id] ~= nil
			if not alreadyAlloc and node.dn ~= currentAnointName then
				if protectSpectreLimit and currentAnointHasSpectreLimit and not nodeGrantsSpectreLimit(node) then
					-- Do not suggest replacing an anoint that provides a required +1 Spectre limit
				else
					local override = { addNodes = { [node] = true } }
					if amuletWithoutAnoint then
						override.repSlotName = "Amulet"
						override.repItem = amuletWithoutAnoint
					end
					local ok, out = pcall(calcFunc, override, useFullDPS)
					if ok and out then
						local after = extractMetrics(out, b, { defenseMechanics = baseLightDM })
						local broken = isHardConstraintBroken(baseMetrics, after, configuredSpectres)
						if not broken then
							local delta = computeDelta(baseMetrics, after)
							local sc = scoreMetricsDelta(delta, objective)
							if sc > 0.35 or ((delta.dpsPct > 0.5 or delta.ehpPct > 0.5) and sc > 0.1) then
								candidates[#candidates + 1] = {
									nodeId = node.id,
									nodeName = node.dn,
									recipe = node.recipe,
									oilCostTier = classifyOilCostTier(node.recipe),
									stats = node.sd or {},
									score = tonumber(string.format("%.2f", sc)),
									before = baseMetrics,
									after = after,
									delta = delta,
									patch = {
										type = "setAnoint",
										nodeName = node.dn,
									},
								}
							end
						end
					end
				end
			end
		end
	end

	table.sort(candidates, function(a, b2) return a.score > b2.score end)
	local trimmed = {}
	for i = 1, math.min(#candidates, limit) do
		trimmed[#trimmed + 1] = candidates[i]
	end
	return { currentAnoint = currentAnointName, candidates = trimmed }
end

local function resolveNodeStats(b, node)
	if not node then return {} end
	if node.type == "Mastery" and b.spec and b.spec.masterySelections then
		local effectId = b.spec.masterySelections[node.id]
		local effect = effectId and b.spec.tree and b.spec.tree.masteryEffects and b.spec.tree.masteryEffects[effectId]
		if effect and type(effect.sd) == "table" and #effect.sd > 0 then
			return effect.sd
		end
	end
	return node.sd or {}
end

local function buildPassiveTreeMap(b, focusNodeIds)
	if not b.spec or not b.spec.nodes or not b.spec.allocNodes then
		return nil
	end
	local included = {}
	local function includeNode(node)
		if not node or not node.id then return end
		if node.ascendancyName or node.isBlighted or node.isProxy then return end
		if type(node.x) ~= "number" or type(node.y) ~= "number" then return end
		included[node.id] = node
	end

	-- 1. Include all 7 class start nodes as directional landmarks
	local classStarts = {}
	if b.spec.tree and type(b.spec.tree.classes) == "table" then
		for classId, cls in pairs(b.spec.tree.classes) do
			local startNode = cls.startNodeId and b.spec.nodes[cls.startNodeId]
			if startNode and type(startNode.x) == "number" and type(startNode.y) == "number" then
				includeNode(startNode)
				classStarts[#classStarts + 1] = {
					id = startNode.id,
					name = cls.name or startNode.dn or "",
					x = math.floor(startNode.x + 0.5),
					y = math.floor(startNode.y + 0.5),
					isActive = (b.spec.curClassId == classId),
				}
			end
		end
	end

	-- 2. Include all allocated non-ascendancy nodes (character's passive skeleton)
	for _, node in pairs(b.spec.allocNodes) do
		includeNode(node)
	end

	-- 3. Include target recommendation nodes, their full cluster/wheel group, and 1-hop context
	for nodeId, _ in pairs(focusNodeIds or {}) do
		local node = b.spec.nodes[nodeId]
		if node then
			includeNode(node)
			if node.group and type(node.group.n) == "table" then
				for _, gid in ipairs(node.group.n) do
					includeNode(b.spec.nodes[tonumber(gid) or gid])
				end
			end
			for _, linked in ipairs(node.linked or {}) do
				includeNode(linked)
				if linked and linked.group and type(linked.group.n) == "table" then
					for _, gid in ipairs(linked.group.n) do
						includeNode(b.spec.nodes[tonumber(gid) or gid])
					end
				end
			end
		end
	end

	-- 4. Include all main-tree Keystones as lightweight global landmarks
	for _, node in pairs(b.spec.nodes) do
		if node and node.type == "Keystone" and not node.ascendancyName and not node.isProxy and type(node.id) == "number" and node.id < 65536 then
			includeNode(node)
		end
	end

	local minX, maxX, minY, maxY = math.huge, -math.huge, math.huge, -math.huge
	local nodesOut = {}
	local edgesOut = {}
	local seenEdge = {}

	for id, node in pairs(included) do
		local x = math.floor(node.x + 0.5)
		local y = math.floor(node.y + 0.5)
		if x < minX then minX = x end
		if x > maxX then maxX = x end
		if y < minY then minY = y end
		if y > maxY then maxY = y end
		local isAlloc = b.spec.allocNodes[id] ~= nil
		local isFocus = focusNodeIds and focusNodeIds[id] == true
		local keepStats = isFocus or node.type == "Notable" or node.type == "Keystone" or node.type == "Mastery"
		nodesOut[#nodesOut + 1] = {
			id = id,
			x = x,
			y = y,
			name = node.dn or ("Node " .. tostring(id)),
			type = node.type or "Normal",
			alloc = isAlloc,
			cluster = (type(id) == "number" and id >= 65536),
			stats = keepStats and resolveNodeStats(b, node) or {},
		}
		for _, linked in ipairs(node.linked or {}) do
			if linked and included[linked.id] and linked.id ~= id then
				local a, bId = id, linked.id
				if a > bId then a, bId = bId, a end
				local edgeKey = tostring(a) .. ":" .. tostring(bId)
				if not seenEdge[edgeKey] then
					seenEdge[edgeKey] = true
					edgesOut[#edgesOut + 1] = {
						a = a,
						b = bId,
						alloc = (b.spec.allocNodes[a] ~= nil and b.spec.allocNodes[bId] ~= nil),
					}
				end
			end
		end
	end

	if #nodesOut == 0 then return nil end
	return {
		bounds = { minX = minX, maxX = maxX, minY = minY, maxY = maxY },
		classStarts = classStarts,
		nodes = nodesOut,
		edges = edgesOut,
	}
end

local HARD_PROTECTED_KEYSTONES = {
	["Chaos Inoculation"] = true,
	["Blood Magic"] = true,
}

local SOFT_PROTECTED_KEYSTONES = {
	["Divine Shield"] = true,
	["Mind Over Matter"] = true,
	["Ghost Dance"] = true,
	["Wicked Ward"] = true,
	["Glancing Blows"] = true,
	["Vaal Pact"] = true,
	["Zealot's Oath"] = true,
	["Necromantic Aegis"] = true,
	["Minion Instability"] = true,
	["Unwavering Stance"] = true,
	["Elemental Overload"] = true,
	["Elemental Equilibrium"] = true,
	["Pain Attunement"] = true,
	["Eldritch Battery"] = true,
}

local function isHardForbiddenPassiveNode(node, protectSpectreLimit)
	if not node then return true end
	if node.type == "ClassStart" or node.ascendancyName or node.type == "Socket" or node.isMultipleChoiceOption then
		return true
	end
	if node.dn and HARD_PROTECTED_KEYSTONES[node.dn] then
		return true
	end
	if protectSpectreLimit and nodeGrantsSpectreLimit(node) then
		return true
	end
	return false
end

local function isSoftProtectedPassiveNode(b, node)
	if not node then return false end
	if node.type == "Keystone" then
		return true
	end
	if node.dn and SOFT_PROTECTED_KEYSTONES[node.dn] then
		return true
	end
	local stats = resolveNodeStats(b, node)
	for _, line in ipairs(stats) do
		local lower = tostring(line or ""):lower()
		if lower:find("cannot be frozen", 1, true)
			or lower:find("cannot be stunned", 1, true)
			or lower:find("cannot be chilled", 1, true)
			or lower:find("cannot be ignited", 1, true)
			or lower:find("cannot be shocked", 1, true)
			or lower:find("cannot be poisoned", 1, true)
			or lower:find("corrupted blood cannot be inflicted", 1, true)
			or lower:find("bleeding cannot be inflicted", 1, true)
			or lower:find("unaffected by ", 1, true)
			or lower:find("immune to ", 1, true)
			or lower:find("cannot be cursed", 1, true)
			or lower:match("chance to gain an? .*charge")
			or lower:match("minimum .*charge")
			or lower:find("gain onslaught", 1, true)
			or lower:find("gain phasing", 1, true)
			or lower:find("gain elusive", 1, true) then
			return true
		end
	end
	return false
end

local function buildMasteryEffectNode(b, node, effect)
	local effectNode = {
		id = node.id,
		type = node.type,
		name = node.name,
		dn = node.dn,
		sd = {},
	}
	for i, sd in ipairs(effect.sd or {}) do
		effectNode.sd[i] = sd
	end
	b.spec.tree:ProcessStats(effectNode)
	return effectNode
end

local function runAnalyzePassives(b, params)
	local objective = params.objective or "balanced"
	local limit = tonumber(params.limit) or 8
	if not b.spec or not b.spec.allocNodes then
		return { weakNodes = {}, bestNextNodes = {}, swaps = {}, masterySwaps = {}, treeMap = nil }
	end
	b.spec:BuildAllDependsAndPaths()
	local calcFunc, calcBase = b.calcsTab:GetMiscCalculator(b)
	local baseMetrics = extractMetrics(calcBase, b)
	local baseLightDM = baseMetrics.defenseMechanics
	local useFullDPS = baseMetrics.activeDpsField == "FullDPS"
	local protectSpectreLimit, configuredSpectres = isSpectreLimitProtected(b, baseMetrics)
	local function buildPassiveCtx(removeSet, addSet)
		local ctx = {}
		if removeSet then ctx.removeNodes = removeSet end
		if addSet then ctx.addNodes = addSet end
		if nodesMayAffectDefenseExemption(removeSet) or nodesMayAffectDefenseExemption(addSet) then
			local ov = {}
			if removeSet then ov.removeNodes = removeSet end
			if addSet then ov.addNodes = addSet end
			ctx.overrideForDefense = ov
		else
			ctx.defenseMechanics = baseLightDM
		end
		return ctx
	end

	-- Track already-used mastery effects across the whole spec
	local usedMasteryEffects = {}
	for mNodeId, effId in pairs(b.spec.masterySelections or {}) do
		if effId then usedMasteryEffects[effId] = mNodeId end
	end

	-- -----------------------------------------------------------------------
	-- 1. Evaluate 1~3 point removable terminal branches & weak leaf nodes
	-- -----------------------------------------------------------------------
	local weakNodes = {}
	local weakBranches = {}
	local softTradeoffBranches = {}
	local seenBranchKey = {}

	for nodeId, node in pairs(b.spec.allocNodes) do
		if node and node.depends and #node.depends >= 1 and #node.depends <= 3 then
			local branchNodes = node.depends
			local hasHardForbidden = false
			local softNames = {}
			local nodeIds = {}
			local nodeNames = {}
			local removeSet = {}

			for _, dNode in ipairs(branchNodes) do
				if isHardForbiddenPassiveNode(dNode, protectSpectreLimit) then
					hasHardForbidden = true
					break
				end
				if isSoftProtectedPassiveNode(b, dNode) then
					softNames[#softNames + 1] = dNode.dn or ("Node " .. tostring(dNode.id))
				end
				nodeIds[#nodeIds + 1] = dNode.id
				nodeNames[#nodeNames + 1] = dNode.dn or ("Node " .. tostring(dNode.id))
				removeSet[dNode] = true
			end

			if not hasHardForbidden then
				table.sort(nodeIds)
				local bKey = table.concat(nodeIds, ",")
				if not seenBranchKey[bKey] then
					seenBranchKey[bKey] = true
					local ok, out = pcall(calcFunc, { removeNodes = removeSet }, useFullDPS)
					if ok and out then
						local after = extractMetrics(out, b, buildPassiveCtx(removeSet, nil))
						-- Check core operational breaks (allow res/attr deficit to be checked later on full swap;
						-- for standalone weakNodes disallow EB/mana/CI/BM/limits!)
						local coreBroken = isHardConstraintBroken(baseMetrics, after, configuredSpectres, { ignoreAttributes = true, ignoreResists = true })
						if not coreBroken then
							local delta = computeDelta(baseMetrics, after)
							local lossScore = -scoreMetricsDelta(delta, objective)
							local lossPerPoint = lossScore / #nodeIds
							local branchEntry = {
								rootNodeId = node.id,
								rootNodeName = node.dn or ("Node " .. tostring(node.id)),
								nodeIds = nodeIds,
								nodeNames = nodeNames,
								removeSet = removeSet,
								pointCount = #nodeIds,
								lossScore = tonumber(string.format("%.2f", lossScore)),
								lossPerPoint = tonumber(string.format("%.2f", lossPerPoint)),
								softNames = softNames,
								after = after,
								delta = delta,
							}
							if #softNames == 0 then
								weakBranches[#weakBranches + 1] = branchEntry
								if #nodeIds == 1 then
									local fullBroken = isHardConstraintBroken(baseMetrics, after, configuredSpectres)
									if not fullBroken then
										weakNodes[#weakNodes + 1] = {
											nodeId = node.id,
											nodeName = node.dn or ("Node " .. tostring(node.id)),
											nodeType = node.type,
											stats = resolveNodeStats(b, node),
											before = baseMetrics,
											after = after,
											delta = delta,
											lossScore = tonumber(string.format("%.2f", math.max(0, lossScore))),
											patch = { type = "modifyNodes", removeNodeIds = { node.id }, addNodeIds = {} },
										}
									end
								end
							elseif #nodeIds <= 2 then
								-- Soft-protected synergy node (e.g. Divine Shield / MoM / Ghost Dance):
								-- NEVER put into weakNodes; only kept for high-threshold tradeoff swaps (>= 5.0 net gain)
								softTradeoffBranches[#softTradeoffBranches + 1] = branchEntry
							end
						end
					end
				end
			end
		end
	end

	-- -----------------------------------------------------------------------
	-- 2. Mastery Swaps (0 point cost: swap effect on already-allocated Mastery)
	-- -----------------------------------------------------------------------
	local masterySwaps = {}
	for nodeId, node in pairs(b.spec.allocNodes) do
		if node and node.type == "Mastery" and b.spec.masterySelections and b.spec.masterySelections[nodeId] then
			local oldEffectId = b.spec.masterySelections[nodeId]
			local oldEffect = b.spec.tree and b.spec.tree.masteryEffects and b.spec.tree.masteryEffects[oldEffectId]
			for _, me in ipairs(node.masteryEffects or {}) do
				local effId = me.effect
				if effId and effId ~= oldEffectId and (not usedMasteryEffects[effId] or usedMasteryEffects[effId] == nodeId) then
					local effect = b.spec.tree.masteryEffects[effId]
					if effect then
						local effectNode = buildMasteryEffectNode(b, node, effect)
						local ok, out = pcall(calcFunc, { removeNodes = { [node] = true }, addNodes = { [effectNode] = true } }, useFullDPS)
						if ok and out then
							local after = extractMetrics(out, b, buildPassiveCtx({ [node] = true }, { [effectNode] = true }))
							if not isHardConstraintBroken(baseMetrics, after, configuredSpectres) then
								local delta = computeDelta(baseMetrics, after)
								local gainScore = scoreMetricsDelta(delta, objective)
								if gainScore > 0.35 then
									masterySwaps[#masterySwaps + 1] = {
										nodeId = node.id,
										nodeName = node.dn or ("Mastery " .. tostring(node.id)),
										oldEffectId = oldEffectId,
										effectId = effId,
										oldStats = (oldEffect and oldEffect.sd) or resolveNodeStats(b, node),
										newStats = effect.sd or {},
										gainScore = tonumber(string.format("%.2f", gainScore)),
										before = baseMetrics,
										after = after,
										delta = delta,
										patch = {
											type = "setMastery",
											nodeId = node.id,
											effectId = effId,
											oldEffectId = oldEffectId,
										},
									}
								end
							end
						end
					end
				end
			end
		end
	end
	table.sort(masterySwaps, function(a, b2) return a.gainScore > b2.gainScore end)
	local topMasterySwaps = {}
	for i = 1, math.min(#masterySwaps, limit) do
		topMasterySwaps[#topMasterySwaps + 1] = masterySwaps[i]
	end

	-- -----------------------------------------------------------------------
	-- 3. 1~4 Step BFS Pathfinding (Notables, Jewel Sockets, Unallocated Masteries)
	-- -----------------------------------------------------------------------
	local MAX_BFS_DEPTH = 4
	local distMap = {}
	local parentMap = {}
	local anchorMap = {}
	local queue = {}
	local qHead = 1

	for nodeId, node in pairs(b.spec.allocNodes) do
		if node and not node.ascendancyName and not node.isBlighted and not node.isProxy then
			distMap[nodeId] = 0
			anchorMap[nodeId] = nodeId
			queue[#queue + 1] = node
		end
	end

	local bfsTargets = {}
	local bfsTargetSeen = {}

	while qHead <= #queue do
		local cur = queue[qHead]
		qHead = qHead + 1
		local curDist = distMap[cur.id] or 0
		if curDist < MAX_BFS_DEPTH then
			for _, linked in ipairs(cur.linked or {}) do
				if linked and linked.id and not b.spec.allocNodes[linked.id]
					and not linked.ascendancyName and not linked.isBlighted and not linked.isProxy
					and linked.type ~= "ClassStart" then
					if distMap[linked.id] == nil then
						local nextDist = curDist + 1
						distMap[linked.id] = nextDist
						parentMap[linked.id] = cur.id
						anchorMap[linked.id] = anchorMap[cur.id]
						if linked.type ~= "Mastery" and nextDist < MAX_BFS_DEPTH then
							queue[#queue + 1] = linked
						end
						local isTarget = (nextDist == 1)
							or (linked.type == "Notable")
							or (linked.type == "Socket")
							or (linked.type == "Mastery")
						if isTarget and not bfsTargetSeen[linked.id] then
							bfsTargetSeen[linked.id] = true
							bfsTargets[#bfsTargets + 1] = linked
						end
					end
				end
			end
		end
	end

	-- Also include unallocated Mastery nodes in wheels where a Notable is already allocated (1 point cost)
	for _, node in pairs(b.spec.nodes) do
		if node and node.type == "Mastery" and not b.spec.allocNodes[node.id]
			and not node.ascendancyName and not node.isBlighted and not node.isProxy
			and not bfsTargetSeen[node.id] and node.group and type(node.group.n) == "table" then
			local wheelAnchor = nil
			for _, gid in ipairs(node.group.n) do
				local gn = b.spec.nodes[tonumber(gid) or gid]
				if gn and gn.type == "Notable" and b.spec.allocNodes[gn.id] then
					wheelAnchor = gn.id
					break
				end
			end
			if wheelAnchor then
				distMap[node.id] = 1
				parentMap[node.id] = wheelAnchor
				anchorMap[node.id] = wheelAnchor
				bfsTargetSeen[node.id] = true
				bfsTargets[#bfsTargets + 1] = node
			end
		end
	end

	local function reconstructPath(targetId)
		local rev = {}
		local curId = targetId
		local guard = 0
		while curId and not b.spec.allocNodes[curId] and guard < 8 do
			rev[#rev + 1] = curId
			curId = parentMap[curId]
			guard = guard + 1
		end
		local path = {}
		for i = #rev, 1, -1 do
			path[#path + 1] = rev[i]
		end
		return path
	end

	local bestNextNodes = {}
	for _, node in ipairs(bfsTargets) do
		local pathNodeIds = reconstructPath(node.id)
		local pointCost = #pathNodeIds
		if pointCost >= 1 and pointCost <= MAX_BFS_DEPTH then
			if node.type == "Mastery" then
				-- Evaluate available mastery effects for this unallocated mastery
				local bestEffectEntry = nil
				for _, me in ipairs(node.masteryEffects or {}) do
					local effId = me.effect
					if effId and not usedMasteryEffects[effId] then
						local effect = b.spec.tree and b.spec.tree.masteryEffects and b.spec.tree.masteryEffects[effId]
						if effect then
							local effectNode = buildMasteryEffectNode(b, node, effect)
							local addSet = { [effectNode] = true }
							for _, pid in ipairs(pathNodeIds) do
								if pid ~= node.id then
									local pn = b.spec.nodes[pid]
									if pn then addSet[pn] = true end
								end
							end
							local ok, out = pcall(calcFunc, { addNodes = addSet }, useFullDPS)
							if ok and out then
								local after = extractMetrics(out, b, buildPassiveCtx(nil, addSet))
								if not isHardConstraintBroken(baseMetrics, after, configuredSpectres) then
									local delta = computeDelta(baseMetrics, after)
									local gainScore = scoreMetricsDelta(delta, objective)
									local gainPerPoint = gainScore / pointCost
									if gainScore > 0.3 and gainPerPoint > 0.2 then
										if not bestEffectEntry or gainPerPoint > bestEffectEntry.gainPerPoint then
											bestEffectEntry = {
												nodeId = node.id,
												nodeName = node.dn or ("Mastery " .. tostring(node.id)),
												nodeType = "Mastery",
												effectId = effId,
												stats = effect.sd or {},
												pathNodeIds = pathNodeIds,
												pointCost = pointCost,
												anchorNodeId = anchorMap[node.id],
												gainScore = tonumber(string.format("%.2f", gainScore)),
												gainPerPoint = tonumber(string.format("%.2f", gainPerPoint)),
												before = baseMetrics,
												after = after,
												delta = delta,
												patch = {
													type = "setMastery",
													nodeId = node.id,
													effectId = effId,
													addNodeIds = pathNodeIds,
												},
											}
										end
									end
								end
							end
						end
					end
				end
				if bestEffectEntry then
					bestNextNodes[#bestNextNodes + 1] = bestEffectEntry
				end
			else
				local addSet = {}
				for _, pid in ipairs(pathNodeIds) do
					local pn = b.spec.nodes[pid]
					if pn then addSet[pn] = true end
				end
				local ok, out = pcall(calcFunc, { addNodes = addSet }, useFullDPS)
				if ok and out then
					local after = extractMetrics(out, b, buildPassiveCtx(nil, addSet))
					if not isHardConstraintBroken(baseMetrics, after, configuredSpectres) then
						local delta = computeDelta(baseMetrics, after)
						local gainScore = scoreMetricsDelta(delta, objective)
						local gainPerPoint = gainScore / pointCost
						if gainScore > 0.25 and gainPerPoint > 0.2 then
							bestNextNodes[#bestNextNodes + 1] = {
								nodeId = node.id,
								nodeName = node.dn or ("Node " .. tostring(node.id)),
								nodeType = node.type,
								stats = resolveNodeStats(b, node),
								pathNodeIds = pathNodeIds,
								pointCost = pointCost,
								anchorNodeId = anchorMap[node.id],
								gainScore = tonumber(string.format("%.2f", gainScore)),
								gainPerPoint = tonumber(string.format("%.2f", gainPerPoint)),
								before = baseMetrics,
								after = after,
								delta = delta,
								patch = {
									type = "modifyNodes",
									addNodeIds = pathNodeIds,
									removeNodeIds = {},
								},
							}
						end
					end
				end
			end
		end
	end

	table.sort(weakNodes, function(a, b2) return a.lossScore < b2.lossScore end)
	table.sort(weakBranches, function(a, b2)
		if a.lossPerPoint ~= b2.lossPerPoint then return a.lossPerPoint < b2.lossPerPoint end
		return a.pointCount < b2.pointCount
	end)
	table.sort(bestNextNodes, function(a, b2)
		if math.abs(a.gainPerPoint - b2.gainPerPoint) > 0.05 then
			return a.gainPerPoint > b2.gainPerPoint
		end
		return a.gainScore > b2.gainScore
	end)

	local charLevel = math.floor(num(b.characterLevel, 1))
	local remainingLevelPoints = math.max(0, 100 - charLevel)
	local topWeak, topNext = {}, {}
	for i = 1, math.min(#weakNodes, limit) do topWeak[#topWeak + 1] = weakNodes[i] end
	if remainingLevelPoints > 0 then
		local seenMasteryEffectOut = {}
		for _, entry in ipairs(bestNextNodes) do
			if #topNext >= limit then break end
			local cost = tonumber(entry.pointCost) or 1
			if cost <= remainingLevelPoints then
				if entry.nodeType == "Mastery" and entry.effectId then
					if not seenMasteryEffectOut[entry.effectId] then
						seenMasteryEffectOut[entry.effectId] = true
						topNext[#topNext + 1] = entry
					end
				else
					topNext[#topNext + 1] = entry
				end
			end
		end
	end

	-- -----------------------------------------------------------------------
	-- 4. 1~3 Point Branch Pruning + Multi-Step Reorganization Swaps
	-- -----------------------------------------------------------------------
	local swaps = {}
	local seenSwapKey = {}

	local function tryBranchSwap(branch, target, isTradeoff)
		if target.pointCost > branch.pointCount then return end
		if target.nodeType == "Mastery" then return end -- modifyNodes only; mastery swaps handled separately
		-- Ensure target's anchor is NOT being removed in branch
		local removeIdSet = {}
		for _, rid in ipairs(branch.nodeIds) do removeIdSet[rid] = true end
		if target.anchorNodeId and removeIdSet[target.anchorNodeId] then return end
		local addSet = {}
		local addNames = {}
		for _, pid in ipairs(target.pathNodeIds) do
			if removeIdSet[pid] then return end
			local pn = b.spec.nodes[pid]
			if not pn then return end
			addSet[pn] = true
			addNames[#addNames + 1] = pn.dn or ("Node " .. tostring(pid))
		end

		local sKey = table.concat(branch.nodeIds, ",") .. "->" .. table.concat(target.pathNodeIds, ",")
		if seenSwapKey[sKey] then return end
		seenSwapKey[sKey] = true

		local ok, out = pcall(calcFunc, { removeNodes = branch.removeSet, addNodes = addSet }, useFullDPS)
		if not ok or not out then return end
		local after = extractMetrics(out, b, buildPassiveCtx(branch.removeSet, addSet))
		if isHardConstraintBroken(baseMetrics, after, configuredSpectres) then return end

		local delta = computeDelta(baseMetrics, after)
		local netScore = scoreMetricsDelta(delta, objective)
		local minThreshold = isTradeoff and 5.0 or 0.5
		if netScore < minThreshold then return end

		swaps[#swaps + 1] = {
			removeNode = branch.rootNodeName,
			removeNodes = branch.nodeNames,
			addNode = target.nodeName,
			addNodes = addNames,
			pointsFreed = branch.pointCount,
			pointCost = target.pointCost,
			netScore = tonumber(string.format("%.2f", netScore)),
			isTradeoff = isTradeoff == true,
			tradeoffKeystone = isTradeoff and branch.softNames[1] or nil,
			tradeoffNodes = isTradeoff and branch.softNames or nil,
			before = baseMetrics,
			after = after,
			delta = delta,
			patch = {
				type = "modifyNodes",
				removeNodeIds = branch.nodeIds,
				addNodeIds = target.pathNodeIds,
			},
		}
	end

	-- Pick up to 6 weakest normal branches (covering sizes 1, 2, 3) and pair with top 6 targets
	local candBranches = {}
	local countBySize = { [1] = 0, [2] = 0, [3] = 0 }
	for _, br in ipairs(weakBranches) do
		local c = countBySize[br.pointCount] or 0
		if c < 3 and #candBranches < 8 then
			countBySize[br.pointCount] = c + 1
			candBranches[#candBranches + 1] = br
		end
	end
	for _, br in ipairs(candBranches) do
		for j = 1, math.min(#bestNextNodes, 8) do
			tryBranchSwap(br, bestNextNodes[j], false)
		end
	end

	-- Soft-protected tradeoff swaps (strictly requires netScore >= 5.0 & zero hard violations)
	table.sort(softTradeoffBranches, function(a, b2) return a.lossPerPoint < b2.lossPerPoint end)
	for i = 1, math.min(#softTradeoffBranches, 3) do
		for j = 1, math.min(#bestNextNodes, 5) do
			tryBranchSwap(softTradeoffBranches[i], bestNextNodes[j], true)
		end
	end

	table.sort(swaps, function(a, b2)
		local ea = a.isTradeoff and (a.netScore - 3.0) or a.netScore
		local eb = b2.isTradeoff and (b2.netScore - 3.0) or b2.netScore
		return ea > eb
	end)
	local topSwaps = {}
	for i = 1, math.min(#swaps, 6) do topSwaps[#topSwaps + 1] = swaps[i] end

	local focusNodeIds = {}
	for _, w in ipairs(topWeak) do focusNodeIds[w.nodeId] = true end
	for _, n in ipairs(topNext) do
		focusNodeIds[n.nodeId] = true
		for _, pid in ipairs(n.pathNodeIds or {}) do focusNodeIds[pid] = true end
	end
	for _, s in ipairs(topSwaps) do
		for _, id in ipairs((s.patch and s.patch.removeNodeIds) or {}) do focusNodeIds[id] = true end
		for _, id in ipairs((s.patch and s.patch.addNodeIds) or {}) do focusNodeIds[id] = true end
	end
	for _, m in ipairs(topMasterySwaps) do focusNodeIds[m.nodeId] = true end

	return {
		weakNodes = topWeak,
		bestNextNodes = topNext,
		remainingLevelUpPoints = remainingLevelPoints,
		swaps = topSwaps,
		masterySwaps = topMasterySwaps,
		treeMap = buildPassiveTreeMap(b, focusNodeIds),
	}
end

-- ---------------------------------------------------------------------------
-- Slot Stat Weights & Potential Scoring (Official PoE Trade Stat IDs)
-- All IDs below are audited against catalog.international.json & catalog.json.
-- ---------------------------------------------------------------------------
local PROBE_MODS = {
	-- Core Life / Energy Shield / Local Armour Defences
	{ id = "pseudo.pseudo_total_life", line = "+80 to maximum Life", value = 80, label = "最大生命" },
	{ id = "explicit.stat_983749596", line = "10% increased maximum Life", value = 10, label = "最大生命百分比", scope = "lifePct" },
	{ id = "pseudo.pseudo_total_energy_shield", line = "+80 to maximum Energy Shield", value = 80, label = "最大能量护盾", scope = "globalEs" },
	{ id = "explicit.stat_2482852589", line = "15% increased maximum Energy Shield", value = 15, label = "最大护盾百分比", scope = "esPct" },
	{ id = "explicit.stat_3484657501", line = "+300 to Armour", value = 300, label = "底材护甲值", scope = "armourOrShield" },
	{ id = "explicit.stat_1062208444", line = "90% increased Armour", value = 90, label = "底材护甲百分比", scope = "armourOrShield" },
	{ id = "explicit.stat_53045048", line = "+300 to Evasion Rating", value = 300, label = "底材闪避值", scope = "armourOrShield" },
	{ id = "explicit.stat_124859000", line = "90% increased Evasion Rating", value = 90, label = "底材闪避百分比", scope = "armourOrShield" },
	{ id = "explicit.stat_4052037485", line = "+80 to maximum Energy Shield", value = 80, label = "底材能量护盾", scope = "armourOrShield" },
	{ id = "explicit.stat_4015621042", line = "90% increased Energy Shield", value = 90, label = "底材护盾百分比", scope = "armourOrShield" },

	-- Resistances, Max Resistances, Suppression, Block, Regen, Mana, Utility
	{ id = "pseudo.pseudo_total_elemental_resistance", line = "+30% to all Elemental Resistances", value = 90, label = "总元素抗性" },
	{ id = "pseudo.pseudo_total_chaos_resistance", line = "+30% to Chaos Resistance", value = 30, label = "混沌抗性" },
	{ id = "explicit.stat_3680664274", line = "+14% chance to Suppress Spell Damage", value = 14, label = "法术压制率", scope = "armourOrShield" },
	{ id = "explicit.stat_4095671657", line = "+2% to maximum Fire Resistance", value = 2, label = "最大火焰抗性", scope = "maxRes" },
	{ id = "explicit.stat_3676141501", line = "+2% to maximum Cold Resistance", value = 2, label = "最大冰霜抗性", scope = "maxRes" },
	{ id = "explicit.stat_1011760251", line = "+2% to maximum Lightning Resistance", value = 2, label = "最大闪电抗性", scope = "maxRes" },
	{ id = "explicit.stat_1978899297", line = "+2% to all maximum Elemental Resistances", value = 2, label = "全最大元素抗性", scope = "allMaxRes" },
	{ id = "explicit.stat_4253454700", line = "+8% Chance to Block", value = 8, label = "盾牌攻击格挡率", scope = "shieldOnly" },
	{ id = "explicit.stat_561307714", line = "+12% Chance to Block Spell Damage", value = 12, label = "法术格挡率", scope = "shieldOnly" },
	{ id = "explicit.stat_3325883026", line = "Regenerate 60 Life per second", value = 60, label = "生命每秒回复", scope = "nonWeapon" },
	{ id = "pseudo.pseudo_total_mana", line = "+65 to maximum Mana", value = 65, label = "最大魔力" },
	{ id = "explicit.stat_789117908", line = "50% increased Mana Regeneration Rate", value = 50, label = "魔力回复速率", scope = "manaRegen" },
	{ id = "explicit.stat_677564538", line = "Non-Channelling Skills have -7 to Total Mana Cost", value = 7, label = "非引导技能减蓝耗", scope = "ringOrAmulet" },
	{ id = "explicit.stat_1269219558", line = "10% increased Mana Reservation Efficiency of Skills", value = 10, label = "魔力保留效率", scope = "reservationSlot" },
	{ id = "pseudo.pseudo_increased_movement_speed", line = "30% increased Movement Speed", value = 30, label = "移动速度", scope = "bootsOnly" },
	{ id = "explicit.stat_3741323227", line = "25% increased Flask Effect Duration", value = 25, label = "药剂持续时间", scope = "beltOnly" },
	{ id = "explicit.stat_1452809865", line = "25% increased Flask Charges gained", value = 25, label = "药剂充能获取", scope = "beltOnly" },
	{ id = "explicit.stat_644456512", line = "15% reduced Flask Charges used", value = 15, label = "药剂充能消耗降低", scope = "beltOnly" },

	-- Attributes & Accuracy
	{ id = "pseudo.pseudo_total_strength", line = "+45 to Strength", value = 45, label = "力量" },
	{ id = "pseudo.pseudo_total_dexterity", line = "+45 to Dexterity", value = 45, label = "敏捷" },
	{ id = "pseudo.pseudo_total_intelligence", line = "+45 to Intelligence", value = 45, label = "智慧" },
	{ id = "pseudo.pseudo_total_all_attributes", line = "+25 to all Attributes", value = 25, label = "全属性", scope = "allAttr" },
	{ id = "explicit.stat_803737631", line = "+350 to Accuracy Rating", value = 350, label = "命中值", scope = "accuracy" },

	-- Speed & Critical Strikes
	{ id = "explicit.stat_681332047", line = "15% increased Attack Speed", value = 15, label = "攻击速度", scope = "globalAttackSpeed" },
	{ id = "explicit.stat_210067635", line = "20% increased Attack Speed", value = 20, label = "武器局部攻速", scope = "attackWeaponOnly" },
	{ id = "explicit.stat_2891184298", line = "16% increased Cast Speed", value = 16, label = "施法速度", scope = "castSpeed" },
	{ id = "explicit.stat_2375316951", line = "30% increased Critical Strike Chance", value = 30, label = "武器局部暴击率", scope = "attackWeaponOnly" },
	{ id = "explicit.stat_587431675", line = "35% increased Global Critical Strike Chance", value = 35, label = "全局暴击率", scope = "globalCrit" },
	{ id = "explicit.stat_737908626", line = "80% increased Critical Strike Chance for Spells", value = 80, label = "法术暴击率", scope = "casterWeaponOrShield" },
	{ id = "explicit.stat_3556824919", line = "+35% to Global Critical Strike Multiplier", value = 35, label = "全局暴击伤害", scope = "critMulti" },

	-- Weapon Local Flat & % Damage (Attack Weapons)
	{ id = "explicit.stat_1940865751", line = "Adds 25 to 50 Physical Damage", value = 37, label = "武器物理点伤", scope = "attackWeaponOnly" },
	{ id = "explicit.stat_1509134228", line = "120% increased Physical Damage", value = 120, label = "武器物理百分比", scope = "attackWeaponOnly" },
	{ id = "explicit.stat_709508406", line = "Adds 60 to 120 Fire Damage", value = 90, label = "武器火焰点伤", scope = "attackWeaponOnly" },
	{ id = "explicit.stat_1037193709", line = "Adds 60 to 120 Cold Damage", value = 90, label = "武器冰霜点伤", scope = "attackWeaponOnly" },
	{ id = "explicit.stat_3336890334", line = "Adds 15 to 170 Lightning Damage", value = 92, label = "武器闪电点伤", scope = "attackWeaponOnly" },
	{ id = "explicit.stat_2223678961", line = "Adds 40 to 80 Chaos Damage", value = 60, label = "武器混沌点伤", scope = "attackWeaponOnly" },
	{ id = "explicit.stat_3885405204", line = "Bow Attacks fire an additional Arrow", value = 1, label = "弓额外箭矢", scope = "bowOrQuiver" },
	{ id = "explicit.stat_1241625305", line = "35% increased Damage with Bow Skills", value = 35, label = "弓类技能伤害", scope = "quiverOnly" },

	-- Global Attack & Spell Flat / % Damage
	{ id = "explicit.stat_3032590688", line = "Adds 15 to 25 Physical Damage to Attacks", value = 20, label = "攻击物理点伤", scope = "attackFlat" },
	{ id = "explicit.stat_1573130764", line = "Adds 20 to 40 Fire Damage to Attacks", value = 30, label = "攻击火焰点伤", scope = "attackFlat" },
	{ id = "explicit.stat_4067062424", line = "Adds 20 to 40 Cold Damage to Attacks", value = 30, label = "攻击冰霜点伤", scope = "attackFlat" },
	{ id = "explicit.stat_1754445556", line = "Adds 5 to 60 Lightning Damage to Attacks", value = 32, label = "攻击闪电点伤", scope = "attackFlat" },
	{ id = "explicit.stat_674553446", line = "Adds 15 to 30 Chaos Damage to Attacks", value = 22, label = "攻击混沌点伤", scope = "attackFlat" },
	{ id = "explicit.stat_387439868", line = "35% increased Elemental Damage with Attack Skills", value = 35, label = "攻击元素伤害", scope = "wed" },
	{ id = "explicit.stat_2974417149", line = "60% increased Spell Damage", value = 60, label = "法术伤害", scope = "spellDamage" },
	{ id = "explicit.stat_1133016593", line = "Adds 35 to 70 Fire Damage to Spells", value = 52, label = "法术火焰点伤", scope = "casterWeaponOnly" },
	{ id = "explicit.stat_2469416729", line = "Adds 35 to 70 Cold Damage to Spells", value = 52, label = "法术冰霜点伤", scope = "casterWeaponOnly" },
	{ id = "explicit.stat_2831165374", line = "Adds 10 to 100 Lightning Damage to Spells", value = 55, label = "法术闪电点伤", scope = "casterWeaponOnly" },
	{ id = "explicit.stat_2300399854", line = "Adds 25 to 50 Chaos Damage to Spells", value = 37, label = "法术混沌点伤", scope = "casterWeaponOnly" },
	{ id = "explicit.stat_3962278098", line = "30% increased Fire Damage", value = 30, label = "火焰伤害", scope = "eleIncDamage" },
	{ id = "explicit.stat_3291658075", line = "30% increased Cold Damage", value = 30, label = "冰霜伤害", scope = "eleIncDamage" },
	{ id = "explicit.stat_2231156303", line = "30% increased Lightning Damage", value = 30, label = "闪电伤害", scope = "eleIncDamage" },
	{ id = "explicit.stat_736967255", line = "30% increased Chaos Damage", value = 30, label = "混沌伤害", scope = "eleIncDamage" },

	-- Damage over Time Multipliers
	{ id = "explicit.stat_3988349707", line = "+25% to Damage over Time Multiplier", value = 25, label = "持续伤害加成", scope = "dotMulti" },
	{ id = "explicit.stat_3382807662", line = "+25% to Fire Damage over Time Multiplier", value = 25, label = "火焰持续伤害加成", scope = "eleDotMulti" },
	{ id = "explicit.stat_1950806024", line = "+25% to Cold Damage over Time Multiplier", value = 25, label = "冰霜持续伤害加成", scope = "eleDotMulti" },
	{ id = "explicit.stat_4055307827", line = "+25% to Chaos Damage over Time Multiplier", value = 25, label = "混沌持续伤害加成", scope = "eleDotMulti" },
	{ id = "explicit.stat_1314617696", line = "+25% to Physical Damage over Time Multiplier", value = 25, label = "物理持续伤害加成", scope = "eleDotMulti" },

	-- Gem Levels
	{ id = "explicit.stat_4283407333", line = "+1 to Level of all Skill Gems", value = 1, label = "全技能宝石等级", scope = "amuletOnly" },
	{ id = "explicit.stat_619213329", line = "+1 to Level of all Physical Skill Gems", value = 1, label = "全物理技能石等级", scope = "amuletOnly" },
	{ id = "explicit.stat_599749213", line = "+1 to Level of all Fire Skill Gems", value = 1, label = "全火焰技能石等级", scope = "amuletOnly" },
	{ id = "explicit.stat_1078455967", line = "+1 to Level of all Cold Skill Gems", value = 1, label = "全冰霜技能石等级", scope = "amuletOnly" },
	{ id = "explicit.stat_1147690586", line = "+1 to Level of all Lightning Skill Gems", value = 1, label = "全闪电技能石等级", scope = "amuletOnly" },
	{ id = "explicit.stat_67169579", line = "+1 to Level of all Chaos Skill Gems", value = 1, label = "全混沌技能石等级", scope = "amuletOnly" },
	{ id = "explicit.stat_124131830", line = "+1 to Level of all Spell Skill Gems", value = 1, label = "全法术技能石等级", scope = "casterWeaponOrShield" },
	{ id = "explicit.stat_1600707273", line = "+1 to Level of all Physical Spell Skill Gems", value = 1, label = "物理法术技能石等级", scope = "casterWeaponOrShield" },
	{ id = "explicit.stat_591105508", line = "+1 to Level of all Fire Spell Skill Gems", value = 1, label = "火焰法术技能石等级", scope = "casterWeaponOrShield" },
	{ id = "explicit.stat_2254480358", line = "+1 to Level of all Cold Spell Skill Gems", value = 1, label = "冰霜法术技能石等级", scope = "casterWeaponOrShield" },
	{ id = "explicit.stat_1545858329", line = "+1 to Level of all Lightning Spell Skill Gems", value = 1, label = "闪电法术技能石等级", scope = "casterWeaponOrShield" },
	{ id = "explicit.stat_4226189338", line = "+1 to Level of all Chaos Spell Skill Gems", value = 1, label = "混沌法术技能石等级", scope = "casterWeaponOrShield" },
	{ id = "explicit.stat_2162097452", line = "+2 to Level of all Minion Skill Gems", value = 2, label = "召唤生物技能石等级", scope = "helmetOnly" },
	{ id = "explicit.stat_2162097452", line = "+1 to Level of all Minion Skill Gems", value = 1, label = "召唤生物技能石等级", scope = "minionWeaponOrShield" },

	-- Minion Specific
	{ id = "explicit.stat_1589917703", line = "Minions deal 60% increased Damage", value = 60, label = "召唤生物伤害", scope = "minionSlot" },
	{ id = "explicit.stat_3091578504", line = "Minions have 25% increased Attack and Cast Speed", value = 25, label = "召唤生物攻施速", scope = "minionSlot" },
	{ id = "explicit.stat_491450213", line = "Minions have 50% increased Critical Strike Chance", value = 50, label = "召唤生物暴击率", scope = "minionSlot" },
	{ id = "explicit.stat_1854213750", line = "Minions have +30% to Critical Strike Multiplier", value = 30, label = "召唤生物暴击伤害", scope = "minionSlot" },
	{ id = "explicit.stat_770672621", line = "Minions have 30% increased maximum Life", value = 30, label = "召唤生物最大生命", scope = "minionSlot" },
}

local SLOT_BASE_TEMPLATE = {
	["Helmet"] = "Hubris Circlet",
	["Body Armour"] = "Vaal Regalia",
	["Gloves"] = "Sorcerer Gloves",
	["Boots"] = "Sorcerer Boots",
	["Amulet"] = "Amber Amulet",
	["Ring 1"] = "Two-Stone Ring",
	["Ring 2"] = "Two-Stone Ring",
	["Belt"] = "Stygian Vise",
	["Weapon 1"] = "Imbued Wand",
	["Weapon 2"] = "Titanium Spirit Shield",
}

local CASTER_WEAPON_TYPES = {
	["Wand"] = true,
	["Sceptre"] = true,
	["Rune Dagger"] = true,
	["Staff"] = true,
}

local ATTACK_WEAPON_TYPES = {
	["Bow"] = true,
	["Wand"] = true,
	["Claw"] = true,
	["Dagger"] = true,
	["Rune Dagger"] = true,
	["Sceptre"] = true,
	["One Handed Sword"] = true,
	["Thrusting One Handed Sword"] = true,
	["One Handed Axe"] = true,
	["One Handed Mace"] = true,
	["Two Handed Sword"] = true,
	["Two Handed Axe"] = true,
	["Two Handed Mace"] = true,
	["Warstaff"] = true,
}

local function isProbeAllowedForSlot(probe, slotName, itemType)
	local scope = probe.scope
	if not scope then return true end
	local isArmour4 = isArmourEldritchSlot(slotName)
	local isShield = (itemType == "Shield") or (slotName == "Weapon 2" and itemType == "")
	local isQuiver = (itemType == "Quiver")
	local isBow = (itemType == "Bow")
	local isRing = (slotName == "Ring 1" or slotName == "Ring 2")
	local isAmulet = (slotName == "Amulet")
	local isBelt = (slotName == "Belt")
	local isWeaponSlot = (slotName == "Weapon 1" or slotName == "Weapon 2") and not isShield and not isQuiver
	local isCasterWeapon = isWeaponSlot and (CASTER_WEAPON_TYPES[itemType] == true or itemType == "")
	local isAttackWeapon = isWeaponSlot and (ATTACK_WEAPON_TYPES[itemType] == true)

	if scope == "armourOrShield" then return isArmour4 or isShield end
	if scope == "globalEs" then return not (isArmour4 or isShield) end
	if scope == "lifePct" then return isBelt or slotName == "Body Armour" or isAmulet end
	if scope == "esPct" then return isAmulet or isBelt or isRing end
	if scope == "maxRes" then return isShield or slotName == "Body Armour" or isAmulet end
	if scope == "allMaxRes" then return isShield or slotName == "Body Armour" end
	if scope == "shieldOnly" then return isShield end
	if scope == "nonWeapon" then return not isWeaponSlot end
	if scope == "manaRegen" then return isRing or isAmulet or slotName == "Helmet" or isShield or isCasterWeapon end
	if scope == "ringOrAmulet" then return isRing or isAmulet end
	if scope == "reservationSlot" then return slotName == "Helmet" or isShield or isAmulet or slotName == "Body Armour" end
	if scope == "bootsOnly" then return slotName == "Boots" end
	if scope == "beltOnly" then return isBelt end
	if scope == "helmetOnly" then return slotName == "Helmet" end
	if scope == "amuletOnly" then return isAmulet end
	if scope == "quiverOnly" then return isQuiver end
	if scope == "bowOrQuiver" then return isBow or isQuiver end
	if scope == "allAttr" then return isAmulet or isRing or isBelt or slotName == "Body Armour" end
	if scope == "accuracy" then return slotName == "Gloves" or slotName == "Helmet" or isRing or isAmulet or isQuiver or isAttackWeapon end
	if scope == "globalAttackSpeed" then return slotName == "Gloves" or isRing or isAmulet or isQuiver or isShield end
	if scope == "attackWeaponOnly" then return isAttackWeapon end
	if scope == "castSpeed" then return isCasterWeapon or isShield or isRing or isAmulet or slotName == "Gloves" end
	if scope == "globalCrit" then return isRing or isAmulet or isQuiver or isShield or isCasterWeapon or slotName == "Helmet" end
	if scope == "casterWeaponOnly" then return isCasterWeapon end
	if scope == "casterWeaponOrShield" then return isCasterWeapon or isShield end
	if scope == "critMulti" then return isWeaponSlot or isAmulet or isRing or isQuiver or slotName == "Gloves" end
	if scope == "attackFlat" then return isRing or isAmulet or slotName == "Gloves" or isQuiver end
	if scope == "wed" then return isBelt or isRing or isAmulet or isQuiver or isAttackWeapon end
	if scope == "spellDamage" then return isCasterWeapon or isShield or isAmulet end
	if scope == "eleIncDamage" then return isCasterWeapon or isShield or isRing or isBelt or isAmulet end
	if scope == "dotMulti" then return isWeaponSlot or isQuiver or isAmulet or slotName == "Gloves" or isRing end
	if scope == "eleDotMulti" then return isWeaponSlot or isQuiver or isAmulet end
	if scope == "minionWeaponOrShield" then return isCasterWeapon or isShield end
	if scope == "minionSlot" then return isCasterWeapon or isShield or slotName == "Helmet" or slotName == "Gloves" or isRing or isAmulet end
	return true
end

local UNIQUE_MECHANIC_PATTERNS = {
	"triggers? ",
	"grants level %d+",
	"socketed .*gems are supported by",
	"converted to",
	"taken as",
	"cannot be ",
	"unaffected by ",
	"immune to ",
	"additional curse",
	"maximum number of ",
	"maximum .*charges",
	"minimum .*charges",
	"gain .*charge",
	"explode",
	"nearby enemies",
	"nearby allies",
	"allocates ",
	"instead of ",
	"counts as ",
	"while you have",
	"for each ",
	"per %d+ ",
	"on kill",
	"on hit",
	"on block",
	"onslaught",
	"tailwind",
	"elusive",
	"fortify",
	"unholy might",
	"phasing",
	"adrenaline",
	"lucky",
	"unlucky",
	"eldritch battery",
	"mind over matter",
	"acrobatics",
	"iron reflexes",
	"pain attunement",
	"ghost dance",
	"zealot's oath",
	"unwavering stance",
	"resolute technique",
	"point blank",
	"elemental overload",
	"blood magic",
	"chaos inoculation",
	"divine shield",
	"wicked ward",
	"glancing blows",
	"necromantic aegis",
}

local function classifyUniqueSlot(currentItem, baseMetrics, emptyMetrics)
	if not currentItem or not (currentItem.rarity == "UNIQUE" or currentItem.rarity == "RELIC") then
		return false, ""
	end
	if baseMetrics and emptyMetrics then
		if baseMetrics.chaosInoculation ~= emptyMetrics.chaosInoculation
			or baseMetrics.eldritchBattery ~= emptyMetrics.eldritchBattery
			or baseMetrics.bloodMagic ~= emptyMetrics.bloodMagic then
			return true, "提供关键基石/血蓝机制转换"
		end
		if (baseMetrics.curseLimit > emptyMetrics.curseLimit)
			or (baseMetrics.totemLimit > emptyMetrics.totemLimit)
			or (baseMetrics.spectreLimit > emptyMetrics.spectreLimit)
			or (baseMetrics.zombieLimit > emptyMetrics.zombieLimit)
			or (baseMetrics.skeletonLimit > emptyMetrics.skeletonLimit)
			or (baseMetrics.golemLimit > emptyMetrics.golemLimit)
			or (baseMetrics.brandLimit > emptyMetrics.brandLimit) then
			return true, "提供诅咒/图腾/召唤物上限加成"
		end
	end
	local allLines = {}
	for _, line in ipairs(currentItem.implicitModLines or {}) do allLines[#allLines + 1] = line end
	for _, line in ipairs(currentItem.explicitModLines or {}) do allLines[#allLines + 1] = line end
	for _, line in ipairs(allLines) do
		local text = StripEscapes(line.line or "")
		local lower = text:lower()
		for _, pat in ipairs(UNIQUE_MECHANIC_PATTERNS) do
			if lower:match(pat) then
				local shortText = #text > 72 and (text:sub(1, 69) .. "...") or text
				return true, "含特殊暗金机制：" .. shortText
			end
		end
	end
	return false, ""
end

local function computeSlotGap(baseMetrics, emptyMetrics, eldritchImplicits)
	local function eleGapFor(key, bRes, eRes, eMax)
		if isResistExemptInMetrics(emptyMetrics, key) then
			return 0
		end
		if isResistExemptInMetrics(baseMetrics, key) then
			return math.max(0, math.ceil(eMax - eRes))
		end
		return math.max(0, math.ceil(math.min(bRes, eMax) - eRes))
	end
	local fireGap = eleGapFor("fire", baseMetrics.fireRes, emptyMetrics.fireRes, emptyMetrics.fireResMax)
	local coldGap = eleGapFor("cold", baseMetrics.coldRes, emptyMetrics.coldRes, emptyMetrics.coldResMax)
	local lightGap = eleGapFor("lightning", baseMetrics.lightningRes, emptyMetrics.lightningRes, emptyMetrics.lightningResMax)
	local totalEleResGap = fireGap + coldGap + lightGap

	local chaosResGap = 0
	if not baseMetrics.chaosInoculation and not isResistExemptInMetrics(emptyMetrics, "chaos") then
		if isResistExemptInMetrics(baseMetrics, "chaos") then
			if emptyMetrics.chaosRes < 0 then
				chaosResGap = math.ceil(-emptyMetrics.chaosRes)
			end
		elseif baseMetrics.chaosRes >= 0 then
			chaosResGap = math.max(0, math.ceil(math.min(baseMetrics.chaosRes, emptyMetrics.chaosResMax) - emptyMetrics.chaosRes))
		end
	end

	local baseStrDef = math.max(0, math.ceil(baseMetrics.reqStr - baseMetrics.str))
	local emptyStrDef = math.max(0, math.ceil(emptyMetrics.reqStr - emptyMetrics.str))
	local strGap = math.max(0, emptyStrDef - baseStrDef)

	local baseDexDef = math.max(0, math.ceil(baseMetrics.reqDex - baseMetrics.dex))
	local emptyDexDef = math.max(0, math.ceil(emptyMetrics.reqDex - emptyMetrics.dex))
	local dexGap = math.max(0, emptyDexDef - baseDexDef)

	local baseIntDef = math.max(0, math.ceil(baseMetrics.reqInt - baseMetrics.int))
	local emptyIntDef = math.max(0, math.ceil(emptyMetrics.reqInt - emptyMetrics.int))
	local intGap = math.max(0, emptyIntDef - baseIntDef)

	local suppressionGap = 0
	if baseMetrics.spellSuppressionChance >= 99.5 then
		suppressionGap = math.max(0, math.ceil(100 - emptyMetrics.spellSuppressionChance))
	end

	local hitChanceGap = 0
	if baseMetrics.hitChance >= 99.5 and emptyMetrics.hitChance < 99.5 then
		hitChanceGap = tonumber(string.format("%.1f", math.max(0, 100 - emptyMetrics.hitChance)))
	end

	local manaReservationGap = 0
	if baseMetrics.manaUnreserved >= 0 and emptyMetrics.manaUnreserved < 0 then
		manaReservationGap = math.ceil(-emptyMetrics.manaUnreserved)
	end

	return {
		fireResGap = fireGap,
		coldResGap = coldGap,
		lightningResGap = lightGap,
		totalEleResGap = totalEleResGap,
		chaosResGap = chaosResGap,
		strGap = strGap,
		dexGap = dexGap,
		intGap = intGap,
		suppressionGap = suppressionGap,
		hitChanceGap = hitChanceGap,
		manaReservationGap = manaReservationGap,
		eldritchImplicits = eldritchImplicits or {},
	}
end

local function buildCompensatedBaseRaw(baseName, slotGap)
	local lines = {
		"Rarity: RARE",
		"Advisor Compensated Base",
		baseName,
		"Item Level: 84",
		"Implicits: 0",
	}
	if slotGap.fireResGap > 0 then lines[#lines + 1] = "+" .. tostring(slotGap.fireResGap) .. "% to Fire Resistance" end
	if slotGap.coldResGap > 0 then lines[#lines + 1] = "+" .. tostring(slotGap.coldResGap) .. "% to Cold Resistance" end
	if slotGap.lightningResGap > 0 then lines[#lines + 1] = "+" .. tostring(slotGap.lightningResGap) .. "% to Lightning Resistance" end
	if slotGap.chaosResGap > 0 then lines[#lines + 1] = "+" .. tostring(slotGap.chaosResGap) .. "% to Chaos Resistance" end
	if slotGap.strGap > 0 then lines[#lines + 1] = "+" .. tostring(slotGap.strGap) .. " to Strength" end
	if slotGap.dexGap > 0 then lines[#lines + 1] = "+" .. tostring(slotGap.dexGap) .. " to Dexterity" end
	if slotGap.intGap > 0 then lines[#lines + 1] = "+" .. tostring(slotGap.intGap) .. " to Intelligence" end
	if slotGap.suppressionGap > 0 then lines[#lines + 1] = "+" .. tostring(slotGap.suppressionGap) .. "% chance to Suppress Spell Damage" end
	if slotGap.hitChanceGap > 0 then lines[#lines + 1] = "+600 to Accuracy Rating" end
	if slotGap.manaReservationGap > 0 then lines[#lines + 1] = "12% increased Mana Reservation Efficiency of Skills" end
	return table.concat(lines, "\n") .. "\n"
end

local function runComputeSlotWeights(b, params)
	local objective = params.objective or "balanced"
	local slotsToScan = params.slots or {
		"Weapon 1", "Weapon 2", "Helmet", "Body Armour", "Gloves", "Boots", "Amulet", "Ring 1", "Ring 2", "Belt"
	}

	local calcFunc, calcBase = b.calcsTab:GetMiscCalculator(b)
	local baseMetrics = extractMetrics(calcBase, b)
	local baseLightDM = baseMetrics.defenseMechanics
	local hasBaseExempt = baseLightDM and type(baseLightDM.exemptResists) == "table" and #baseLightDM.exemptResists > 0
	local useFullDPS = baseMetrics.activeDpsField == "FullDPS"
	local results = {}

	for _, slotName in ipairs(slotsToScan) do
		local slot = b.itemsTab and b.itemsTab.slots and b.itemsTab.slots[slotName]
		local currentItem = slot and slot.selItemId and slot.selItemId > 0 and b.itemsTab.items[slot.selItemId] or nil
		local isUnique = currentItem ~= nil and (currentItem.rarity == "UNIQUE" or currentItem.rarity == "RELIC")
		local baseName = (currentItem and currentItem.baseName) or SLOT_BASE_TEMPLATE[slotName] or "Two-Stone Ring"
		local itemType = (currentItem and currentItem.type) or ""
		local eldritchImplicits = extractEldritchImplicits(currentItem, slotName)

		-- Stage 1: Empty-slot deficit analysis (slotGap)
		local emptyRaw = "Rarity: RARE\nAdvisor Probe\n" .. baseName .. "\nItem Level: 84\nImplicits: 0\n"
		local emptyItem = new("Item"):Item(emptyRaw)
		if itemType == "" and emptyItem and emptyItem.type then
			itemType = emptyItem.type
		end
		local emptyCtx = { defenseMechanics = baseLightDM }
		if hasBaseExempt and itemMayAffectDefenseExemption(currentItem) then
			emptyCtx = { overrideForDefense = { repSlotName = slotName, repItem = emptyItem } }
		end
		local okEmpty, emptyOut = pcall(calcFunc, { repSlotName = slotName, repItem = emptyItem }, useFullDPS)
		local emptyMetrics = (okEmpty and emptyOut) and extractMetrics(emptyOut, b, emptyCtx) or baseMetrics
		local emptyLightDM = emptyMetrics.defenseMechanics or baseLightDM
		local emptyDelta = computeDelta(emptyMetrics, baseMetrics)
		local currentContribScore = scoreMetricsDelta(emptyDelta, objective)
		local slotGap = computeSlotGap(baseMetrics, emptyMetrics, eldritchImplicits)
		local hasUniqueMechanic, uniqueMechanicReason = classifyUniqueSlot(currentItem, baseMetrics, emptyMetrics)

		-- Stage 2: Compensated base item that restores hard deficits before marginal probing
		local compRaw = buildCompensatedBaseRaw(baseName, slotGap)
		local compItem = new("Item"):Item(compRaw)
		local okComp, compOut = pcall(calcFunc, { repSlotName = slotName, repItem = compItem }, useFullDPS)
		local compMetrics = (okComp and compOut) and extractMetrics(compOut, b, { defenseMechanics = emptyLightDM }) or emptyMetrics
		local compDelta = computeDelta(compMetrics, baseMetrics)
		local marginalCurrentContrib = scoreMetricsDelta(compDelta, objective)

		-- Stage 3: Expanded PROBE_MODS marginal evaluation filtered by slotName & itemType
		local weights = {}
		local bestById = {}
		for _, probe in ipairs(PROBE_MODS) do
			if isProbeAllowedForSlot(probe, slotName, itemType) then
				local testRaw = compRaw .. probe.line .. "\n"
				local testItem = new("Item"):Item(testRaw)
				local okTest, testOut = pcall(calcFunc, { repSlotName = slotName, repItem = testItem }, useFullDPS)
				if okTest and testOut then
					local testMetrics = extractMetrics(testOut, b, { defenseMechanics = emptyLightDM })
					local gainOverComp = computeDelta(compMetrics, testMetrics)
					local gainScore = scoreMetricsDelta(gainOverComp, objective)
					if gainScore > 0.15 then
						local entry = {
							id = probe.id,
							label = probe.label,
							weight = tonumber(string.format("%.4f", gainScore / probe.value)),
							gainScore = tonumber(string.format("%.2f", gainScore)),
							dpsPct = tonumber(string.format("%.2f", gainOverComp.dpsPct)),
							ehpPct = tonumber(string.format("%.2f", gainOverComp.ehpPct)),
						}
						local prev = bestById[probe.id]
						if not prev or entry.gainScore > prev.gainScore then
							bestById[probe.id] = entry
						end
					end
				end
			end
		end

		for _, entry in pairs(bestById) do
			weights[#weights + 1] = entry
		end
		table.sort(weights, function(a, b2) return a.gainScore > b2.gainScore end)

		local top4Potential = 0
		for i = 1, math.min(#weights, 4) do
			top4Potential = top4Potential + weights[i].gainScore
		end
		-- Compare achievable marginal mods against current item's marginal value above compensated baseline
		local effectiveContrib = math.max(0, marginalCurrentContrib)
		local potentialScore = math.max(0, top4Potential - effectiveContrib * 0.5)
		if not currentItem then potentialScore = potentialScore + 50 end

		results[#results + 1] = {
			slotName = slotName,
			equipped = currentItem ~= nil,
			isUnique = isUnique,
			hasUniqueMechanic = hasUniqueMechanic,
			uniqueMechanicReason = uniqueMechanicReason,
			itemName = currentItem and StripEscapes(currentItem.title or currentItem.name or "") or "",
			baseName = baseName,
			itemType = itemType,
			searing = itemHasSearing(currentItem),
			tangled = itemHasTangled(currentItem),
			hasSpecialInfluence = itemHasSpecialInfluence(currentItem),
			eldritchImplicits = eldritchImplicits,
			slotGap = slotGap,
			currentContribScore = tonumber(string.format("%.2f", currentContribScore)),
			potentialScore = tonumber(string.format("%.2f", potentialScore)),
			statWeights = weights,
		}
	end

	-- Rank by real potentialScore (non-mechanic transitional uniques compete fairly; mechanic uniques get only a slight tie penalty)
	table.sort(results, function(a, b2)
		local pa = a.potentialScore - (a.hasUniqueMechanic and 2.0 or 0)
		local pb = b2.potentialScore - (b2.hasUniqueMechanic and 2.0 or 0)
		if math.abs(pa - pb) > 0.05 then return pa > pb end
		if a.hasUniqueMechanic ~= b2.hasUniqueMechanic then return not a.hasUniqueMechanic end
		return a.potentialScore > b2.potentialScore
	end)
	return { slots = results }
end

-- ---------------------------------------------------------------------------
-- Local Unique Screening (b.data.uniques)
-- ---------------------------------------------------------------------------
local TWO_HANDED_TYPES = {
	["Bow"] = true,
	["Staff"] = true,
	["Warstaff"] = true,
	["Two Handed Sword"] = true,
	["Two Handed Axe"] = true,
	["Two Handed Mace"] = true,
}

local function resolveUniqueCategoriesForSlot(b, slotName, currentItem)
	if slotName == "Helmet" then return { "helmet" }, nil end
	if slotName == "Body Armour" then return { "body" }, nil end
	if slotName == "Gloves" then return { "gloves" }, nil end
	if slotName == "Boots" then return { "boots" }, nil end
	if slotName == "Amulet" then return { "amulet" }, nil end
	if slotName == "Ring 1" or slotName == "Ring 2" then return { "ring" }, nil end
	if slotName == "Belt" then return { "belt" }, nil end

	local curType = currentItem and currentItem.type or ""
	if slotName == "Weapon 2" then
		local w1Slot = b.itemsTab and b.itemsTab.slots and b.itemsTab.slots["Weapon 1"]
		local w1Item = w1Slot and w1Slot.selItemId and w1Slot.selItemId > 0 and b.itemsTab.items[w1Slot.selItemId] or nil
		local w1Type = w1Item and w1Item.type or ""
		if curType == "Quiver" or w1Type == "Bow" then
			return { "quiver" }, { ["Quiver"] = true }
		end
		if TWO_HANDED_TYPES[w1Type] then
			return {}, nil
		end
		if curType == "" or curType == "Shield" then
			return { "shield" }, { ["Shield"] = true }
		end
		-- Dual wielding 1H weapon in Weapon 2
		local map = {
			["Wand"] = "wand",
			["Claw"] = "claw",
			["Dagger"] = "dagger",
			["Rune Dagger"] = "dagger",
			["Sceptre"] = "mace",
			["One Handed Mace"] = "mace",
			["One Handed Sword"] = "sword",
			["Thrusting One Handed Sword"] = "sword",
			["One Handed Axe"] = "axe",
		}
		local key = map[curType]
		if key then return { key }, { [curType] = true } end
		return { "shield" }, { ["Shield"] = true }
	end

	if slotName == "Weapon 1" then
		if curType == "Bow" then return { "bow" }, { ["Bow"] = true } end
		if curType == "Staff" or curType == "Warstaff" then return { "staff" }, { ["Staff"] = true, ["Warstaff"] = true } end
		if curType == "Two Handed Sword" then return { "sword" }, { ["Two Handed Sword"] = true } end
		if curType == "Two Handed Axe" then return { "axe" }, { ["Two Handed Axe"] = true } end
		if curType == "Two Handed Mace" then return { "mace" }, { ["Two Handed Mace"] = true } end
		if curType == "Claw" then return { "claw" }, { ["Claw"] = true } end
		if curType == "One Handed Sword" or curType == "Thrusting One Handed Sword" then
			return { "sword" }, { ["One Handed Sword"] = true, ["Thrusting One Handed Sword"] = true }
		end
		if curType == "One Handed Axe" then return { "axe" }, { ["One Handed Axe"] = true } end
		if curType == "One Handed Mace" then return { "mace" }, { ["One Handed Mace"] = true } end

		-- Check if main skill is spell/minion (can freely swap between Wand / Sceptre / Rune Dagger)
		local mainSkill = b.calcsTab and b.calcsTab.mainEnv and b.calcsTab.mainEnv.player and b.calcsTab.mainEnv.player.mainSkill
		local isAttackMain = mainSkill and mainSkill.skillFlags and mainSkill.skillFlags.attack == true
		if curType == "Wand" then
			if isAttackMain then
				return { "wand" }, { ["Wand"] = true }
			end
			return { "wand", "mace", "dagger" }, { ["Wand"] = true, ["Sceptre"] = true, ["Rune Dagger"] = true }
		end
		if curType == "Sceptre" or curType == "Rune Dagger" or curType == "Dagger" then
			if not isAttackMain then
				return { "wand", "mace", "dagger" }, { ["Wand"] = true, ["Sceptre"] = true, ["Rune Dagger"] = true }
			end
			local key = curType == "Sceptre" and "mace" or "dagger"
			return { key }, { [curType] = true }
		end
		return { "wand", "mace", "dagger" }, { ["Wand"] = true, ["Sceptre"] = true, ["Rune Dagger"] = true }
	end
	return {}, nil
end

local function runScreenSlotUniques(b, params)
	local slotName = params.slotName
	if type(slotName) ~= "string" or slotName == "" then
		error("slotName is required for screenSlotUniques")
	end
	local objective = params.objective or "balanced"
	local limit = tonumber(params.limit) or 5
	if not b.data or not b.data.uniques then
		return { slotName = slotName, candidates = {} }
	end

	local slot = b.itemsTab and b.itemsTab.slots and b.itemsTab.slots[slotName]
	local currentItem = slot and slot.selItemId and slot.selItemId > 0 and b.itemsTab.items[slot.selItemId] or nil
	local currentNameLower = currentItem and StripEscapes(currentItem.title or currentItem.name or ""):lower() or ""
	local categories, allowedTypes = resolveUniqueCategoriesForSlot(b, slotName, currentItem)
	if #categories == 0 then
		return { slotName = slotName, candidates = {} }
	end

	local calcFunc, calcBase = b.calcsTab:GetMiscCalculator(b)
	local baseMetrics = extractMetrics(calcBase, b)
	local baseLightDM = baseMetrics.defenseMechanics
	local currentSlotMayAffectDM = baseLightDM and type(baseLightDM.exemptResists) == "table" and #baseLightDM.exemptResists > 0 and itemMayAffectDefenseExemption(currentItem)
	local useFullDPS = baseMetrics.activeDpsField == "FullDPS"
	local _, configuredSpectres = isSpectreLimitProtected(b, baseMetrics)

	local candidates = {}
	local seenNames = {}
	local evalCount = 0
	local MAX_EVALS = 260

	for _, cat in ipairs(categories) do
		local rawList = b.data.uniques[cat]
		if type(rawList) == "table" then
			for _, raw in ipairs(rawList) do
				if evalCount >= MAX_EVALS then break end
				if type(raw) == "string" and not raw:find("No longer obtainable", 1, true) and not raw:find("League: Legacy", 1, true) then
					local okItem, newItem = pcall(function()
						local it = new("Item"):Item(raw, "UNIQUE", true)
						if not it or not it.base then return nil end
						it:NormaliseQuality()
						return it
					end)
					if okItem and newItem and newItem.base then
						local uName = StripEscapes(newItem.title or newItem.name or "")
						local uNameLower = uName:lower()
						local typeOk = (not allowedTypes) or (allowedTypes[newItem.type] == true)
						if typeOk and uName ~= "" and uNameLower ~= currentNameLower and not seenNames[uNameLower] then
							seenNames[uNameLower] = true
							evalCount = evalCount + 1
							local okCalc, out = pcall(calcFunc, { repSlotName = slotName, repItem = newItem }, useFullDPS)
							if okCalc and out then
								local candCtx = (currentSlotMayAffectDM or itemMayAffectDefenseExemption(newItem))
									and { overrideForDefense = { repSlotName = slotName, repItem = newItem } }
									or { defenseMechanics = baseLightDM }
								local after = extractMetrics(out, b, candCtx)
								-- Allow res/attr differences (player can adjust via craft/other gear),
								-- but block CI/BM/EB-mana/limit breaks
								local coreBroken = isHardConstraintBroken(baseMetrics, after, configuredSpectres, { ignoreAttributes = true, ignoreResists = true })
								if not coreBroken then
									local delta = computeDelta(baseMetrics, after)
									local sc = scoreMetricsDelta(delta, objective)
									if sc > 0.5 then
										local rawText = newItem.raw or ""
										if not rawText:match("^Rarity:") then
											rawText = "Rarity: UNIQUE\n" .. rawText
										end
										candidates[#candidates + 1] = {
											uniqueName = uName,
											baseName = StripEscapes(newItem.baseName or ""),
											itemType = newItem.type or "",
											rawText = rawText,
											before = baseMetrics,
											after = after,
											delta = delta,
											score = tonumber(string.format("%.2f", sc)),
										}
									end
								end
							end
						end
					end
				end
			end
		end
	end

	table.sort(candidates, function(a, b2) return a.score > b2.score end)
	local trimmed = {}
	for i = 1, math.min(#candidates, limit) do
		trimmed[#trimmed + 1] = candidates[i]
	end
	return { slotName = slotName, candidates = trimmed }
end

-- ---------------------------------------------------------------------------
-- Reference PoB Batch Evaluation (Single Load, Shared calcFunc)
-- ---------------------------------------------------------------------------
local function findDefaultJewelSlotName(b)
	if not b.spec or not b.spec.allocNodes or not b.itemsTab or not b.itemsTab.slots then
		return nil
	end
	local fallbackOccupied = nil
	for nodeId, node in pairs(b.spec.allocNodes) do
		if node and node.type == "Socket" then
			local sName = "Jewel " .. tostring(nodeId)
			local slot = b.itemsTab.slots[sName]
			if slot then
				local item = slot.selItemId and slot.selItemId > 0 and b.itemsTab.items[slot.selItemId] or nil
				if not item then
					return sName
				elseif not item.clusterJewel and not (item.baseName or ""):match("Cluster Jewel") and not fallbackOccupied then
					fallbackOccupied = sName
				end
			end
		end
	end
	return fallbackOccupied
end

local function runEvaluateReferenceDiffBatch(b, params)
	local objective = params.objective or "balanced"
	local calcFunc, calcBase = b.calcsTab:GetMiscCalculator(b)
	local baseMetrics = extractMetrics(calcBase, b)
	local baseLightDM = baseMetrics.defenseMechanics
	local hasBaseExempt = baseLightDM and type(baseLightDM.exemptResists) == "table" and #baseLightDM.exemptResists > 0
	local useFullDPS = baseMetrics.activeDpsField == "FullDPS"

	-- 1. Equipment & Flask slot candidates
	local slotResults = {}
	for idx, cand in ipairs(params.slotCandidates or {}) do
		local slotName = cand.slotName
		local slot = slotName and b.itemsTab and b.itemsTab.slots and b.itemsTab.slots[slotName]
		if not slot then
			slotResults[#slotResults + 1] = { id = cand.id or idx, slotName = slotName, ok = false, error = "Unknown slot" }
		else
			local curItem = slot.selItemId and slot.selItemId > 0 and b.itemsTab.items[slot.selItemId] or nil
			local okItem, newItem = pcall(function()
				local it = new("Item"):Item(cand.rawText)
				if not it or not it.base then error("Unrecognized item base") end
				it:NormaliseQuality()
				return it
			end)
			if okItem and newItem then
				local origActive = slot.active
				local toggledFlask = false
				if type(slotName) == "string" and slotName:match("^Flask ") and cand.activate ~= false then
					local isUtility = newItem.type == "Flask" and not (newItem.baseName or ""):match("Life Flask") and not (newItem.baseName or ""):match("Mana Flask")
					if isUtility or cand.activate == true then
						slot.active = true
						toggledFlask = true
					end
				end
				local override = { repSlotName = slotName, repItem = newItem }
				local okCalc, out = pcall(calcFunc, override, useFullDPS)
				local afterDM = baseLightDM
				if okCalc and out and ((hasBaseExempt and itemMayAffectDefenseExemption(curItem)) or itemMayAffectDefenseExemption(newItem)) then
					afterDM = evalDefenseMechanicsForOverride(b, override) or baseLightDM
				end
				if toggledFlask then
					slot.active = origActive
				end
				if okCalc and out then
					local after = extractMetrics(out, b, { defenseMechanics = afterDM })
					local delta = computeDelta(baseMetrics, after)
					slotResults[#slotResults + 1] = {
						id = cand.id or idx,
						slotName = slotName,
						ok = true,
						before = baseMetrics,
						after = after,
						delta = delta,
						score = tonumber(string.format("%.2f", scoreMetricsDelta(delta, objective))),
					}
				else
					slotResults[#slotResults + 1] = { id = cand.id or idx, slotName = slotName, ok = false, error = tostring(out) }
				end
			else
				slotResults[#slotResults + 1] = { id = cand.id or idx, slotName = slotName, ok = false, error = tostring(newItem) }
			end
		end
	end

	-- 2. Jewel / Cluster diffs
	local jewelResults = {}
	local defaultJewelSlot = nil
	for idx, jCand in ipairs(params.jewelDiffs or {}) do
		local targetSlotName = jCand.slotName
		if (not targetSlotName or targetSlotName == "") and jCand.socketNodeId then
			targetSlotName = "Jewel " .. tostring(jCand.socketNodeId)
		end
		if not targetSlotName or targetSlotName == "" then
			if defaultJewelSlot == nil then
				defaultJewelSlot = findDefaultJewelSlotName(b) or false
			end
			targetSlotName = defaultJewelSlot or nil
		end
		local slot = targetSlotName and b.itemsTab and b.itemsTab.slots and b.itemsTab.slots[targetSlotName]
		if not slot then
			jewelResults[#jewelResults + 1] = { id = jCand.id or idx, slotName = targetSlotName or "", ok = false, error = "No available jewel socket" }
		else
			local curJewel = slot.selItemId and slot.selItemId > 0 and b.itemsTab.items[slot.selItemId] or nil
			local okItem, newItem = pcall(function()
				local it = new("Item"):Item(jCand.rawText)
				if not it or not it.base then error("Unrecognized jewel base") end
				it:NormaliseQuality()
				return it
			end)
			if okItem and newItem then
				local override = { repSlotName = targetSlotName, repItem = newItem }
				local okCalc, out = pcall(calcFunc, override, useFullDPS)
				if okCalc and out then
					local jCtx = ((hasBaseExempt and itemMayAffectDefenseExemption(curJewel)) or itemMayAffectDefenseExemption(newItem))
						and { overrideForDefense = override }
						or { defenseMechanics = baseLightDM }
					local after = extractMetrics(out, b, jCtx)
					local delta = computeDelta(baseMetrics, after)
					jewelResults[#jewelResults + 1] = {
						id = jCand.id or idx,
						slotName = targetSlotName,
						ok = true,
						before = baseMetrics,
						after = after,
						delta = delta,
						score = tonumber(string.format("%.2f", scoreMetricsDelta(delta, objective))),
					}
				else
					jewelResults[#jewelResults + 1] = { id = jCand.id or idx, slotName = targetSlotName, ok = false, error = tostring(out) }
				end
			else
				jewelResults[#jewelResults + 1] = { id = jCand.id or idx, slotName = targetSlotName, ok = false, error = tostring(newItem) }
			end
		end
	end

	-- 3. Main skill full support setup swap
	local mainSupportSwapResult = nil
	if type(params.mainSupportSwap) == "table" and type(params.mainSupportSwap.supports) == "table" and #params.mainSupportSwap.supports > 0 then
		local gIdx = tonumber(params.mainSupportSwap.groupIndex) or b.mainSocketGroup or 1
		local group = b.skillsTab and b.skillsTab.socketGroupList and b.skillsTab.socketGroupList[gIdx]
		if group and group.gemList then
			local origList = group.gemList
			local swappedList = {}
			for _, g in ipairs(origList) do
				local isSup = g.gemData and g.gemData.grantedEffect and g.gemData.grantedEffect.support == true
				if not isSup or g.enabled == false then
					swappedList[#swappedList + 1] = g
				end
			end
			local resolvedSupports = {}
			for _, sup in ipairs(params.mainSupportSwap.supports) do
				local sName = sup.name or sup.gemName
				local gd = findGemDataByName(b, sName)
				if gd and isAwakenedGem(gd, sName) then
					local fallbackName = tostring(sName or gd.name or ""):gsub("^Awakened%s+", "")
					gd = findGemDataByName(b, fallbackName)
				end
				if gd and not isAwakenedGem(gd, gd.name) then
					local maxNat = gd.naturalMaxLevel or 20
					local lvl = math.min(tonumber(sup.level) or maxNat, maxNat)
					local qual = math.min(tonumber(sup.quality) or 20, 20)
					swappedList[#swappedList + 1] = {
						nameSpec = gd.name,
						gemData = gd,
						gemId = gd.id,
						level = lvl,
						quality = qual,
						enabled = true,
						enableGlobal1 = true,
						enableGlobal2 = false,
						count = 1,
					}
					resolvedSupports[#resolvedSupports + 1] = { name = gd.name, level = lvl, quality = qual }
				end
			end
			group.gemList = swappedList
			if b.skillsTab and b.skillsTab.ProcessSocketGroup then
				pcall(b.skillsTab.ProcessSocketGroup, b.skillsTab, group)
			end
			local okCalc, out = pcall(calcFunc, {}, useFullDPS)
			group.gemList = origList
			if b.skillsTab and b.skillsTab.ProcessSocketGroup then
				pcall(b.skillsTab.ProcessSocketGroup, b.skillsTab, group)
			end
			if okCalc and out then
				local after = extractMetrics(out, b, { defenseMechanics = baseLightDM })
				local delta = computeDelta(baseMetrics, after)
				mainSupportSwapResult = {
					ok = true,
					groupIndex = gIdx,
					supports = resolvedSupports,
					before = baseMetrics,
					after = after,
					delta = delta,
					score = tonumber(string.format("%.2f", scoreMetricsDelta(delta, objective))),
					patch = {
						type = "replaceSupports",
						groupIndex = gIdx,
						supports = resolvedSupports,
					},
				}
			else
				mainSupportSwapResult = { ok = false, groupIndex = gIdx, error = tostring(out) }
			end
		else
			mainSupportSwapResult = { ok = false, groupIndex = gIdx, error = "Main skill group not found" }
		end
	end

	-- 4. Reference Amulet Anoint evaluation
	local anointResult = nil
	if type(params.anointNodeName) == "string" and params.anointNodeName ~= "" and b.spec and b.spec.tree then
		local targetNode = nil
		for _, n in pairs(b.spec.tree.nodes or {}) do
			if n.dn == params.anointNodeName then
				targetNode = n
				break
			end
		end
		local amuletSlot = b.itemsTab and b.itemsTab.slots and b.itemsTab.slots["Amulet"]
		local amulet = amuletSlot and amuletSlot.selItemId and amuletSlot.selItemId > 0 and b.itemsTab.items[amuletSlot.selItemId] or nil
		if targetNode and amulet then
			local amuletWithoutAnoint = new("Item"):Item(amulet.raw)
			local filtered = {}
			for _, line in ipairs(amuletWithoutAnoint.enchantModLines or {}) do
				if not StripEscapes(line.line or ""):match("^Allocates ") then
					filtered[#filtered + 1] = line
				end
			end
			amuletWithoutAnoint.enchantModLines = filtered
			amuletWithoutAnoint:BuildAndParseRaw()
			local override = {
				addNodes = { [targetNode] = true },
				repSlotName = "Amulet",
				repItem = amuletWithoutAnoint,
			}
			local okCalc, out = pcall(calcFunc, override, useFullDPS)
			if okCalc and out then
				local after = extractMetrics(out, b, { defenseMechanics = baseLightDM })
				local delta = computeDelta(baseMetrics, after)
				anointResult = {
					ok = true,
					nodeName = params.anointNodeName,
					before = baseMetrics,
					after = after,
					delta = delta,
					score = tonumber(string.format("%.2f", scoreMetricsDelta(delta, objective))),
					patch = { type = "setAnoint", nodeName = params.anointNodeName },
				}
			else
				anointResult = { ok = false, nodeName = params.anointNodeName, error = tostring(out) }
			end
		else
			anointResult = { ok = false, nodeName = params.anointNodeName, error = "Target anoint node or amulet not found" }
		end
	end

	-- 5. Reference Gem Upgrades
	local gemUpgradeResults = {}
	for idx, gCand in ipairs(params.gemUpgrades or {}) do
		local gIdx = tonumber(gCand.groupIndex) or b.mainSocketGroup or 1
		local group = b.skillsTab and b.skillsTab.socketGroupList and b.skillsTab.socketGroupList[gIdx]
		local gem = group and group.gemList and group.gemList[tonumber(gCand.gemIndex)]
		if not gem then
			gemUpgradeResults[#gemUpgradeResults + 1] = { id = gCand.id or idx, ok = false, error = "Gem not found" }
		else
			local origLevel, origQuality, origGemData, origGemId, origNameSpec = gem.level, gem.quality, gem.gemData, gem.gemId, gem.nameSpec
			local targetGd = origGemData
			if gCand.gemName and gCand.gemName ~= "" and gCand.gemName ~= origNameSpec then
				targetGd = findGemDataByName(b, gCand.gemName)
			end
			if not targetGd then
				gemUpgradeResults[#gemUpgradeResults + 1] = { id = gCand.id or idx, ok = false, error = "Unknown gem: " .. tostring(gCand.gemName) }
			elseif isAwakenedGem(targetGd, gCand.gemName) or isAwakenedGem(origGemData, origNameSpec) then
				gemUpgradeResults[#gemUpgradeResults + 1] = { id = gCand.id or idx, ok = false, error = "Awakened support gem recommendations are disabled" }
			else
				gem.gemData = targetGd
				gem.gemId = targetGd.id
				gem.nameSpec = targetGd.name
				if gCand.level ~= nil then gem.level = tonumber(gCand.level) end
				if gCand.quality ~= nil then gem.quality = tonumber(gCand.quality) end
				local okCalc, out = pcall(calcFunc, {}, useFullDPS)
				gem.level, gem.quality, gem.gemData, gem.gemId, gem.nameSpec = origLevel, origQuality, origGemData, origGemId, origNameSpec
				if okCalc and out then
					local after = extractMetrics(out, b, { defenseMechanics = baseLightDM })
					local delta = computeDelta(baseMetrics, after)
					gemUpgradeResults[#gemUpgradeResults + 1] = {
						id = gCand.id or idx,
						groupIndex = gIdx,
						gemIndex = tonumber(gCand.gemIndex),
						gemName = targetGd.name,
						level = tonumber(gCand.level) or origLevel,
						quality = tonumber(gCand.quality) or origQuality,
						ok = true,
						before = baseMetrics,
						after = after,
						delta = delta,
						score = tonumber(string.format("%.2f", scoreMetricsDelta(delta, objective))),
						patch = {
							type = "upgradeGem",
							groupIndex = gIdx,
							gemIndex = tonumber(gCand.gemIndex),
							gemName = targetGd.name,
							level = tonumber(gCand.level) or origLevel,
							quality = tonumber(gCand.quality) or origQuality,
						},
					}
				else
					gemUpgradeResults[#gemUpgradeResults + 1] = { id = gCand.id or idx, ok = false, error = tostring(out) }
				end
			end
		end
	end

	return {
		before = baseMetrics,
		slotResults = slotResults,
		jewelResults = jewelResults,
		mainSupportSwapResult = mainSupportSwapResult,
		anointResult = anointResult,
		gemUpgradeResults = gemUpgradeResults,
	}
end

-- ---------------------------------------------------------------------------
-- RPC Dispatch Loop (NDJSON over stdin/stdout)
-- ---------------------------------------------------------------------------
local handlers = {}

function handlers.ping()
	return {
		ok = true,
		jit = jit and jit.version or _VERSION,
		pobVersion = launch and launch.versionNumber or "unknown",
	}
end

function handlers.loadBuildXml(params)
	if not params or type(params.xml) ~= "string" or #params.xml < 20 then
		error("Invalid XML payload")
	end
	local b = loadXmlIntoPoB(params.xml, params.configOverrides, params.mainSocketGroup, params.skillOverrides, params.minionConfig)
	if params.autoSelectMainSkill and not params.mainSocketGroup then
		local bestIdx = findBestMainSocketGroup(b)
		if bestIdx ~= b.mainSocketGroup then
			b.mainSocketGroup = bestIdx
			flushBuild()
		end
	end
	if params.activateUtilityFlasks == true or params.activateUtilityFlasks == false then
		applyPatchToLoadedBuild(b, { type = "toggleFlasks", utilityOnly = true, active = params.activateUtilityFlasks == true })
		flushBuild()
	end
	return buildSnapshot(b)
end

function handlers.evaluatePatches(params)
	local xml = params.xml or currentBuildXml
	if not xml then error("No build loaded") end
	local b = loadXmlIntoPoB(xml, params.configOverrides, params.mainSocketGroup, params.skillOverrides, params.minionConfig)
	if params.activateUtilityFlasks == true or params.activateUtilityFlasks == false then
		applyPatchToLoadedBuild(b, { type = "toggleFlasks", utilityOnly = true, active = params.activateUtilityFlasks == true })
		flushBuild()
	end
	local before = extractMetrics(b.calcsTab.mainOutput, b)

	local patches = params.patches or {}
	for _, patch in ipairs(patches) do
		applyPatchToLoadedBuild(b, patch)
	end
	flushBuild()
	local after = extractMetrics(b.calcsTab.mainOutput, b)
	local result = {
		before = before,
		after = after,
		delta = computeDelta(before, after),
	}
	if params.includeXml then
		result.patchedXml = b:SaveDB("advisor")
	end
	return result
end

function handlers.evaluateCandidateItems(params)
	local xml = params.xml or currentBuildXml
	if not xml then error("No build loaded") end
	local b = loadXmlIntoPoB(xml, params.configOverrides, params.mainSocketGroup, params.skillOverrides, params.minionConfig)
	if params.activateUtilityFlasks == true or params.activateUtilityFlasks == false then
		applyPatchToLoadedBuild(b, { type = "toggleFlasks", utilityOnly = true, active = params.activateUtilityFlasks == true })
		flushBuild()
	end
	local calcFunc, calcBase = b.calcsTab:GetMiscCalculator(b)
	local baseMetrics = extractMetrics(calcBase, b)
	local baseLightDM = baseMetrics.defenseMechanics
	local useFullDPS = baseMetrics.activeDpsField == "FullDPS"
	local slotName = params.slotName
	local slotObj = slotName and b.itemsTab and b.itemsTab.slots and b.itemsTab.slots[slotName]
	local currentItem = slotObj and slotObj.selItemId and slotObj.selItemId > 0 and b.itemsTab.items[slotObj.selItemId] or nil
	local slotChangesExemption = false
	if baseLightDM and type(baseLightDM.exemptResists) == "table" and #baseLightDM.exemptResists > 0 then
		if itemMayAffectDefenseExemption(currentItem) then
			slotChangesExemption = true
		elseif currentItem and currentItem.baseName then
			local probeEmpty = new("Item"):Item("Rarity: RARE\nAdvisor Probe\n" .. currentItem.baseName .. "\nItem Level: 84\nImplicits: 0\n")
			if probeEmpty and probeEmpty.base then
				local emptyDM = evalDefenseMechanicsForOverride(b, { repSlotName = slotName, repItem = probeEmpty })
				if emptyDM and not exemptListEqual(baseLightDM.exemptResists, emptyDM.exemptResists) then
					slotChangesExemption = true
				end
			end
		end
	end
	local results = {}

	for _, cand in ipairs(params.candidates or {}) do
		local okItem, newItem = pcall(function()
			local it = new("Item"):Item(cand.rawText)
			if not it or not it.base then error("Unrecognized item base") end
			it:NormaliseQuality()
			return it
		end)
		if okItem and newItem then
			local override = { repSlotName = slotName, repItem = newItem }
			local okCalc, out = pcall(calcFunc, override, useFullDPS)
			if okCalc and out then
				local candCtx = (slotChangesExemption or itemMayAffectDefenseExemption(newItem))
					and { overrideForDefense = override }
					or { defenseMechanics = baseLightDM }
				local after = extractMetrics(out, b, candCtx)
				results[#results + 1] = {
					id = cand.id,
					ok = true,
					before = baseMetrics,
					after = after,
					delta = computeDelta(baseMetrics, after),
				}
			else
				results[#results + 1] = { id = cand.id, ok = false, error = tostring(out) }
			end
		else
			results[#results + 1] = { id = cand.id, ok = false, error = tostring(newItem) }
		end
	end
	return { before = baseMetrics, results = results }
end

function handlers.optimizeGems(params)
	local b = getBuild()
	if not b or not currentBuildXml then error("No build loaded") end
	return runOptimizeGems(b, params or {})
end

function handlers.optimizeAnoints(params)
	local b = getBuild()
	if not b or not currentBuildXml then error("No build loaded") end
	return runOptimizeAnoints(b, params or {})
end

function handlers.analyzePassiveNodes(params)
	local b = getBuild()
	if not b or not currentBuildXml then error("No build loaded") end
	return runAnalyzePassives(b, params or {})
end

function handlers.computeSlotStatWeights(params)
	local b = getBuild()
	if not b or not currentBuildXml then error("No build loaded") end
	return runComputeSlotWeights(b, params or {})
end

function handlers.screenSlotUniques(params)
	params = params or {}
	local b = getBuild()
	if type(params.xml) == "string" and #params.xml >= 20 then
		b = loadXmlIntoPoB(params.xml, params.configOverrides, params.mainSocketGroup, params.skillOverrides, params.minionConfig)
		if params.activateUtilityFlasks == true or params.activateUtilityFlasks == false then
			applyPatchToLoadedBuild(b, { type = "toggleFlasks", utilityOnly = true, active = params.activateUtilityFlasks == true })
			flushBuild()
		end
	elseif not b or not currentBuildXml then
		error("No build loaded")
	end
	return runScreenSlotUniques(b, params)
end

function handlers.evaluateReferenceDiffBatch(params)
	params = params or {}
	local b = getBuild()
	if type(params.xml) == "string" and #params.xml >= 20 then
		b = loadXmlIntoPoB(params.xml, params.configOverrides, params.mainSocketGroup, params.skillOverrides, params.minionConfig)
		if params.activateUtilityFlasks == true or params.activateUtilityFlasks == false then
			applyPatchToLoadedBuild(b, { type = "toggleFlasks", utilityOnly = true, active = params.activateUtilityFlasks == true })
			flushBuild()
		end
	elseif not b or not currentBuildXml then
		error("No build loaded")
	end
	return runEvaluateReferenceDiffBatch(b, params)
end

-- Ready handshake
io.stdout:write(dkjson.encode({ event = "ready", pobVersion = launch and launch.versionNumber or "unknown" }) .. "\n")
io.stdout:flush()

while true do
	local line = io.stdin:read("*l")
	if not line then
		break
	end
	if line ~= "" then
		local req, _, decodeErr = dkjson.decode(line)
		if not req or type(req) ~= "table" then
			io.stdout:write(dkjson.encode({ id = nil, ok = false, error = "Invalid JSON: " .. tostring(decodeErr) }) .. "\n")
			io.stdout:flush()
		else
			local method = req.method
			local handler = handlers[method]
			if not handler then
				io.stdout:write(dkjson.encode({ id = req.id, ok = false, error = "Unknown method: " .. tostring(method) }) .. "\n")
				io.stdout:flush()
			else
				local ok, data = pcall(handler, req.params or {})
				if ok then
					io.stdout:write(dkjson.encode({ id = req.id, ok = true, result = data }) .. "\n")
				else
					io.stdout:write(dkjson.encode({ id = req.id, ok = false, error = tostring(data) }) .. "\n")
				end
				io.stdout:flush()
			end
		end
	end
end
