"""Read identity data using the installed PoB Lua runtime; never launch or modify PoB.

The resulting small, hashed snapshot is consumed offline by the mapping generator.
"""
import ctypes as C
import hashlib
import json
import os
from pathlib import Path

POB_COMMIT = 'a41fec6c20f822a658ae5df1273e8c69d5969bac'


def snapshot(root, *, tree_version='3_30', commit=POB_COMMIT, version='2.68.1', lua_root=None):
    root = Path(root).resolve()
    files = sorted((root / 'Data/Bases').glob('*.lua')) + sorted((root / 'Data/Uniques').rglob('*.lua'))
    files += [root / 'Data/Gems.lua', root / f'TreeData/{tree_version}/tree.lua']
    sources = [{'path': p.relative_to(root).as_posix(),
                'sha256': hashlib.sha256(p.read_bytes()).hexdigest()} for p in files]
    runtime_root = Path(lua_root or root).resolve()
    dll_dir = os.add_dll_directory(str(runtime_root))
    lua = C.CDLL(str(runtime_root / 'lua51.dll'))
    lua.luaL_newstate.restype = C.c_void_p
    for name, args in {'luaL_openlibs': [C.c_void_p], 'luaL_loadstring': [C.c_void_p, C.c_char_p],
                       'lua_pcall': [C.c_void_p, C.c_int, C.c_int, C.c_int],
                       'lua_tolstring': [C.c_void_p, C.c_int, C.c_void_p], 'lua_close': [C.c_void_p]}.items():
        getattr(lua, name).argtypes = args
    lua.lua_tolstring.restype = C.c_char_p
    state = lua.luaL_newstate()
    lua.luaL_openlibs(state)
    # All Lua files come from the explicitly selected local PoB data installation.
    source = 'local root = ' + json.dumps(root.as_posix(), ensure_ascii=False) + '\n'
    source += '''local function read(p, ...) return assert(loadfile(root .. '/' .. p))(...) end
local bases, uniques = {}, {}
data = {
 uniques = { generated = {}, new = {} },
 clusterJewels = { notableSortOrder = {} },
 gems = {},
 uniqueMods = { ["Watcher's Eye"] = {} },
 itemMods = { ItemExclusive = setmetatable({}, { __index = function() return {} end }) },
 describeStats = function() return {} end,
}
calcLib = { gemIsType = function() return false end }
function isValueInArray() return false end
function pairsSortByKey(t)
 local keys = {}
 for k in pairs(t) do keys[#keys+1] = k end
 table.sort(keys)
 local i = 0
 return function()
  i = i + 1
  if keys[i] ~= nil then return keys[i], t[keys[i]] end
 end
end
local origRequire = require
function LoadModule(mod)
 local ok, res = pcall(read, mod .. '.lua')
 return ok and res or {}
end
function require(mod)
 if mod == 'Modules.CalcTools' then return end
 if mod == 'Data.PearlSupports' then return {} end
 if mod == 'Data.Uniques.Special.BoundByDestiny' then return {} end
 return origRequire(mod)
end
'''
    for p in files:
        relative = p.relative_to(root).as_posix()
        if '/Bases/' in '/' + relative:
            source += f'local loader = read({json.dumps(relative)}, bases); if type(loader) == "function" then loader(bases) end\n'
        elif relative.endswith('/Special/Generated.lua'):
            source += f'read({json.dumps(relative)})\nif type(buildTreeDependentUniques) == "function" then buildTreeDependentUniques({{ classNotables = {{}}, keystoneMap = {{}} }}) end\n'
        elif relative.endswith('/Special/New.lua'):
            source += f'read({json.dumps(relative)})\n'
        elif '/Uniques/Special/' in '/' + relative and not relative.endswith('/Special/race.lua'):
            continue
        elif '/Uniques/' in '/' + relative:
            source += f'local loaded = read({json.dumps(relative)}); if type(loaded) == "table" then for _, v in ipairs(loaded) do if type(v) == "string" then uniques[#uniques+1] = v end end end\n'
    source += '''
for _, list in ipairs({ data.uniques.generated, data.uniques.new }) do
 for _, v in ipairs(list or {}) do if type(v) == "string" then uniques[#uniques+1] = v end end
end
local function canonicalBase(name)
 return (name:gsub('^%s+', ''):gsub('%s+$', ''):gsub('Maelstr\\195\\182m Staff', 'Maelstrom Staff'))
end
local result = {bases={}, uniques={}, gems={}, nodes={}}
for name, base in pairs(bases) do result.bases[#result.bases+1] = {en=name, type=base.type} end
local seenUnique = {}
for _, text in ipairs(uniques) do
 local name
 for line in text:gmatch('[^\\r\\n]+') do
  local trimmed = line:gsub('^%s+', ''):gsub('%s+$', '')
  if trimmed ~= '' and not trimmed:match('^Item Class:') and not trimmed:match('^Rarity:') then
   name = trimmed
   break
  end
 end
 if name then
  for line in text:gmatch('[^\\r\\n]+') do
   local base = canonicalBase(line:gsub('^%s+', ''):gsub('^%{variant:[^}]+%}', ''))
   if bases[base] then
    local key = name .. '\\0' .. base
    if not seenUnique[key] then
     seenUnique[key] = true
     result.uniques[#result.uniques+1] = {en=name, base=base}
    end
   end
  end
 end
end
for _, gem in pairs(read('Data/Gems.lua')) do
 result.gems[#result.gems+1] = {en=gem.name, base=gem.baseTypeName, id=gem.gameId, variant=gem.variantId, effect=gem.grantedEffectId}
end
local tree = read('TreeData/TREE_VERSION/tree.lua')
result.classes = tree.classes
result.jewelSlots = tree.jewelSlots
for id, node in pairs(tree.nodes) do
 if type(node) == 'table' and node.name and tonumber(id) then
  result.nodes[#result.nodes+1] = {id=tonumber(id), en=node.name, keystone=node.isKeystone, notable=node.isNotable, ascendancy=node.ascendancyName, tattoo=node.isTattoo}
 end
end
local json = read('lua/dkjson.lua')
return json.encode(result)
'''
    source = source.replace('TREE_VERSION', tree_version)
    try:
        status = lua.luaL_loadstring(state, source.encode('utf-8'))
        if not status:
            status = lua.lua_pcall(state, 0, 1, 0)
        text = lua.lua_tolstring(state, -1, None).decode('utf-8')
        if status:
            raise RuntimeError(text)
        result = json.loads(text)
    finally:
        lua.lua_close(state)
        dll_dir.close()
    for key in ['bases', 'uniques', 'gems', 'nodes']:
        result[key].sort(key=lambda x: json.dumps(x, sort_keys=True))
    return {'version': version, 'commit': commit, 'sources': sources, **result}
