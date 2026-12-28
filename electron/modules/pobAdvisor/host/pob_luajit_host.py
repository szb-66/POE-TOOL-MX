"""
Minimal host for PoB's bundled 64-bit lua51.dll (LuaJIT 2.1).
Uses zero Python->Lua C callbacks to avoid GIL/trampoline issues; all host helpers
run natively inside LuaJIT (via standard Lua libs + LuaJIT FFI on PoB's zlib1.dll).
"""

import ctypes
import os
import sys


LUA_GLOBALSINDEX = -10002


def main():
    if len(sys.argv) < 3:
        sys.stderr.write("Usage: pob_luajit_host.py <pob_dir> <bridge_lua_path> [runtime_dir]\n")
        return 2

    pob_dir = os.path.abspath(sys.argv[1])
    bridge_lua = os.path.abspath(sys.argv[2])
    runtime_dir = os.path.abspath(sys.argv[3]) if len(sys.argv) >= 4 and sys.argv[3].strip() else pob_dir
    lua51_path = os.path.join(runtime_dir, "lua51.dll")
    if not os.path.isfile(lua51_path) and runtime_dir != pob_dir:
        fallback_lua51 = os.path.join(pob_dir, "lua51.dll")
        if os.path.isfile(fallback_lua51):
            runtime_dir = pob_dir
            lua51_path = fallback_lua51
    if not os.path.isfile(lua51_path):
        sys.stderr.write(f"Missing lua51.dll in {runtime_dir}\n")
        return 3
    if not os.path.isfile(bridge_lua):
        sys.stderr.write(f"Missing bridge script: {bridge_lua}\n")
        return 4

    os.chdir(pob_dir)
    dll_dirs = [runtime_dir] if runtime_dir == pob_dir else [runtime_dir, pob_dir]
    for dll_dir in dll_dirs:
        if hasattr(os, "add_dll_directory"):
            os.add_dll_directory(dll_dir)
    os.environ["PATH"] = os.pathsep.join(dll_dirs) + os.pathsep + os.environ.get("PATH", "")

    dll = ctypes.CDLL(lua51_path)
    c_void_p = ctypes.c_void_p
    c_char_p = ctypes.c_char_p
    c_int = ctypes.c_int
    c_size_t = ctypes.c_size_t

    dll.luaL_newstate.restype = c_void_p
    dll.luaL_openlibs.argtypes = [c_void_p]
    dll.lua_close.argtypes = [c_void_p]
    dll.luaL_loadbuffer.argtypes = [c_void_p, c_char_p, c_size_t, c_char_p]
    dll.luaL_loadbuffer.restype = c_int
    dll.lua_pcall.argtypes = [c_void_p, c_int, c_int, c_int]
    dll.lua_pcall.restype = c_int
    dll.lua_tolstring.argtypes = [c_void_p, c_int, ctypes.POINTER(c_size_t)]
    dll.lua_tolstring.restype = c_void_p
    dll.lua_pushlstring.argtypes = [c_void_p, c_char_p, c_size_t]
    dll.lua_setfield.argtypes = [c_void_p, c_int, c_char_p]

    L = dll.luaL_newstate()
    if not L:
        sys.stderr.write("Failed to create LuaJIT state\n")
        return 5

    dll.luaL_openlibs(L)
    pob_dir_bytes = pob_dir.encode("utf-8")
    dll.lua_pushlstring(L, pob_dir_bytes, len(pob_dir_bytes))
    dll.lua_setfield(L, LUA_GLOBALSINDEX, b"__HOST_POB_DIR")

    runtime_dir_bytes = runtime_dir.encode("utf-8")
    dll.lua_pushlstring(L, runtime_dir_bytes, len(runtime_dir_bytes))
    dll.lua_setfield(L, LUA_GLOBALSINDEX, b"__HOST_POB_RUNTIME_DIR")

    lut_cache_dir = os.environ.get("POB_LUT_CACHE_DIR", "").strip()
    if lut_cache_dir:
        lut_cache_bytes = os.path.abspath(lut_cache_dir).encode("utf-8")
        dll.lua_pushlstring(L, lut_cache_bytes, len(lut_cache_bytes))
        dll.lua_setfield(L, LUA_GLOBALSINDEX, b"__HOST_POB_LUT_CACHE_DIR")

    with open(bridge_lua, "rb") as f:
        source_bytes = f.read()

    rc = dll.luaL_loadbuffer(L, source_bytes, len(source_bytes), b"@advisor_bridge.lua")
    if rc == 0:
        rc = dll.lua_pcall(L, 0, 0, 0)
    if rc != 0:
        length = c_size_t(0)
        ptr = dll.lua_tolstring(L, -1, ctypes.byref(length))
        err = ctypes.string_at(ptr, length.value).decode("utf-8", errors="replace") if ptr else "unknown Lua error"
        sys.stderr.write(f"LuaJIT bridge error: {err}\n")
        sys.stderr.flush()
        dll.lua_close(L)
        return 1

    dll.lua_close(L)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
