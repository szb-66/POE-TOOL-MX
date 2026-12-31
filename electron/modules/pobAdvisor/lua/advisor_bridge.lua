-- Headless PoB JSON-RPC bridge for 流放助手 (PoB Build Advisor)
-- Runs inside PathOfBuildingCommunity-Portable using PoB's bundled lua51.dll.
-- Never mutates any file in the user's PoB installation.

io.stdout:setvbuf("no")
io.stderr:setvbuf("no")

local pobDir = __HOST_POB_DIR or "."
local pobRuntimeDir = (__HOST_POB_RUNTIME_DIR and __HOST_POB_RUNTIME_DIR ~= "" and __HOST_POB_RUNTIME_DIR) or pobDir
if pobRuntimeDir ~= pobDir then
	package.path = "./?.lua;./lua/?.lua;./lua/?/init.lua;" .. pobRuntimeDir .. "/?.lua;" .. pobRuntimeDir .. "/lua/?.lua;" .. pobRuntimeDir .. "/lua/?/init.lua;" .. package.path
	package.cpath = "./?.dll;" .. pobRuntimeDir .. "/?.dll;" .. package.cpath
else
	package.path = "./?.lua;./lua/?.lua;./lua/?/init.lua;" .. package.path
	package.cpath = "./?.dll;" .. package.cpath
end

local dkjson = require("dkjson")
local ffi = require("ffi")
local logBuffer = {}
local _timeless = {
	lutCacheDir = "",
	lutCacheStats = {
		pobDirHits = 0,
		cacheDirHits = 0,
		cacheWrites = 0,
		memoryOnlyMisses = 0,
	},
}

ffi.cdef[[
	unsigned long compressBound(unsigned long sourceLen);
	int compress(unsigned char *dest, unsigned long *destLen, const unsigned char *source, unsigned long sourceLen);
	int uncompress(unsigned char *dest, unsigned long *destLen, const unsigned char *source, unsigned long sourceLen);

	typedef struct z_stream_s {
		const unsigned char *next_in;
		unsigned int         avail_in;
		unsigned long        total_in;
		unsigned char       *next_out;
		unsigned int         avail_out;
		unsigned long        total_out;
		const char          *msg;
		void                *state;
		void                *zalloc;
		void                *zfree;
		void                *opaque;
		int                  data_type;
		unsigned long        adler;
		unsigned long        reserved;
	} z_stream;

	const char *zlibVersion(void);
	int inflateInit_(z_stream *strm, const char *version, int stream_size);
	int inflate(z_stream *strm, int flush);
	int inflateEnd(z_stream *strm);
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

-- Scoped block to keep top-level LuaJIT local variable count well under 200.
do
	local bit = require("bit")
	local origIoOpen = io.open
	local rawLutCacheDir = (type(__HOST_POB_LUT_CACHE_DIR) == "string" and __HOST_POB_LUT_CACHE_DIR ~= "" and __HOST_POB_LUT_CACHE_DIR)
		or (os.getenv("POB_LUT_CACHE_DIR") or "")
	local lutCacheDir = tostring(rawLutCacheDir or ""):gsub("[/\\]+$", "")
	_timeless.lutCacheDir = lutCacheDir
	local lutCacheStats = _timeless.lutCacheStats

	local zlibHasStreamInflate = false
	if zlibOk then
		local okSym = pcall(function()
			return zlibLib.zlibVersion ~= nil and zlibLib.inflateInit_ ~= nil and zlibLib.inflate ~= nil and zlibLib.inflateEnd ~= nil
		end)
		zlibHasStreamInflate = okSym == true
	end

	-- Streaming zlib inflate with a fixed 256 KiB reusable output buffer to avoid
	-- multi-hundred-megabyte upfront FFI allocations (e.g. Glorious Vanity 22.8 MB -> ~183 MB).
	local INFLATE_CHUNK_SIZE = 262144
	local Z_NO_FLUSH = 0
	local Z_OK = 0
	local Z_STREAM_END = 1
	local Z_BUF_ERROR = -5

	function Inflate(data)
		if not zlibOk or type(data) ~= "string" then return nil end
		if #data == 0 then return "" end

		if zlibHasStreamInflate then
			local strm = ffi.new("z_stream")
			strm.next_in = ffi.cast("const unsigned char *", data)
			strm.avail_in = #data
			local initRc = zlibLib.inflateInit_(strm, zlibLib.zlibVersion(), ffi.sizeof(strm))
			if initRc == Z_OK then
				local chunks = {}
				local okStream = false
				local runOk = pcall(function()
					local outBuf = ffi.new("unsigned char[?]", INFLATE_CHUNK_SIZE)
					while true do
						local prevAvailIn = strm.avail_in
						strm.next_out = outBuf
						strm.avail_out = INFLATE_CHUNK_SIZE
						local rc = zlibLib.inflate(strm, Z_NO_FLUSH)
						local produced = INFLATE_CHUNK_SIZE - strm.avail_out
						if produced > 0 then
							chunks[#chunks + 1] = ffi.string(outBuf, produced)
						end
						if rc == Z_STREAM_END then
							okStream = true
							break
						elseif rc == Z_OK then
							if produced == 0 and (strm.avail_in == 0 or strm.avail_in == prevAvailIn) then
								break
							end
						else
							break
						end
					end
				end)
				zlibLib.inflateEnd(strm)
				-- Anchor input string lifetime past inflateEnd so LuaJIT GC cannot collect `data` early.
				if #data < 0 then return nil end
				if runOk and okStream then
					return table.concat(chunks)
				end
				return nil
			end
		end

		-- Fallback: controlled 2x growth uncompress if streaming symbols are unavailable
		local cap = math.max(#data * 2, 65536)
		for _ = 1, 10 do
			local dest = ffi.new("unsigned char[?]", cap)
			local destLen = ffi.new("unsigned long[1]", cap)
			local rc = zlibLib.uncompress(dest, destLen, data, #data)
			if rc == Z_OK then
				return ffi.string(dest, destLen[0])
			elseif rc == Z_BUF_ERROR then
				cap = cap * 2
			else
				return nil
			end
		end
		return nil
	end

	-- ---------------------------------------------------------------------------
	-- Cross-platform Filesystem Primitives (FFI: Windows Wide API & Linux POSIX)
	-- ---------------------------------------------------------------------------
	local isWindows = (ffi.os == "Windows")
	local isSupportedLinux = (ffi.os == "Linux") and (ffi.arch == "x64" or ffi.arch == "arm64")
	local winUtf8ToWide, winWideToUtf8, winGetShortPath
	local currentPid = 0

	if isWindows then
		ffi.cdef[[
			typedef struct {
				uint32_t dwLowDateTime;
				uint32_t dwHighDateTime;
			} WIN32_FILETIME;
			typedef struct {
				uint32_t dwFileAttributes;
				WIN32_FILETIME ftCreationTime;
				WIN32_FILETIME ftLastAccessTime;
				WIN32_FILETIME ftLastWriteTime;
				uint32_t nFileSizeHigh;
				uint32_t nFileSizeLow;
				uint32_t dwReserved0;
				uint32_t dwReserved1;
				uint16_t cFileName[260];
				uint16_t cAlternateFileName[14];
			} WIN32_FIND_DATAW;
			void *FindFirstFileW(const uint16_t *lpFileName, WIN32_FIND_DATAW *lpFindFileData);
			int FindNextFileW(void *hFindFile, WIN32_FIND_DATAW *lpFindFileData);
			int FindClose(void *hFindFile);
			int CreateDirectoryW(const uint16_t *lpPathName, void *lpSecurityAttributes);
			int MoveFileExW(const uint16_t *lpExistingFileName, const uint16_t *lpNewFileName, uint32_t dwFlags);
			int DeleteFileW(const uint16_t *lpFileName);
			uint32_t GetCurrentProcessId(void);
			uint32_t GetShortPathNameW(const uint16_t *lpszLongPath, uint16_t *lpszShortPath, uint32_t cchBuffer);
			int MultiByteToWideChar(uint32_t CodePage, uint32_t dwFlags, const char *lpMultiByteStr, int cbMultiByte, uint16_t *lpWideCharStr, int cchWideChar);
			int WideCharToMultiByte(uint32_t CodePage, uint32_t dwFlags, const uint16_t *lpWideCharStr, int cchWideChar, char *lpMultiByteStr, int cbMultiByte, const char *lpDefaultChar, int *lpUsedDefaultChar);
		]]
		local okPid, pidVal = pcall(function() return tonumber(ffi.C.GetCurrentProcessId()) end)
		if okPid and pidVal then currentPid = math.floor(pidVal) end

		local CP_UTF8 = 65001
		local CP_ACP = 0
		local MB_ERR_INVALID_CHARS = 8

		winUtf8ToWide = function(str)
			if type(str) ~= "string" then return nil end
			local len = ffi.C.MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, str, -1, nil, 0)
			local cp = CP_UTF8
			local flags = MB_ERR_INVALID_CHARS
			if len <= 0 then
				cp = CP_ACP
				flags = 0
				len = ffi.C.MultiByteToWideChar(cp, flags, str, -1, nil, 0)
			end
			if len <= 0 then return nil end
			local buf = ffi.new("uint16_t[?]", len)
			if ffi.C.MultiByteToWideChar(cp, flags, str, -1, buf, len) <= 0 then
				return nil
			end
			return buf
		end

		winWideToUtf8 = function(wbuf)
			if wbuf == nil then return "" end
			local len = ffi.C.WideCharToMultiByte(CP_UTF8, 0, wbuf, -1, nil, 0, nil, nil)
			if len <= 1 then return "" end
			local buf = ffi.new("char[?]", len)
			if ffi.C.WideCharToMultiByte(CP_UTF8, 0, wbuf, -1, buf, len, nil, nil) <= 0 then
				return ""
			end
			return ffi.string(buf, len - 1)
		end

		winGetShortPath = function(pathStr)
			local w = winUtf8ToWide(pathStr)
			if not w then return nil end
			local needed = ffi.C.GetShortPathNameW(w, nil, 0)
			if needed <= 0 then return nil end
			local out = ffi.new("uint16_t[?]", needed + 1)
			local got = ffi.C.GetShortPathNameW(w, out, needed + 1)
			if got <= 0 then return nil end
			return winWideToUtf8(out)
		end
	elseif isSupportedLinux then
		ffi.cdef[[
			typedef struct __dirstream DIR;
			struct posix_dirent {
				uint64_t d_ino;
				int64_t  d_off;
				uint16_t d_reclen;
				uint8_t  d_type;
				char     d_name[256];
			};
			DIR *opendir(const char *name);
			struct posix_dirent *readdir(DIR *dirp);
			int closedir(DIR *dirp);
			int mkdir(const char *pathname, uint32_t mode);
			int stat(const char *pathname, void *statbuf);
			int __xstat(int ver, const char *pathname, void *statbuf);
			int getpid(void);
		]]
		local okPid, pidVal = pcall(function() return tonumber(ffi.C.getpid()) end)
		if okPid and pidVal then currentPid = math.floor(pidVal) end
	end

	local function globToLuaPattern(glob)
		local escaped = tostring(glob or ""):gsub("([%^%$%(%)%%%.%[%]%+%-])", "%%%1")
		escaped = escaped:gsub("%*", ".*"):gsub("%?", ".")
		return "^" .. escaped .. "$"
	end

	local function splitDirAndBase(pathStr)
		local clean = tostring(pathStr or ""):gsub("\\", "/")
		local dir, base = clean:match("^(.*)/([^/]+)$")
		if not dir then
			return ".", clean
		end
		if dir == "" then
			dir = "/"
		end
		return dir, base
	end

	local function posixStatMeta(fullPath)
		if not isSupportedLinux then return nil end
		-- 8-byte aligned 144-byte buffer covers both Linux x86_64 (144B) and aarch64 (128B) struct stat.
		local alignedBuf = ffi.new("uint64_t[18]")
		local buf = ffi.cast("uint8_t *", alignedBuf)
		local statVer = (ffi.arch == "arm64") and 0 or 1
		local rc = -1
		local okStat, statRc = pcall(function() return ffi.C.stat(fullPath, buf) end)
		if okStat then
			rc = statRc
		else
			local okX, xRc = pcall(function() return ffi.C.__xstat(statVer, fullPath, buf) end)
			if okX then rc = xRc end
		end
		if rc ~= 0 then return nil end
		local modeOff = (ffi.arch == "arm64") and 16 or 24
		local mode = ffi.cast("uint32_t *", buf + modeOff)[0]
		local size = tonumber(ffi.cast("int64_t *", buf + 48)[0]) or 0
		local mtime = tonumber(ffi.cast("int64_t *", buf + 88)[0]) or 0
		local isDir = (bit.band(mode, 0xF000) == 0x4000)
		return { size = size, mtime = mtime, isDir = isDir }
	end

	local function fsListGlob(pattern, dirsOnly)
		if type(pattern) ~= "string" or pattern == "" then return {} end
		local entries = {}
		if isWindows then
			local winPattern = pattern:gsub("/", "\\")
			local wPat = winUtf8ToWide(winPattern)
			if not wPat then return {} end
			local findData = ffi.new("WIN32_FIND_DATAW")
			local handle = ffi.C.FindFirstFileW(wPat, findData)
			local invalid = ffi.cast("void *", -1)
			if handle == nil or handle == invalid then
				return {}
			end
			local FILE_ATTRIBUTE_DIRECTORY = 0x10
			repeat
				local name = winWideToUtf8(findData.cFileName)
				if name ~= "" and name ~= "." and name ~= ".." then
					local isDir = bit.band(findData.dwFileAttributes, FILE_ATTRIBUTE_DIRECTORY) ~= 0
					if (dirsOnly and isDir) or ((not dirsOnly) and (not isDir)) then
						local size = tonumber(findData.nFileSizeHigh) * 4294967296 + tonumber(findData.nFileSizeLow)
						local ticks = tonumber(findData.ftLastWriteTime.dwHighDateTime) * 4294967296 + tonumber(findData.ftLastWriteTime.dwLowDateTime)
						local mtime = math.floor(ticks / 10000000 - 11644473600)
						if mtime < 0 then mtime = 0 end
						entries[#entries + 1] = {
							name = name,
							size = size,
							mtime = mtime,
							isDir = isDir,
						}
					end
				end
			until ffi.C.FindNextFileW(handle, findData) == 0
			ffi.C.FindClose(handle)
		elseif isSupportedLinux then
			local dir, basePat = splitDirAndBase(pattern)
			local hasWild = basePat:find("[*?]") ~= nil
			if not hasWild then
				local meta = posixStatMeta(pattern)
				if meta and ((dirsOnly and meta.isDir) or ((not dirsOnly) and (not meta.isDir))) then
					entries[#entries + 1] = {
						name = basePat,
						size = meta.size,
						mtime = meta.mtime,
						isDir = meta.isDir,
					}
				end
			else
				local dirp = ffi.C.opendir(dir)
				if dirp ~= nil then
					local luaPat = globToLuaPattern(basePat)
					while true do
						local dent = ffi.C.readdir(dirp)
						if dent == nil then break end
						local name = ffi.string(dent.d_name)
						if name ~= "." and name ~= ".." and name:match(luaPat) then
							local fullPath = (dir == "/") and ("/" .. name) or (dir .. "/" .. name)
							local meta = posixStatMeta(fullPath)
							if meta and ((dirsOnly and meta.isDir) or ((not dirsOnly) and (not meta.isDir))) then
								entries[#entries + 1] = {
									name = name,
									size = meta.size,
									mtime = meta.mtime,
									isDir = meta.isDir,
								}
							end
						end
					end
					ffi.C.closedir(dirp)
				end
			end
		end
		return entries
	end

	local function ensureDirRecursive(dirPath)
		if type(dirPath) ~= "string" or dirPath == "" then return false end
		local clean = dirPath:gsub("[/\\]+$", "")
		if clean == "" then return false end
		if isWindows then
			local winClean = clean:gsub("/", "\\")
			if winClean:match("^[A-Za-z]:$") then
				return winGetShortPath(winClean .. "\\") ~= nil
			end
			if #fsListGlob(winClean, true) > 0 then
				return true
			end
			if #fsListGlob(winClean, false) > 0 then
				return false
			end
			local parts = {}
			local prefix = ""
			local rest = winClean
			local drive = rest:match("^([A-Za-z]:)\\(.*)$")
			if drive then
				prefix = drive .. "\\"
				rest = rest:sub(4)
			elseif rest:match("^\\\\") then
				local uncHead, uncRest = rest:match("^(\\\\[^\\]+\\[^\\]+)\\?(.*)$")
				if uncHead then
					prefix = uncHead .. "\\"
					rest = uncRest
				end
			end
			for seg in rest:gmatch("[^\\]+") do
				parts[#parts + 1] = seg
			end
			local cur = prefix
			for _, seg in ipairs(parts) do
				cur = (cur == "" or cur:sub(-1) == "\\") and (cur .. seg) or (cur .. "\\" .. seg)
				local w = winUtf8ToWide(cur)
				if w then
					ffi.C.CreateDirectoryW(w, nil)
				end
			end
			local check = fsListGlob(winClean, true)
			return #check > 0
		elseif isSupportedLinux then
			local existingMeta = posixStatMeta(clean)
			if existingMeta then
				return existingMeta.isDir == true
			end
			local cur = clean:sub(1, 1) == "/" and "" or "."
			for seg in clean:gmatch("[^/]+") do
				cur = (cur == "") and ("/" .. seg) or (cur .. "/" .. seg)
				ffi.C.mkdir(cur, 493) -- 0755
			end
			local meta = posixStatMeta(clean)
			return meta ~= nil and meta.isDir == true
		end
		return false
	end

	local function atomicRenameFile(srcPath, dstPath)
		if isWindows then
			local wSrc = winUtf8ToWide(srcPath:gsub("/", "\\"))
			local wDst = winUtf8ToWide(dstPath:gsub("/", "\\"))
			if not wSrc or not wDst then return false end
			return ffi.C.MoveFileExW(wSrc, wDst, 1) ~= 0 -- MOVEFILE_REPLACE_EXISTING
		else
			local ok = os.rename(srcPath, dstPath)
			return ok == true
		end
	end

	local function removeFileQuiet(filePath)
		if isWindows then
			local w = winUtf8ToWide(filePath:gsub("/", "\\"))
			if w then ffi.C.DeleteFileW(w) end
		else
			pcall(os.remove, filePath)
		end
	end

	local function openFileCompat(filePath, mode)
		local f, err = origIoOpen(filePath, mode)
		if f then return f end
		if isWindows then
			local dir, base = splitDirAndBase(filePath)
			local shortDir = winGetShortPath(dir:gsub("/", "\\"))
			if shortDir and shortDir ~= "" then
				local sep = shortDir:sub(-1) == "\\" and "" or "\\"
				return origIoOpen(shortDir .. sep .. base, mode)
			end
		end
		return nil, err
	end

	-- ---------------------------------------------------------------------------
	-- Timeless Jewel LUT .bin Cache Redirection (Never mutates PoB install dir)
	-- ---------------------------------------------------------------------------
	local compressedLutMetaCache = {}
	local lutTmpSeq = 0

	local function extractTimelessLutBinName(filePath)
		if type(filePath) ~= "string" or filePath == "" then return nil end
		local normalized = filePath:gsub("\\", "/")
		local lower = normalized:lower()
		local s, e = lower:find("/data/timelessjeweldata/[^/]+%.bin$")
		local nameStart = nil
		if s and e then
			nameStart = s + #"/data/timelessjeweldata/"
		else
			s, e = lower:find("^data/timelessjeweldata/[^/]+%.bin$")
			if s and e then
				nameStart = s + #"data/timelessjeweldata/"
			end
		end
		if not nameStart then return nil end
		local name = normalized:sub(nameStart, e - 4)
		if name ~= "" and name:match("^[%w_%-]+$") then
			return name
		end
		return nil
	end

	local function getCompressedLutMeta(jewelTypeName)
		if compressedLutMetaCache[jewelTypeName] then
			return compressedLutMetaCache[jewelTypeName]
		end
		local base = pobDir .. "/Data/TimelessJewelData/" .. jewelTypeName
		local totalSize = 0
		local maxMtime = 0
		local zipEntries = fsListGlob(base .. ".zip", false)
		if #zipEntries > 0 then
			totalSize = zipEntries[1].size or 0
			maxMtime = zipEntries[1].mtime or 0
		else
			local partEntries = fsListGlob(base .. ".zip.part*", false)
			for _, e in ipairs(partEntries) do
				totalSize = totalSize + (e.size or 0)
				if (e.mtime or 0) > maxMtime then
					maxMtime = e.mtime or 0
				end
			end
		end
		local meta = { totalSize = totalSize, maxMtime = maxMtime }
		compressedLutMetaCache[jewelTypeName] = meta
		return meta
	end

	local function resolveLutCacheBinPath(jewelTypeName)
		if lutCacheDir == "" then return nil end
		local meta = getCompressedLutMeta(jewelTypeName)
		local fileName = (meta.totalSize and meta.totalSize > 0)
			and (jewelTypeName .. "." .. tostring(meta.totalSize) .. ".bin")
			or (jewelTypeName .. ".bin")
		return lutCacheDir .. "/" .. fileName, fileName
	end

	local function isFileReadable(candidatePath)
		if type(candidatePath) ~= "string" or candidatePath == "" then return false end
		local fh = openFileCompat(candidatePath, "rb")
		if fh then
			pcall(fh.close, fh)
			return true
		end
		return false
	end

	local function selectBestReadableLutBin(origPath, jewelTypeName)
		local compMeta = getCompressedLutMeta(jewelTypeName)
		local compMtime = compMeta.maxMtime or 0

		local origEntries = fsListGlob(origPath, false)
		local origEntry = (origEntries[1] and (origEntries[1].size or 0) > 0 and isFileReadable(origPath)) and origEntries[1] or nil

		-- 1. Prefer valid up-to-date .bin already present in PoB install directory (read-only)
		if origEntry and (origEntry.mtime or 0) > compMtime then
			return { path = origPath, entry = origEntry, source = "pobDir" }
		end

		-- 2. Otherwise check controlled LUT cache directory
		local cachePath = resolveLutCacheBinPath(jewelTypeName)
		local cacheEntry = nil
		if cachePath then
			local cacheEntries = fsListGlob(cachePath, false)
			if cacheEntries[1] and (cacheEntries[1].size or 0) > 0 and isFileReadable(cachePath) then
				cacheEntry = cacheEntries[1]
			end
		end
		if cacheEntry and (cacheEntry.mtime or 0) > compMtime then
			return { path = cachePath, entry = cacheEntry, source = "cacheDir" }
		end

		if origEntry then
			return { path = origPath, entry = origEntry, source = "pobDir" }
		end
		if cacheEntry then
			return { path = cachePath, entry = cacheEntry, source = "cacheDir" }
		end
		return nil
	end

	local function createAtomicLutWriter(cachePath)
		if not ensureDirRecursive(lutCacheDir) then
			lutCacheStats.memoryOnlyMisses = lutCacheStats.memoryOnlyMisses + 1
			return nil
		end
		lutTmpSeq = lutTmpSeq + 1
		local tmpPath = string.format("%s.tmp.%d.%d.%d", cachePath, currentPid, math.floor((os.time() or 0) % 1000000), lutTmpSeq)
		local fh = openFileCompat(tmpPath, "wb")
		if not fh then
			lutCacheStats.memoryOnlyMisses = lutCacheStats.memoryOnlyMisses + 1
			return nil
		end
		local writeFailed = false
		local closed = false
		local bytesWritten = 0
		local function abortTmp()
			writeFailed = true
			if not closed then
				closed = true
				pcall(fh.close, fh)
			end
			removeFileQuiet(tmpPath)
		end
		local proxy = {}
		function proxy:write(...)
			if closed or writeFailed then return nil end
			local nArgs = select("#", ...)
			if nArgs == 0 then
				abortTmp()
				return nil, "empty write"
			end
			local chunkBytes = 0
			for i = 1, nArgs do
				local argVal = select(i, ...)
				local t = type(argVal)
				if t ~= "string" and t ~= "number" then
					abortTmp()
					return nil, "invalid write argument: " .. t
				end
				chunkBytes = chunkBytes + #tostring(argVal)
			end
			local callOk, writeOk, writeErr = pcall(fh.write, fh, ...)
			if not callOk or not writeOk then
				abortTmp()
				return nil, tostring(writeErr or writeOk or "write failed")
			end
			bytesWritten = bytesWritten + chunkBytes
			return self
		end
		function proxy:flush()
			if closed or writeFailed then return nil end
			local callOk, flushOk, flushErr = pcall(fh.flush, fh)
			if not callOk or not flushOk then
				abortTmp()
				return nil, tostring(flushErr or flushOk or "flush failed")
			end
			return flushOk
		end
		function proxy:close()
			if closed then
				return not writeFailed
			end
			closed = true
			local flushCallOk, flushOk = pcall(fh.flush, fh)
			local closeCallOk, closeOk = pcall(fh.close, fh)
			if writeFailed or bytesWritten <= 0 or not flushCallOk or not flushOk or not closeCallOk or not closeOk then
				writeFailed = true
				removeFileQuiet(tmpPath)
				return false
			end
			if atomicRenameFile(tmpPath, cachePath) then
				lutCacheStats.cacheWrites = lutCacheStats.cacheWrites + 1
				return true
			end
			removeFileQuiet(tmpPath)
			return false
		end
		return proxy
	end

	io.open = function(filePath, mode)
		local jewelTypeName = extractTimelessLutBinName(filePath)
		if not jewelTypeName then
			return origIoOpen(filePath, mode)
		end
		local m = tostring(mode or "r")
		local isWrite = (m:find("[wa+]") ~= nil)
		if isWrite then
			-- Hard rule: NEVER write .bin files into the user's PoB installation directory.
			local cachePath = resolveLutCacheBinPath(jewelTypeName)
			if not cachePath then
				lutCacheStats.memoryOnlyMisses = lutCacheStats.memoryOnlyMisses + 1
				return nil
			end
			return createAtomicLutWriter(cachePath)
		end
		local chosen = selectBestReadableLutBin(filePath, jewelTypeName)
		if not chosen then
			return nil
		end
		local fh = openFileCompat(chosen.path, mode or "rb")
		if fh then
			if chosen.source == "pobDir" then
				lutCacheStats.pobDirHits = lutCacheStats.pobDirHits + 1
			elseif chosen.source == "cacheDir" then
				lutCacheStats.cacheDirHits = lutCacheStats.cacheDirHits + 1
			end
		end
		return fh
	end

	_timeless.fsListGlob = fsListGlob
	_timeless.ensureDirRecursive = ensureDirRecursive
	_timeless.extractTimelessLutBinName = extractTimelessLutBinName
	_timeless.selectBestReadableLutBin = selectBestReadableLutBin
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
function GetRuntimePath() return pobRuntimeDir end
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
	local wantDirs = (dirsOnly == true)
	local entries = nil
	if not wantDirs then
		local jewelTypeName = _timeless.extractTimelessLutBinName(pattern)
		if jewelTypeName then
			local chosen = _timeless.selectBestReadableLutBin(pattern, jewelTypeName)
			if chosen and chosen.entry then
				entries = { chosen.entry }
			else
				return nil
			end
		end
	end
	if not entries then
		if __host_list_glob then
			entries = __host_list_glob(pattern, wantDirs)
		else
			entries = _timeless.fsListGlob(pattern, wantDirs)
			if #entries > 1 and type(pattern) == "string" and pattern:lower():find(".zip.part*", 1, true) then
				table.sort(entries, function(a, b)
					local am, bm = a.mtime or 0, b.mtime or 0
					if am ~= bm then return am > bm end
					return tostring(a.name or "") < tostring(b.name or "")
				end)
			elseif #entries > 1 then
				table.sort(entries, function(a, b) return tostring(a.name or "") < tostring(b.name or "") end)
			end
		end
	end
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

local function computeEffectiveEhpPct(delta)
	local rawEhpPct = num(delta and delta.ehpPct, 0)
	local hasMaxHit = delta and (delta.physMaxHitPct ~= nil or delta.eleMaxHitPct ~= nil)
	if delta and delta.ehpAsymptotic == true and hasMaxHit then
		local physPct = num(delta.physMaxHitPct, 0)
		local elePct = num(delta.eleMaxHitPct, 0)
		local chaosPct = delta.chaosMaxHitPct ~= nil and num(delta.chaosMaxHitPct, 0) or 0
		if rawEhpPct < 0 then
			local worstMaxHitLoss = math.min(physPct, elePct, chaosPct, 0)
			local avoidanceLoss = math.min(0, num(delta.suppressionDiff, 0)) * 0.3
				+ math.min(0, num(delta.attackBlockDiff, 0)) * 0.8
				+ math.min(0, num(delta.spellBlockDiff, 0)) * 0.8
			local ehpResidual = rawEhpPct >= -35 and (rawEhpPct * 0.08) or (-2.8 + (rawEhpPct + 35) * 0.25)
			local anchor = math.max(-80, math.min(0, worstMaxHitLoss * 1.5 + avoidanceLoss + ehpResidual))
			return math.max(rawEhpPct, anchor)
		elseif rawEhpPct > 0 then
			local maxHitGain = math.max(physPct, elePct, 0)
			local avoidanceGain = math.max(0, num(delta.suppressionDiff, 0)) * 0.3
				+ math.max(0, num(delta.attackBlockDiff, 0)) * 0.8
				+ math.max(0, num(delta.spellBlockDiff, 0)) * 0.8
			local ehpResidual = rawEhpPct <= 35 and (rawEhpPct * 0.08) or (2.8 + (rawEhpPct - 35) * 0.05)
			local anchor = math.min(80, math.max(0, maxHitGain * 1.5 + avoidanceGain + ehpResidual))
			return math.min(rawEhpPct, anchor)
		end
		return 0
	end
	if rawEhpPct <= 0 then
		return rawEhpPct
	end
	if hasMaxHit then
		local maxHitGain = math.max(num(delta.physMaxHitPct, 0), num(delta.eleMaxHitPct, 0), 0)
		local maxHitAnchoredCap = math.min(80, 15 + maxHitGain * 1.5)
		return math.min(rawEhpPct, maxHitAnchoredCap)
	end
	return math.min(rawEhpPct, 80)
end

local function scoreMetricsDelta(delta, objective)
	if not delta then return 0 end
	local obj = objective or "balanced"
	if delta.minionSurvivalActive == true then
		local fragile = delta.minionFragile == true
		local dpsW, ehpW, mW
		if obj == "dps" then
			if fragile then
				dpsW, ehpW, mW = 0.75, 0.08, 0.17
			else
				dpsW, ehpW, mW = 0.84, 0.09, 0.07
			end
		elseif obj == "ehp" then
			if fragile then
				dpsW, ehpW, mW = 0.15, 0.45, 0.40
			else
				dpsW, ehpW, mW = 0.20, 0.52, 0.28
			end
		else
			if fragile then
				dpsW, ehpW, mW = 0.45, 0.25, 0.30
			else
				dpsW, ehpW, mW = 0.54, 0.32, 0.14
			end
		end
		return num(delta.dpsPct, 0) * dpsW
			+ computeEffectiveEhpPct(delta) * ehpW
			+ num(delta.minionEffectiveSurvPct, 0) * mW
	end
	local dpsW = obj == "dps" and 0.9 or (obj == "ehp" and 0.25 or 0.6)
	local ehpW = obj == "dps" and 0.1 or (obj == "ehp" and 0.75 or 0.4)
	return num(delta.dpsPct, 0) * dpsW + computeEffectiveEhpPct(delta) * ehpW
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

local _mech = {}
do
	local KEYSTONE_ID_FALLBACK = {
		[11455] = "Chaos Inoculation",
	}
	local KEYSTONE_ALIAS_TO_CANONICAL = {
		["chaos inoculation"] = "Chaos Inoculation",
		["异灵之体"] = "Chaos Inoculation",
		["混沌免疫"] = "Chaos Inoculation",
		["blood magic"] = "Blood Magic",
		["祭血术"] = "Blood Magic",
		["血魔法"] = "Blood Magic",
		["the agnostic"] = "The Agnostic",
		["不可知论"] = "The Agnostic",
		["mind over matter"] = "Mind Over Matter",
		["心灵升华"] = "Mind Over Matter",
		["eldritch battery"] = "Eldritch Battery",
		["异能魔力"] = "Eldritch Battery",
		["灵能护盾"] = "Eldritch Battery",
		["divine flesh"] = "Divine Flesh",
		["神圣血肉"] = "Divine Flesh",
		["transcendence"] = "Transcendence",
		["超然"] = "Transcendence",
		["melding of the flesh"] = "Melding of the Flesh",
		["梅尔丁之肉"] = "Melding of the Flesh",
		["eternal youth"] = "Eternal Youth",
		["青春永驻"] = "Eternal Youth",
		["zealot's oath"] = "Zealot's Oath",
		["狂热誓言"] = "Zealot's Oath",
		["vaal pact"] = "Vaal Pact",
		["瓦尔冥约"] = "Vaal Pact",
		["ghost reaver"] = "Ghost Reaver",
		["幽灵掠夺"] = "Ghost Reaver",
		["wicked ward"] = "Wicked Ward",
		["邪恶结界"] = "Wicked Ward",
		["corrupted soul"] = "Corrupted Soul",
		["腐化之魂"] = "Corrupted Soul",
		["ghost dance"] = "Ghost Dance",
		["鬼舞"] = "Ghost Dance",
		["iron reflexes"] = "Iron Reflexes",
		["霸体"] = "Iron Reflexes",
		["unwavering stance"] = "Unwavering Stance",
		["烈士意志"] = "Unwavering Stance",
		["acrobatics"] = "Acrobatics",
		["移形换影"] = "Acrobatics",
		["glancing blows"] = "Glancing Blows",
		["扫视一击"] = "Glancing Blows",
		["双倍格挡"] = "Glancing Blows",
		["necromantic aegis"] = "Necromantic Aegis",
		["灵能神盾"] = "Necromantic Aegis",
		["magebane"] = "Magebane",
		["法师克星"] = "Magebane",
		["resolute technique"] = "Resolute Technique",
		["必中"] = "Resolute Technique",
		["elemental overload"] = "Elemental Overload",
		["元素超载"] = "Elemental Overload",
		["precise technique"] = "Precise Technique",
		["精确技艺"] = "Precise Technique",
		["精准技术"] = "Precise Technique",
		["avatar of fire"] = "Avatar of Fire",
		["火之化身"] = "Avatar of Fire",
		["pain attunement"] = "Pain Attunement",
		["苦痛灵曲"] = "Pain Attunement",
		["ancestral bond"] = "Ancestral Bond",
		["先祖魂约"] = "Ancestral Bond",
		["runebinder"] = "Runebinder",
		["符文绑定者"] = "Runebinder",
		["minion instability"] = "Minion Instability",
		["召唤物不稳定"] = "Minion Instability",
		["crimson dance"] = "Crimson Dance",
		["玫红之舞"] = "Crimson Dance",
		["perfect agony"] = "Perfect Agony",
		["完美苦痛"] = "Perfect Agony",
		["tempered by war"] = "Tempered by War",
		["百战炼躯"] = "Tempered by War",
		["divine shield"] = "Divine Shield",
		["神威之盾"] = "Divine Shield",
		["hollow palm technique"] = "Hollow Palm Technique",
		["空明之掌"] = "Hollow Palm Technique",
		["supreme ego"] = "Supreme Ego",
		["至高自我"] = "Supreme Ego",
		["mortal conviction"] = "Mortal Conviction",
		["必死信念"] = "Mortal Conviction",
	}

	local function normalizeKeystoneName(name, nodeId)
		local raw = type(name) == "string" and name:match("^%s*(.-)%s*$") or ""
		if raw ~= "" then
			local mapped = KEYSTONE_ALIAS_TO_CANONICAL[raw:lower()]
			if mapped then return mapped end
		end
		if nodeId ~= nil then
			local byId = KEYSTONE_ID_FALLBACK[tonumber(nodeId)]
			if byId then return byId end
		end
		return raw
	end

	local function addKeystoneToSet(ksSet, rawName, nodeId)
		local canon = normalizeKeystoneName(rawName, nodeId)
		if canon ~= "" then
			ksSet[canon] = true
		end
	end

	local function collectEffectiveKeystones(buildObj, env, ctx, includeEnvAuthoritative)
		local activeSpec = (ctx and (ctx.spec or (ctx.overrideForDefense and ctx.overrideForDefense.spec)))
			or (env and env.spec)
			or (buildObj and buildObj.spec)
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
					local node = type(k) == "table" and k or (activeSpec and activeSpec.nodes and activeSpec.nodes[tonumber(k)])
					if node and node.id then addedSet[node.id] = node end
				end
			end
		end
		local treeKsAll = {}
		local removedKsNames = {}
		if activeSpec and activeSpec.allocNodes then
			for nid, node in pairs(activeSpec.allocNodes) do
				if node and node.type == "Keystone" then
					local canon = normalizeKeystoneName(node.dn, nid)
					if canon ~= "" then
						treeKsAll[canon] = true
						if removedSet[nid] then
							removedKsNames[canon] = true
						else
							ksSet[canon] = true
						end
					end
				end
			end
		end
		for nid, node in pairs(addedSet) do
			if not removedSet[nid] and node and node.type == "Keystone" then
				addKeystoneToSet(ksSet, node.dn, nid)
			end
		end
		if includeEnvAuthoritative == true and type(env) == "table" then
			if type(env.keystonesAdded) == "table" then
				for ksName, active in pairs(env.keystonesAdded) do
					if active then
						addKeystoneToSet(ksSet, ksName, nil)
					end
				end
			end
			if type(env.allocNodes) == "table" then
				for nid, node in pairs(env.allocNodes) do
					if not removedSet[nid] and node and node.type == "Keystone" then
						addKeystoneToSet(ksSet, node.dn, nid)
					end
				end
			end
			local pModDB = env.player and env.player.modDB or nil
			if pModDB and type(pModDB.Tabulate) == "function" then
				local okTab, list = pcall(pModDB.Tabulate, pModDB, "LIST", nil, "Keystone")
				if okTab and type(list) == "table" then
					for _, entry in ipairs(list) do
						if entry and entry.value then
							addKeystoneToSet(ksSet, entry.value, nil)
						end
					end
				end
			end
		elseif includeEnvAuthoritative == "inherit" then
			-- Speculative evaluation without overrideState (non-mechanic slot/gem/anoint/passive):
			-- safely preserve unchanged gear/jewel-granted keystones while respecting tree removedSet/addedSet.
			if ctx and type(ctx.baseMetrics) == "table" and type(ctx.baseMetrics.allocatedKeystones) == "table" then
				for _, rawKs in ipairs(ctx.baseMetrics.allocatedKeystones) do
					local canon = normalizeKeystoneName(rawKs, nil)
					if canon ~= "" and not removedKsNames[canon] then
						ksSet[canon] = true
					end
				end
			elseif type(env) == "table" then
				local pModDB = env.player and env.player.modDB or nil
				if pModDB and type(pModDB.Tabulate) == "function" then
					local okTab, list = pcall(pModDB.Tabulate, pModDB, "LIST", nil, "Keystone")
					if okTab and type(list) == "table" then
						for _, entry in ipairs(list) do
							if entry and entry.value then
								addKeystoneToSet(ksSet, entry.value, nil)
							end
						end
					end
				end
				if type(env.keystonesAdded) == "table" then
					for ksName, active in pairs(env.keystonesAdded) do
						if active then
							local canon = normalizeKeystoneName(ksName, nil)
							if canon ~= "" and not treeKsAll[canon] then
								ksSet[canon] = true
							end
						end
					end
				end
			end
		end
		local ksList = {}
		for name in pairs(ksSet) do
			ksList[#ksList + 1] = name
		end
		table.sort(ksList)
		return ksList, ksSet, removedSet, addedSet
	end

	local function modDBHasBloodMagic(mdb, manaVal)
		if not mdb then return false end
		local hasCostLife = mdb:Flag(nil, "CostLifeInsteadOfMana") == true
		local hasReserveLife = mdb:Flag(nil, "BloodMagicReserved") == true
		local hasLegacyFlag = mdb:Flag(nil, "BloodMagic") == true
		if hasLegacyFlag then return true end
		if hasCostLife and hasReserveLife then return true end
		if (hasCostLife or hasReserveLife) and num(manaVal, 0) <= 0 then return true end
		return false
	end

	local function extractMechanicFlags(env, player, output, ksSet, opts)
		opts = opts or {}
		local modDB = player and player.modDB or nil
		local mainSkill = player and player.mainSkill or nil
		local mainSkillModList = mainSkill and mainSkill.skillModList or nil
		local skillCfg = mainSkill and mainSkill.skillCfg or nil
		local dm = opts.defenseMechanics or {}
		local ci = opts.chaosInoculation == true
		local bm = opts.bloodMagic == true
		local eb = opts.eldritchBattery == true
		local momPct = opts.mindOverMatterPct
		local freezeImmune = opts.freezeImmune == true
		local cbImmune = opts.corruptedBloodImmune == true

		local function flagOf(name)
			return (modDB ~= nil and modDB:Flag(nil, name) == true) or false
		end
		local function skillOrPlayerFlag(name)
			if flagOf(name) then return true end
			if mainSkillModList and mainSkillModList:Flag(skillCfg, name) == true then return true end
			return false
		end

		local physEsBypass = num(output and output.PhysicalEnergyShieldBypass, 0)
		local blockDmgTaken = modDB and num(modDB:Sum("BASE", nil, "BlockDamageTaken"), 0) or 0
		local eleReflMore = modDB and num(modDB:More(nil, "ElementalReflectedDamageTaken"), 1) or 1
		local eleReflInc = modDB and num(modDB:Sum("INC", nil, "ElementalReflectedDamageTaken", "ReflectedDamageTaken"), 0) or 0
		local physReflMore = modDB and num(modDB:More(nil, "PhysicalReflectedDamageTaken"), 1) or 1
		local physReflInc = modDB and num(modDB:Sum("INC", nil, "PhysicalReflectedDamageTaken", "ReflectedDamageTaken"), 0) or 0

		local chillImmune = flagOf("ChillImmune") or flagOf("ElementalAilmentImmune") or flagOf("UnaffectedByChill")
			or (opts.actionSpeedCannotBeSlowed == true)
			or (num(output and output.ChillAvoidChance, 0) >= 100)
			or (output and output.SelfChillEffect ~= nil and num(output.SelfChillEffect, 100) <= 0)
		local shockImmune = flagOf("ShockImmune") or flagOf("ElementalAilmentImmune") or flagOf("UnaffectedByShock")
			or (num(output and output.ShockAvoidChance, 0) >= 100)
			or (output and output.SelfShockEffect ~= nil and num(output.SelfShockEffect, 100) <= 0)
		local igniteImmune = flagOf("IgniteImmune") or flagOf("ElementalAilmentImmune") or flagOf("UnaffectedByIgnite")
			or (num(output and output.IgniteAvoidChance, 0) >= 100)
			or (output and output.SelfIgniteDuration ~= nil and num(output.SelfIgniteDuration, 100) <= 0)
		local bleedImmune = flagOf("BleedImmune") or flagOf("UnaffectedByBleeding")
			or (num(output and output.BleedAvoidChance, 0) >= 100)
		local poisonImmune = ci or flagOf("PoisonImmune") or flagOf("UnaffectedByPoison")
			or (num(output and output.PoisonAvoidChance, 0) >= 100)
		local stunAvoid = num(output and output.StunAvoidChance, 0)
		local stunImmune = flagOf("StunImmune") or (stunAvoid >= 100)

		local condTable = modDB and modDB.conditions or nil
		local petrifiedBlood = (condTable ~= nil and condTable["AffectedByPetrifiedBlood"] == true)
			or (num(output and output.preventedLifeLossBelowHalf, 0) > 0)

		local theAgnostic = (ksSet["The Agnostic"] == true)
			or (env and env.keystonesAdded and env.keystonesAdded["The Agnostic"] == true) or false
		local wickedWard = (ksSet["Wicked Ward"] == true)
			or (env and env.keystonesAdded and env.keystonesAdded["Wicked Ward"] == true) or false
		local corruptedSoul = (ksSet["Corrupted Soul"] == true)
			or (physEsBypass >= 49 and physEsBypass < 99)
		local allDamageBypassesEs = (dm.divineFlesh == true) or (physEsBypass >= 99.5)
		local ghostDance = flagOf("UseGhostShrouds")
			or (num(output and output.GhostShrouds, 0) > 0)
			or (ksSet["Ghost Dance"] == true)
		local dissolution = flagOf("DamageInsteadReservesLife")
		local eternalYouth = flagOf("EnergyShieldRechargeAppliesToLife")
			or (output and output.EnergyShieldRechargeAppliesToLife == true)
			or (ksSet["Eternal Youth"] == true)
		local zealotsOath = flagOf("ZealotsOath") or (ksSet["Zealot's Oath"] == true)
		local vaalPact = flagOf("CannotRecoverLifeOutsideLeech") or (ksSet["Vaal Pact"] == true)
		local ghostReaver = flagOf("GhostReaver") or (ksSet["Ghost Reaver"] == true)
		local ironReflexes = flagOf("IronReflexes") or (ksSet["Iron Reflexes"] == true)
		local cannotEvade = flagOf("CannotEvade") or (ksSet["Unwavering Stance"] == true)
		local unwaveringStance = (ksSet["Unwavering Stance"] == true) or (cannotEvade and stunImmune)
		local acrobatics = flagOf("ConvertSpellSuppressionToSpellDodge") or (ksSet["Acrobatics"] == true)
		local glancingBlows = (ksSet["Glancing Blows"] == true) or (blockDmgTaken >= 50)
		local necromanticAegis = (ksSet["Necromantic Aegis"] == true)
			or (env and env.keystonesAdded and env.keystonesAdded["Necromantic Aegis"] == true) or false
		local magebane = (ksSet["Magebane"] == true)
			or (env and env.keystonesAdded and env.keystonesAdded["Magebane"] == true) or false
		local neverCrit = skillOrPlayerFlag("NeverCrit")
			or (ksSet["Resolute Technique"] == true)
			or (ksSet["Precise Technique"] == true)
		local noCritMultiplier = skillOrPlayerFlag("NoCritMultiplier")
			or (ksSet["Elemental Overload"] == true)
			or (ksSet["Perfect Agony"] == true)
		local resoluteTechnique = (ksSet["Resolute Technique"] == true)
			or (flagOf("NeverCrit") and flagOf("CannotBeEvaded"))
		local elementalOverload = (ksSet["Elemental Overload"] == true)
			or (env and env.keystonesAdded and env.keystonesAdded["Elemental Overload"] == true) or false
		local preciseTechnique = (output and output.PreciseTechnique == true)
			or (ksSet["Precise Technique"] == true)
		local avatarOfFire = (ksSet["Avatar of Fire"] == true)
			or (env and env.keystonesAdded and env.keystonesAdded["Avatar of Fire"] == true) or false
		local perfectAgony = (ksSet["Perfect Agony"] == true)
			or skillOrPlayerFlag("DotMultiplierIsCritMultiplier")
		local crimsonDance = (ksSet["Crimson Dance"] == true)
			or flagOf("Condition:HaveCrimsonDance")

		return {
			-- 1. Immunity & resource remodeling
			chaosInoculation = ci,
			bloodMagic = bm,
			theAgnostic = theAgnostic,
			eldritchBattery = eb,
			mindOverMatterPct = momPct,
			divineFlesh = dm.divineFlesh == true,
			transcendence = dm.transcendence == true,
			meldingOfTheFlesh = dm.meldingOfTheFlesh == true,
			eternalYouth = eternalYouth,
			zealotsOath = zealotsOath,
			vaalPact = vaalPact,
			noLifeRegen = flagOf("NoLifeRegen") or vaalPact,
			ghostReaver = ghostReaver,
			noEsRecharge = flagOf("NoEnergyShieldRecharge") or ghostReaver,
			wickedWard = wickedWard,
			corruptedSoul = corruptedSoul,
			allDamageBypassesEs = allDamageBypassesEs,
			ghostDance = ghostDance,
			dissolutionOfTheFlesh = dissolution,
			petrifiedBlood = petrifiedBlood,
			canLeechLifeOnFullLife = flagOf("CanLeechLifeOnFullLife"),
			canLeechEsOnFullEs = flagOf("CanLeechEnergyShieldOnFullEnergyShield"),
			-- 2. Evasion / armour / block / suppression conversion
			ironReflexes = ironReflexes,
			unwaveringStance = unwaveringStance,
			cannotEvade = cannotEvade,
			acrobatics = acrobatics,
			glancingBlows = glancingBlows,
			blockDamageTakenPct = blockDmgTaken,
			necromanticAegis = necromanticAegis,
			magebane = magebane,
			-- 3. Hit / crit / damage conversion
			resoluteTechnique = resoluteTechnique,
			neverCrit = neverCrit,
			noCritMultiplier = noCritMultiplier,
			elementalOverload = elementalOverload,
			preciseTechnique = preciseTechnique,
			avatarOfFire = avatarOfFire,
			dealNoDamage = {
				physical = skillOrPlayerFlag("DealNoPhysical"),
				fire = skillOrPlayerFlag("DealNoFire"),
				cold = skillOrPlayerFlag("DealNoCold"),
				lightning = skillOrPlayerFlag("DealNoLightning"),
				chaos = skillOrPlayerFlag("DealNoChaos"),
			},
			painAttunement = (ksSet["Pain Attunement"] == true),
			ancestralBond = (ksSet["Ancestral Bond"] == true),
			runebinder = (ksSet["Runebinder"] == true),
			crimsonDance = crimsonDance,
			perfectAgony = perfectAgony,
			-- 4. Ailment / status / reflect immunities
			ailmentImmunities = {
				freeze = freezeImmune,
				chill = chillImmune,
				shock = shockImmune,
				ignite = igniteImmune,
				bleed = bleedImmune,
				corruptedBlood = cbImmune,
				poison = poisonImmune,
				stun = stunImmune,
				curse = dm.curseImmune == true,
				eleReflect = (eleReflMore <= 0) or ((100 + eleReflInc) <= 0),
				physReflect = (physReflMore <= 0) or ((100 + physReflInc) <= 0),
			},
		}
	end

	local function countRequestedNodesInXml(xmlText)
		if type(xmlText) ~= "string" or xmlText == "" then return nil end
		local treeBlock = xmlText:match("<Tree[^>]*>.-</Tree>")
		if not treeBlock then return nil end
		local activeSpec = tonumber(treeBlock:match('activeSpec="(%d+)"')) or 1
		local idx = 0
		local fallbackNodes = nil
		for specTag in treeBlock:gmatch("<Spec%s[^>]*>") do
			idx = idx + 1
			local nodesAttr = specTag:match('nodes="([^"]*)"')
			if nodesAttr then
				if idx == activeSpec then
					local cnt = 0
					for _ in nodesAttr:gmatch("%d+") do cnt = cnt + 1 end
					return cnt
				elseif fallbackNodes == nil then
					local cnt = 0
					for _ in nodesAttr:gmatch("%d+") do cnt = cnt + 1 end
					fallbackNodes = cnt
				end
			end
		end
		return fallbackNodes
	end

	local function mergeInheritedMechanicFlags(fresh, baseFlags, buildObj, removedSet)
		if type(fresh) ~= "table" or type(baseFlags) ~= "table" then
			return fresh
		end
		local removedKs = {}
		if type(removedSet) == "table" and buildObj and buildObj.spec and buildObj.spec.nodes then
			for nid in pairs(removedSet) do
				local rn = buildObj.spec.nodes[nid]
				if rn and rn.type == "Keystone" then
					local canon = normalizeKeystoneName(rn.dn, nid)
					if canon ~= "" then removedKs[canon] = true end
				end
			end
		end
		if not fresh.noLifeRegen and baseFlags.noLifeRegen == true and not removedKs["Vaal Pact"] then
			fresh.noLifeRegen = true
		end
		if not fresh.noEsRecharge and baseFlags.noEsRecharge == true and not removedKs["Ghost Reaver"] then
			fresh.noEsRecharge = true
		end
		if not fresh.allDamageBypassesEs and baseFlags.allDamageBypassesEs == true and not removedKs["Divine Flesh"] then
			fresh.allDamageBypassesEs = true
		end
		if not fresh.dissolutionOfTheFlesh and baseFlags.dissolutionOfTheFlesh == true and not removedKs["Dissolution of the Flesh"] then
			fresh.dissolutionOfTheFlesh = true
		end
		if not fresh.petrifiedBlood and baseFlags.petrifiedBlood == true then
			fresh.petrifiedBlood = true
		end
		if not fresh.canLeechLifeOnFullLife and baseFlags.canLeechLifeOnFullLife == true then
			fresh.canLeechLifeOnFullLife = true
		end
		if not fresh.canLeechEsOnFullEs and baseFlags.canLeechEsOnFullEs == true then
			fresh.canLeechEsOnFullEs = true
		end
		if not fresh.cannotEvade and baseFlags.cannotEvade == true and not removedKs["Unwavering Stance"] then
			fresh.cannotEvade = true
		end
		if not fresh.neverCrit and baseFlags.neverCrit == true and not removedKs["Resolute Technique"] and not removedKs["Precise Technique"] then
			fresh.neverCrit = true
		end
		if not fresh.noCritMultiplier and baseFlags.noCritMultiplier == true and not removedKs["Elemental Overload"] and not removedKs["Perfect Agony"] then
			fresh.noCritMultiplier = true
		end
		if (fresh.blockDamageTakenPct == nil or fresh.blockDamageTakenPct == 0) and type(baseFlags.blockDamageTakenPct) == "number" and baseFlags.blockDamageTakenPct > 0 and fresh.glancingBlows then
			fresh.blockDamageTakenPct = baseFlags.blockDamageTakenPct
		end
		if type(baseFlags.dealNoDamage) == "table" and type(fresh.dealNoDamage) == "table" then
			for k, v in pairs(baseFlags.dealNoDamage) do
				if v == true and not fresh.dealNoDamage[k] and not removedKs["Avatar of Fire"] then
					fresh.dealNoDamage[k] = true
				end
			end
		end
		if type(baseFlags.ailmentImmunities) == "table" and type(fresh.ailmentImmunities) == "table" then
			for k, v in pairs(baseFlags.ailmentImmunities) do
				if v == true and not fresh.ailmentImmunities[k] then
					if k == "poison" then
						if fresh.chaosInoculation or not removedKs["Chaos Inoculation"] then
							fresh.ailmentImmunities[k] = true
						end
					elseif k == "stun" then
						if fresh.unwaveringStance or not removedKs["Unwavering Stance"] then
							fresh.ailmentImmunities[k] = true
						end
					else
						fresh.ailmentImmunities[k] = true
					end
				end
			end
		end
		return fresh
	end

	_mech.normalizeKeystoneName = normalizeKeystoneName
	_mech.collectEffectiveKeystones = collectEffectiveKeystones
	_mech.modDBHasBloodMagic = modDBHasBloodMagic
	_mech.extractMechanicFlags = extractMechanicFlags
	_mech.mergeInheritedMechanicFlags = mergeInheritedMechanicFlags
	_mech.countRequestedNodesInXml = countRequestedNodesInXml
end

local function buildKeystoneState(buildObj, ctx, env, includeEnvAuthoritative)
	return _mech.collectEffectiveKeystones(buildObj, env, ctx, includeEnvAuthoritative)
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

do
	local function isTimelessJewelItem(item)
		if type(item) ~= "table" then return false end
		if item.jewelData and item.jewelData.conqueredBy then return true end
		local baseLower = StripEscapes(item.baseName or ""):lower()
		if baseLower == "timeless jewel" then return true end
		return false
	end

	local function itemChangesPassiveTree(item)
		if type(item) ~= "table" or item.type ~= "Jewel" then return false end
		local jd = item.jewelData
		if not jd then return false end
		if jd.conqueredBy then return true end
		if item.jewelRadiusIndex and (jd.intuitiveLeapLike or jd.impossibleEscapeKeystone or jd.impossibleEscapeKeystones) then
			return true
		end
		return false
	end

	local function parseJewelSlotNodeId(slotName, slot)
		if slot and slot.nodeId then
			local n = tonumber(slot.nodeId)
			if n and n > 0 then return n end
		end
		if type(slotName) == "string" then
			local m = slotName:match("^Jewel (%d+)$")
			if m then
				local n = tonumber(m)
				if n and n > 0 then return n end
			end
		end
		return nil
	end

	-- Aligned with upstream PoB Classes/ItemsTab.lua (cloneSpecForJewelComparison / buildSpecForJewelComparison)
	-- so jewel comparisons rebuild conquered/radius passive nodes on a cloned spec without mutating build.spec.
	local SHARED_SPEC_KEYS_FOR_JEWEL_COMPARISON = {
		build = true,
		treeVersion = true,
		tree = true,
		title = true,
		ignoreAllocatingSubgraph = true,
		clusterHashFormatVersion = true,
		curClassId = true,
		curClass = true,
		curClassName = true,
		curAscendClassId = true,
		curAscendClass = true,
		curAscendClassName = true,
		curAscendClassBaseName = true,
		curSecondaryAscendClassId = true,
		curSecondaryAscendClass = true,
		curSecondaryAscendClassName = true,
	}

	local function cloneSpecForJewelComparison(spec)
		local specCopy = setmetatable({}, getmetatable(spec))
		for key in pairs(SHARED_SPEC_KEYS_FOR_JEWEL_COMPARISON) do
			specCopy[key] = spec[key]
		end

		specCopy.nodes = {}
		for id, node in pairs(spec.nodes or {}) do
			local nodeCopy = setmetatable({}, getmetatable(node))
			for key, value in pairs(node) do
				if key ~= "linked" and key ~= "depends" and key ~= "intuitiveLeapLikesAffecting"
					and key ~= "path" and key ~= "power" then
					nodeCopy[key] = value
				end
			end
			nodeCopy.alloc = false
			nodeCopy.linked = {}
			nodeCopy.depends = {}
			nodeCopy.intuitiveLeapLikesAffecting = {}
			nodeCopy.power = {}
			specCopy.nodes[id] = nodeCopy
		end
		for id, nodeCopy in pairs(specCopy.nodes) do
			local origNode = spec.nodes and spec.nodes[id]
			for _, linkedNode in ipairs(origNode and origNode.linked or {}) do
				local linkedCopy = linkedNode and specCopy.nodes[linkedNode.id]
				if linkedCopy then
					table.insert(nodeCopy.linked, linkedCopy)
				end
			end
		end

		specCopy.allocNodes = {}
		for id in pairs(spec.allocNodes or {}) do
			local nodeCopy = specCopy.nodes[id]
			if nodeCopy then
				nodeCopy.alloc = true
				specCopy.allocNodes[id] = nodeCopy
			end
		end
		specCopy.jewels = copyTable(spec.jewels or {}, true)
		specCopy.masterySelections = copyTable(spec.masterySelections or {}, true)
		specCopy.hashOverrides = copyTable(spec.hashOverrides or {}, true)
		specCopy.ignoredNodes = copyTable(spec.ignoredNodes or {}, true)
		specCopy.splitPersonalityPath = {}
		specCopy.allocSubgraphNodes = {}
		specCopy.allocExtendedNodes = {}
		specCopy.subGraphs = {}

		return specCopy
	end

	-- Build a cloned spec with one or more nodeId -> item (or false/nil for removal) jewel overrides.
	-- Never mutates b.spec or leaves temporary entries behind in b.itemsTab.items.
	local function buildSpecForJewelOverrides(b, nodeIdToReplacement)
		if not b or not b.spec or not b.itemsTab or not b.itemsTab.items then
			return nil
		end
		local itemsTab = b.itemsTab
		local spec = cloneSpecForJewelComparison(b.spec)
		local tempIds = {}
		local nextTempId = -1
		for nodeId, replacement in pairs(nodeIdToReplacement or {}) do
			if type(replacement) == "number" then
				spec.jewels[nodeId] = (replacement > 0) and replacement or nil
			elseif type(replacement) == "table" then
				if replacement.id and itemsTab.items[replacement.id] == replacement then
					spec.jewels[nodeId] = replacement.id
				else
					while itemsTab.items[nextTempId] do
						nextTempId = nextTempId - 1
					end
					itemsTab.items[nextTempId] = replacement
					tempIds[#tempIds + 1] = nextTempId
					spec.jewels[nodeId] = nextTempId
					nextTempId = nextTempId - 1
				end
			else
				spec.jewels[nodeId] = nil
			end
		end
		local ok, err = xpcall(function()
			spec:BuildAllDependsAndPaths()
		end, debug.traceback)
		for _, tid in ipairs(tempIds) do
			itemsTab.items[tid] = nil
		end
		if not ok then
			error(err, 0)
		end
		return spec
	end

	local function buildSpecForJewelComparison(b, slotName, slot, replacementItem)
		local nodeId = parseJewelSlotNodeId(slotName, slot)
		if not nodeId then return nil end
		return buildSpecForJewelOverrides(b, { [nodeId] = replacementItem or false })
	end

	_timeless.isTimelessJewelItem = isTimelessJewelItem
	_timeless.itemChangesPassiveTree = itemChangesPassiveTree
	_timeless.parseJewelSlotNodeId = parseJewelSlotNodeId
	_timeless.buildSpecForJewelOverrides = buildSpecForJewelOverrides
	_timeless.buildSpecForJewelComparison = buildSpecForJewelComparison
end

local function itemMayAffectDefenseExemption(item)
	if type(item) ~= "table" then return false end
	if _timeless.isTimelessJewelItem(item) then return true end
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
		"skin of the lords",
		"devouring diadem",
		"the covenant",
		"malachai's simula",
		"eldritch battery",
		"blood magic",
		"the agnostic",
		"acrobatics",
		"glancing blows",
		"resolute technique",
		"elemental overload",
		"precise technique",
		"avatar of fire",
		"iron reflexes",
		"unwavering stance",
		"vaal pact",
		"zealot's oath",
		"ghost reaver",
		"wicked ward",
		"eternal youth",
		"corrupted soul",
		"ghost dance",
		"dissolution of the flesh",
		"necromantic aegis",
		"perfect agony",
		"replica perfect form",
		"geofri's sanctuary",
		"actum",
		"tukohama's fortress",
		"keystones",
		"异灵之体",
	}
	if type(item.modList) == "table" then
		for _, m in ipairs(item.modList) do
			if type(m) == "table" and m.name == "Keystone" then
				return true
			end
		end
	end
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
		or (hitShift and hitShift.cold and hitShift.lightning
			and num(hitShift.cold.fire, 0) >= 49 and num(hitShift.lightning.fire, 0) >= 49)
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

local function evalOverrideMechanicState(buildObj, override, ksSet)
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
	local effKsList, effKsSet = _mech.collectEffectiveKeystones(buildObj, env, override, true)
	if ksSet then
		for k, v in pairs(ksSet) do
			if v then
				local canon = _mech.normalizeKeystoneName(k, nil)
				if canon ~= "" and not effKsSet[canon] then
					effKsSet[canon] = true
					effKsList[#effKsList + 1] = canon
				end
			end
		end
		table.sort(effKsList)
	end
	local ci = (out.ChaosInoculation == true)
		or (p.modDB ~= nil and p.modDB:Flag(nil, "ChaosInoculation") == true)
		or (effKsSet["Chaos Inoculation"] == true)
		or (out.ChaosMaximumHitTaken == math.huge and num(out.Life, 0) == 1)
	local eb = (p.modDB ~= nil and p.modDB:Flag(nil, "EnergyShieldProtectsMana") == true)
		or (effKsSet["Eldritch Battery"] == true)
	local bm = _mech.modDBHasBloodMagic(p.modDB, out.Mana)
		or (effKsSet["Blood Magic"] == true)
		or (num(out.Mana, 0) <= 0 and num(out.Life, 0) > 1)
	local dm = extractDefenseMechanics(p, out, effKsSet, ci)
	local momPct = nil
	if out.sharedMindOverMatter ~= nil then
		momPct = math.max(0, math.min(100, num(out.sharedMindOverMatter, 0)))
	elseif out.DamageTakenFromManaBeforeLife ~= nil then
		momPct = math.max(0, math.min(100, num(out.DamageTakenFromManaBeforeLife, 0)))
	elseif p.modDB then
		momPct = math.max(0, math.min(100, num(p.modDB:Sum("BASE", nil, "DamageTakenFromManaBeforeLife"), 0)))
	end
	local minActSpd = p.modDB and num(p.modDB:Max(nil, "MinimumActionSpeed"), 0) or 0
	local actNoSlow = (minActSpd >= 100)
	local cbImm = (out.CorruptedBloodImmunity == true) or (p.modDB ~= nil and p.modDB:Flag(nil, "CorruptedBloodImmune") == true)
	local frzImm = actNoSlow
		or (p.modDB ~= nil and (p.modDB:Flag(nil, "FreezeImmune") == true or p.modDB:Flag(nil, "ElementalAilmentImmune") == true or p.modDB:Flag(nil, "UnaffectedByFreeze") == true))
		or (num(out.FreezeAvoidChance, 0) >= 100)
		or (out.SelfFreezeDuration ~= nil and num(out.SelfFreezeDuration, 100) <= 0)
		or (out.SelfFreezeEffect ~= nil and num(out.SelfFreezeEffect, 100) <= 0)
	local mf = _mech.extractMechanicFlags(env, p, out, effKsSet, {
		defenseMechanics = dm,
		chaosInoculation = ci,
		bloodMagic = bm,
		eldritchBattery = eb,
		mindOverMatterPct = momPct,
		freezeImmune = frzImm,
		corruptedBloodImmune = cbImm,
		actionSpeedCannotBeSlowed = actNoSlow,
	})
	return {
		defenseMechanics = compactDefenseMechanics(dm),
		mechanicFlags = mf,
		allocatedKeystones = effKsList,
		ksSet = effKsSet,
		chaosInoculation = ci,
		eldritchBattery = eb,
		bloodMagic = bm,
	}
end

local function evalDefenseMechanicsForOverride(buildObj, override, ksSet)
	local state = evalOverrideMechanicState(buildObj, override, ksSet)
	return state and state.defenseMechanics or nil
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

local BASE_DISRUPTIVE_ADD_KEYSTONES = {
	["crimson dance"] = true,
	["acrobatics"] = true,
	["unwavering stance"] = true,
	["resolute technique"] = true,
	["avatar of fire"] = true,
	["chaos inoculation"] = true,
	["blood magic"] = true,
	["eldritch battery"] = true,
	["ancestral bond"] = true,
	["supreme ego"] = true,
	["point blank"] = true,
	["iron reflexes"] = true,
	["ghost reaver"] = true,
	["vaal pact"] = true,
	["zealot's oath"] = true,
	["solipsism"] = true,
	["magebane"] = true,
	["necromantic aegis"] = true,
	["minion instability"] = true,
	["elemental equilibrium"] = true,
	["glancing blows"] = true,
	["precise technique"] = true,
	["arrow dancing"] = true,
	["mind over matter"] = true,
	["the agnostic"] = true,
	["wicked ward"] = true,
	["eternal youth"] = true,
	["divine shield"] = true,
	["ghost dance"] = true,
	["perfect agony"] = true,
	["versatile combatant"] = true,
	["wind dancer"] = true,
	["imbalanced guard"] = true,
	["lethe shade"] = true,
	["hex master"] = true,
	["runebinder"] = true,
	["mortal conviction"] = true,
	["conduit"] = true,
	-- Timeless Jewel converted keystones (Glorious Vanity, Lethal Pride, Brutal Restraint, Militant Faith, Elegant Hubris, Heroic Tragedy, Abyss)
	["divine flesh"] = true,
	["immortal ambition"] = true,
	["corrupted soul"] = true,
	["strength of blood"] = true,
	["tempered by war"] = true,
	["chainbreaker"] = true,
	["the traitor"] = true,
	["dance with death"] = true,
	["second sight"] = true,
	["transcendence"] = true,
	["inner conviction"] = true,
	["power of purpose"] = true,
	["supreme decadence"] = true,
	["supreme grandstanding"] = true,
	["supreme ostentation"] = true,
	["black scythe training"] = true,
	["celestial mathematics"] = true,
	["the unbreaking circle"] = true,
	["overwhelming hate"] = true,
	["weighted exchange"] = true,
	["reconstructed essence"] = true,
	["the loyal few"] = true,
}

local DISRUPTIVE_ADD_KEYSTONES = {}
for k, v in pairs(BASE_DISRUPTIVE_ADD_KEYSTONES) do
	DISRUPTIVE_ADD_KEYSTONES[k] = v
end

local function resolveResistMax(elem, output, modDB, maxResistCap, isMainOutput)
	local explicit = output and output[elem .. "ResistMax"]
	if explicit ~= nil then
		return math.modf(num(explicit, 75))
	end
	-- PoB CalcDefence.lua:627-631 writes elem.."Resist" = final = max(min(total, max), min)
	-- and Missing..elem.."Resist" = max(0, max - final), so final + Missing == max (including
	-- Melding of the Flesh, Loreweave override, Transcendence -15% max, OverCap > 0, and uncapped res).
	if output and output[elem .. "Resist"] ~= nil and output["Missing" .. elem .. "Resist"] ~= nil then
		local resVal = num(output[elem .. "Resist"], 0)
		local missingVal = num(output["Missing" .. elem .. "Resist"], 0)
		return math.modf(resVal + missingVal)
	end
	if output and output[elem .. "ResistTotal"] ~= nil and output[elem .. "ResistOverCap"] ~= nil and num(output[elem .. "ResistOverCap"], 0) > 0 then
		return math.modf(num(output[elem .. "ResistTotal"], 75) - num(output[elem .. "ResistOverCap"], 0))
	end
	if isMainOutput and modDB then
		local isEle = (elem ~= "Chaos")
		local ov = modDB:Override(nil, elem .. "ResistMax")
		if ov ~= nil then
			return math.modf(num(ov, 75))
		end
		local cap = num(maxResistCap, 90)
		local baseSum = modDB:Sum("BASE", nil, elem .. "ResistMax", isEle and "ElementalResistMax" or nil)
		if baseSum ~= nil then
			return math.modf(math.min(cap, num(baseSum, 75)))
		end
	end
	return 75
end

-- ---------------------------------------------------------------------------
-- Minion Survivability Classification, Extraction, Adaptive Scoring & Top-K Aux Audit
-- Scoped inside a single table to keep top-level LuaJIT local count well below 200.
-- ---------------------------------------------------------------------------
local _minionSurv = {}
do
	local CRITICAL_PERMANENT_SKILLS = {
		["animate guardian"] = true,
		["animate guardian of smiting"] = true,
		["raise spectre"] = true,
	}

	local WHITELIST_PERMANENT_SKILLS = {
		["summon reaper"] = true,
		["summon reaper of eviscerating"] = true,
		["summon reaper of revenants"] = true,
		["summon sentinel of radiance"] = true,
		["summon void spawn"] = true,
		["summon arbalists"] = true,
	}

	local SACRIFICE_OR_DETONATE_SKILLS = {
		["raise zombie of falling"] = true,
		["dark pact"] = true,
		["bodyswap of sacrifice"] = true,
		["death wish"] = true,
	}

	local SOFT_PROTECTED_MINION_DEFENSE_NODES = {
		["indomitable army"] = true,
		["decay ward"] = true,
		["grave intentions"] = true,
		["sacrifice"] = true,
		["blessed rebirth"] = true,
		["life from death"] = true,
		["renewal"] = true,
		["dread march"] = true,
		["feasting fiends"] = true,
		["righteous army"] = true,
	}

	local MINION_DEFENSE_SUPPORT_NAMES = {
		["meat shield support"] = true,
		["minion life support"] = true,
		["elemental army support"] = true,
		["empower support"] = true,
		["minion and totem elemental resistance support"] = true,
	}

	local function normSkillName(raw)
		return tostring(raw or ""):lower():gsub("^vaal%s+", ""):gsub("^%s+", ""):gsub("%s+$", "")
	end

	local function shallowCopyTable(tbl)
		if type(tbl) ~= "table" then return tbl end
		local copy = {}
		for k, v in pairs(tbl) do
			copy[k] = v
		end
		return copy
	end

	local function isActiveSkillMinionLike(sk)
		if not sk then return false end
		local ge = sk.activeEffect and sk.activeEffect.grantedEffect or nil
		local sf = sk.skillFlags or (ge and ge.baseFlags) or nil
		local st = sk.skillTypes or (ge and ge.skillTypes) or nil
		return (sk.minion ~= nil)
			or (type(sf) == "table" and (sf.minion == true or sf.haveMinion == true))
			or (type(st) == "table" and SkillType and (st[SkillType.Minion] == true or st[SkillType.CreatesMinion] == true))
	end

	local function buildIsMinionFocused(buildObj, env)
		local activeEnv = env or (buildObj and buildObj.calcsTab and buildObj.calcsTab.mainEnv) or nil
		local player = activeEnv and activeEnv.player or nil
		local mainSk = player and player.mainSkill or nil
		if isActiveSkillMinionLike(mainSk) then
			return true
		end
		if buildObj and buildObj.skillsTab and type(buildObj.skillsTab.socketGroupList) == "table" then
			for _, grp in ipairs(buildObj.skillsTab.socketGroupList) do
				if grp and grp.enabled ~= false and grp.slotEnabled ~= false and grp.includeInFullDPS == true then
					for _, dSk in ipairs(grp.displaySkillList or {}) do
						if isActiveSkillMinionLike(dSk) then
							return true
						end
					end
				end
			end
		end
		return false
	end

	local function skillGroupHasCwdtOrTrigger(sk)
		local grp = sk and sk.socketGroup or nil
		if grp and type(grp.gemList) == "table" then
			for _, g in ipairs(grp.gemList) do
				if g and g.enabled ~= false then
					local n = tostring(g.nameSpec or (g.gemData and g.gemData.name) or ""):lower()
					if n:find("cast when damage taken", 1, true) then
						return true
					end
				end
			end
		end
		for _, eff in ipairs((sk and sk.effectList) or {}) do
			local gn = tostring(eff and eff.grantedEffect and eff.grantedEffect.name or ""):lower()
			if gn:find("cast when damage taken", 1, true) then
				return true
			end
		end
		return false
	end

	local function skillHasMinionDefenseSupport(sk)
		local grp = sk and sk.socketGroup or nil
		if grp and type(grp.gemList) == "table" then
			for _, g in ipairs(grp.gemList) do
				if g and g.enabled ~= false then
					local n = tostring(g.nameSpec or (g.gemData and g.gemData.name) or ""):lower()
					if MINION_DEFENSE_SUPPORT_NAMES[n] or MINION_DEFENSE_SUPPORT_NAMES[n .. " support"] then
						return true
					end
				end
			end
		end
		for _, eff in ipairs((sk and sk.effectList) or {}) do
			local gn = tostring(eff and eff.grantedEffect and eff.grantedEffect.name or ""):lower()
			if MINION_DEFENSE_SUPPORT_NAMES[gn] or MINION_DEFENSE_SUPPORT_NAMES[gn .. " support"] then
				return true
			end
		end
		return false
	end

	local function buildHasLiegeOfPrimordial(buildObj, env)
		local activeEnv = env or (buildObj and buildObj.calcsTab and buildObj.calcsTab.mainEnv) or nil
		-- 1. Authoritative: env.allocNodes covers BOTH direct Ascendancy allocation AND Forbidden Flame/Flesh grants
		if activeEnv and type(activeEnv.allocNodes) == "table" then
			for _, node in pairs(activeEnv.allocNodes) do
				if node and tostring(node.dn or ""):lower() == "liege of the primordial" then
					return true
				end
			end
		end
		-- 2. Fallback: buildObj.spec.allocNodes
		if buildObj and buildObj.spec and type(buildObj.spec.allocNodes) == "table" then
			for _, node in pairs(buildObj.spec.allocNodes) do
				if node and tostring(node.dn or ""):lower() == "liege of the primordial" then
					return true
				end
			end
		end
		return false
	end
	_minionSurv.buildHasLiegeOfPrimordial = buildHasLiegeOfPrimordial

	local function buildHasMawOfMischief(buildObj)
		if not buildObj or not buildObj.itemsTab or not buildObj.itemsTab.slots then return false end
		local helmSlot = buildObj.itemsTab.slots["Helmet"]
		local helm = helmSlot and helmSlot.selItemId and helmSlot.selItemId > 0 and buildObj.itemsTab.items and buildObj.itemsTab.items[helmSlot.selItemId] or nil
		if helm then
			local titleLower = StripEscapes(helm.title or helm.name or ""):lower()
			if titleLower:find("maw of mischief", 1, true) then return true end
		end
		return false
	end

	local function modDbHasMinionInstability(modDB)
		if not modDB then return false end
		if modDB.Flag and modDB:Flag(nil, "MinionInstability") == true then
			return true
		end
		if modDB.List then
			local okE, extraList = pcall(modDB.List, modDB, nil, "ExtraMinionSkill")
			if okE and type(extraList) == "table" then
				for _, entry in ipairs(extraList) do
					if type(entry) == "table" and entry.skillId == "MinionInstability" then
						return true
					end
				end
			end
			local okK, ksList = pcall(modDB.List, modDB, nil, "Keystone")
			if okK and type(ksList) == "table" then
				for _, ksName in ipairs(ksList) do
					if ksName == "Minion Instability" then
						return true
					end
				end
			end
		end
		return false
	end

	function _minionSurv.detectMinionInstability(buildObj, ksSet, mainModDB, removedSet, isMainOutput)
		if ksSet and ksSet["Minion Instability"] == true then
			return true
		end
		if isMainOutput and modDbHasMinionInstability(mainModDB) then
			return true
		end
		if modDbHasMinionInstability(mainModDB) then
			local removedMI = false
			if removedSet and buildObj and buildObj.spec and buildObj.spec.nodes then
				for nid in pairs(removedSet) do
					local rn = buildObj.spec.nodes[nid]
					if rn and rn.dn == "Minion Instability" then
						removedMI = true
						break
					end
				end
			end
			if not removedMI then return true end
		end
		return false
	end

	function _minionSurv.classifySkillTier(activeSkill, buildObj, hasMI, hasLiege, opts)
		if not activeSkill then return "exempt", "" end
		local ge = activeSkill.activeEffect and activeSkill.activeEffect.grantedEffect or nil
		local rawName = (ge and ge.name) or ""
		local lower = normSkillName(rawName)
		if lower == "" then return "exempt", "" end

		if hasMI or SACRIFICE_OR_DETONATE_SKILLS[lower] or buildHasMawOfMischief(buildObj) then
			return "exempt", rawName
		end

		local st = activeSkill.skillTypes or (ge and ge.skillTypes) or nil
		if type(st) == "table" and SkillType and SkillType.MinionsAreUndamagable and st[SkillType.MinionsAreUndamagable] == true then
			return "exempt", rawName
		end

		local sf = activeSkill.skillFlags or (ge and ge.baseFlags) or nil
		local isMinion = (type(sf) == "table" and (sf.minion == true or sf.haveMinion == true))
			or (type(st) == "table" and SkillType and (st[SkillType.Minion] == true or st[SkillType.CreatesMinion] == true))
			or (activeSkill.minion ~= nil)
		if not isMinion then
			return "exempt", rawName
		end

		local isMain = opts and opts.isMain == true
		local isMinionBuild = (opts and opts.isMinionBuild ~= nil)
			and (opts.isMinionBuild == true)
			or buildIsMinionFocused(buildObj, opts and opts.env)

		local isPermanent = (type(sf) == "table" and sf.permanentMinion == true)
		if CRITICAL_PERMANENT_SKILLS[lower] and isPermanent then
			return "critical", rawName
		end

		if isPermanent or WHITELIST_PERMANENT_SKILLS[lower] then
			local isGolem = (type(sf) == "table" and sf.golem == true) or (lower:find("golem", 1, true) ~= nil)
			if isGolem and hasLiege then
				return "auto_resummon", rawName
			end
			-- Non-main utility / CWDT golem on non-minion builds (e.g. Deadeye running 1-link Ice Golem or CWDT Stone Golem):
			-- NEVER treat as a protected redline minion!
			if not isMain then
				if skillGroupHasCwdtOrTrigger(activeSkill) then
					return "utility_golem", rawName
				end
				if isGolem and not isMinionBuild and not skillHasMinionDefenseSupport(activeSkill) then
					return "utility_golem", rawName
				end
			end
			return "permanent", rawName
		end

		return "temporary", rawName
	end

	local function resolveMinionResMax(mOut, elem)
		local val = mOut[elem .. "Resist"]
		local miss = mOut["Missing" .. elem .. "Resist"]
		if val ~= nil and miss ~= nil then
			local sum = math.floor(num(val, 0) + num(miss, 0) + 0.5)
			if sum >= 50 and sum <= 100 then
				return sum
			end
		end
		return 75
	end

	function _minionSurv.extractFromMinionOutput(mOut, activeSkill, buildObj, hasMI, hasLiege, opts)
		local tier, skillName = _minionSurv.classifySkillTier(activeSkill, buildObj, hasMI, hasLiege, opts)
		local known = (type(mOut) == "table" and num(mOut.Life, 0) > 0)
		local minionObj = activeSkill and activeSkill.minion or nil
		local minionTypeName = (minionObj and minionObj.minionData and minionObj.minionData.name) or ""
		local minionLevel = minionObj and math.floor(num(minionObj.level, 0)) or 0
		if not known then
			return {
				known = false,
				tier = tier,
				protected = false,
				skillName = skillName,
				minionTypeName = minionTypeName,
				level = minionLevel,
				hasMinionInstability = hasMI == true,
				life = 0,
				energyShield = 0,
				ehp = 0,
				physMaxHit = 0,
				fireMaxHit = 0,
				coldMaxHit = 0,
				lightningMaxHit = 0,
				chaosMaxHit = 0,
				eleMaxHit = 0,
				fireRes = 0,
				coldRes = 0,
				lightningRes = 0,
				chaosRes = 0,
				fireResMax = 75,
				coldResMax = 75,
				lightningResMax = 75,
				chaosResMax = 75,
				fireResOverCap = 0,
				coldResOverCap = 0,
				lightningResOverCap = 0,
				chaosResOverCap = 0,
				lifeRegen = 0,
				esRegen = 0,
				lifeLeechRate = 0,
				armour = 0,
				physReduction = 0,
				blockChance = 0,
				spellBlockChance = 0,
				suppressionChance = 0,
			}
		end

		local life = num(mOut.Life, 0)
		local es = num(mOut.EnergyShield, 0)
		local ehp = num(mOut.TotalEHP, 0)
		if ehp == math.huge or ehp > 1e12 or ehp <= 0 then
			ehp = life + es
		end
		local physMaxHit = num(mOut.PhysicalMaximumHitTaken, 0)
		local fireMaxHit = num(mOut.FireMaximumHitTaken, 0)
		local coldMaxHit = num(mOut.ColdMaximumHitTaken, 0)
		local lightMaxHit = num(mOut.LightningMaximumHitTaken, 0)
		local chaosMaxHit = num(mOut.ChaosMaximumHitTaken, 0)
		local eleMaxHit = (fireMaxHit + coldMaxHit + lightMaxHit) / 3
		local fireRes = num(mOut.FireResist, 0)
		local coldRes = num(mOut.ColdResist, 0)
		local lightRes = num(mOut.LightningResist, 0)
		local chaosRes = num(mOut.ChaosResist, 0)
		local fireResMax = resolveMinionResMax(mOut, "Fire")
		local coldResMax = resolveMinionResMax(mOut, "Cold")
		local lightResMax = resolveMinionResMax(mOut, "Lightning")
		local chaosResMax = resolveMinionResMax(mOut, "Chaos")
		local lifeRegen = num(mOut.NetLifeRegen, num(mOut.LifeRegenRecovery, num(mOut.LifeRegen, 0)))
		local esRegen = num(mOut.NetEnergyShieldRegen, num(mOut.EnergyShieldRegenRecovery, num(mOut.EnergyShieldRegen, 0)))
		local protected = (tier == "critical" or tier == "permanent") and (not hasMI)

		return {
			known = true,
			tier = tier,
			protected = protected,
			skillName = skillName,
			minionTypeName = minionTypeName,
			level = minionLevel,
			hasMinionInstability = hasMI == true,
			life = life,
			energyShield = es,
			ehp = ehp,
			physMaxHit = physMaxHit,
			fireMaxHit = fireMaxHit,
			coldMaxHit = coldMaxHit,
			lightningMaxHit = lightMaxHit,
			chaosMaxHit = chaosMaxHit,
			eleMaxHit = eleMaxHit,
			fireRes = fireRes,
			coldRes = coldRes,
			lightningRes = lightRes,
			chaosRes = chaosRes,
			fireResMax = fireResMax,
			coldResMax = coldResMax,
			lightningResMax = lightResMax,
			chaosResMax = chaosResMax,
			fireResOverCap = num(mOut.FireResistOverCap, 0),
			coldResOverCap = num(mOut.ColdResistOverCap, 0),
			lightningResOverCap = num(mOut.LightningResistOverCap, 0),
			chaosResOverCap = num(mOut.ChaosResistOverCap, 0),
			lifeRegen = lifeRegen,
			esRegen = esRegen,
			lifeLeechRate = num(mOut.LifeLeechGainRate, 0),
			armour = num(mOut.Armour, 0),
			physReduction = num(mOut.PhysicalDamageReduction, 0),
			blockChance = num(mOut.EffectiveBlockChance, num(mOut.BlockChance, 0)),
			spellBlockChance = num(mOut.EffectiveSpellBlockChance, num(mOut.SpellBlockChance, 0)),
			suppressionChance = num(mOut.EffectiveSpellSuppressionChance, num(mOut.SpellSuppressionChance, 0)),
		}
	end

	function _minionSurv.isMinionFragile(m)
		if not m or m.minionSurvivalKnown ~= true or m.minionSurvivalProtected ~= true then
			return false
		end
		if num(m.minionFireRes, 75) < num(m.minionFireResMax, 75) - 0.5
			or num(m.minionColdRes, 75) < num(m.minionColdResMax, 75) - 0.5
			or num(m.minionLightningRes, 75) < num(m.minionLightningResMax, 75) - 0.5 then
			return true
		end
		if num(m.minionChaosRes, 20) < 20 then
			return true
		end
		if num(m.minionPhysMaxHit, 0) > 0 and num(m.minionPhysMaxHit, 0) < 15000 then
			return true
		end
		if (num(m.minionLife, 0) + num(m.minionEnergyShield, 0)) < 12000 then
			return true
		end
		return false
	end

	function _minionSurv.computeEffectiveMinionSurvPct(before, after, delta)
		if not before or not after or not delta then return 0 end
		if before.minionSurvivalKnown ~= true or after.minionSurvivalKnown ~= true or before.minionSurvivalProtected ~= true then
			return 0
		end
		local rawEhpPct = num(delta.minionEhpPct, 0)
		local lifePct = num(delta.minionLifePct, 0)
		local physPct = num(delta.minionPhysMaxHitPct, 0)
		local elePct = num(delta.minionEleMaxHitPct, 0)
		local basePct
		if rawEhpPct > 0 then
			local anchor = math.max(physPct, elePct, lifePct, 0)
			local cap = math.min(80, 15 + anchor * 1.5)
			basePct = math.min(rawEhpPct, cap)
		else
			basePct = math.min(rawEhpPct, lifePct)
		end

		-- Explicit utility credit for repairing missing minion resistances (or penalty for creating deficits)
		local bEleMiss = math.max(0, num(before.minionFireResMax, 75) - num(before.minionFireRes, 0))
			+ math.max(0, num(before.minionColdResMax, 75) - num(before.minionColdRes, 0))
			+ math.max(0, num(before.minionLightningResMax, 75) - num(before.minionLightningRes, 0))
		local aEleMiss = math.max(0, num(after.minionFireResMax, 75) - num(after.minionFireRes, 0))
			+ math.max(0, num(after.minionColdResMax, 75) - num(after.minionColdRes, 0))
			+ math.max(0, num(after.minionLightningResMax, 75) - num(after.minionLightningRes, 0))
		local eleRepairBonus = math.max(-18, math.min(12, (bEleMiss - aEleMiss) * 0.25))

		local bChaosShort = math.max(0, 20 - num(before.minionChaosRes, 20))
		local aChaosShort = math.max(0, 20 - num(after.minionChaosRes, 20))
		local chaosRepairBonus = math.max(-8, math.min(6, (bChaosShort - aChaosShort) * 0.12))

		local rawTotal = math.max(-100, math.min(80, basePct + eleRepairBonus + chaosRepairBonus))
		return tonumber(string.format("%.2f", rawTotal))
	end

	local function tierPriority(tier, skillName)
		local lower = normSkillName(skillName)
		if lower:find("animate guardian", 1, true) then return 100 end
		if lower == "raise spectre" then return 90 end
		if tier == "critical" then return 85 end
		if tier == "permanent" then return 60 end
		if tier == "auto_resummon" then return 30 end
		return 0
	end

	function _minionSurv.collectMinionSurvivalList(b, opts)
		opts = opts or {}
		local maxAux = tonumber(opts.maxAux) or 4
		local results = {}
		if not b or not b.calcsTab or not b.calcsTab.calcs then return results end
		local calcs = b.calcsTab.calcs
		local mainEnv = b.calcsTab.mainEnv
		if not mainEnv or not mainEnv.player then return results end

		local hasLiege = buildHasLiegeOfPrimordial(b, mainEnv)
		local hasMI = _minionSurv.detectMinionInstability(b, nil, mainEnv.player.modDB, nil, true)
		local isMinionBuild = buildIsMinionFocused(b, mainEnv)
		local mainSkill = mainEnv.player.mainSkill
		local mainOutput = b.calcsTab.mainOutput or {}

		local groupIndexMap = {}
		if b.skillsTab and type(b.skillsTab.socketGroupList) == "table" then
			for idx, grp in ipairs(b.skillsTab.socketGroupList) do
				groupIndexMap[grp] = idx
			end
		end

		local seenKey = {}
		local function makeEntry(sk, mOut, isMain)
			local info = _minionSurv.extractFromMinionOutput(mOut, sk, b, hasMI, hasLiege, { isMain = isMain, isMinionBuild = isMinionBuild, env = mainEnv })
			local grp = sk and sk.socketGroup or nil
			local gIdx = (grp and groupIndexMap[grp]) or (isMain and (b.mainSocketGroup or 1)) or 0
			return {
				key = tostring(gIdx) .. ":" .. normSkillName(info.skillName),
				groupIndex = gIdx,
				skillName = info.skillName,
				minionName = info.minionTypeName,
				level = info.level,
				isMain = isMain == true,
				tier = info.tier,
				protected = info.protected,
				known = info.known,
				hasMinionInstability = info.hasMinionInstability,
				life = math.floor(info.life + 0.5),
				energyShield = math.floor(info.energyShield + 0.5),
				ehp = math.floor(info.ehp + 0.5),
				physMaxHit = math.floor(info.physMaxHit + 0.5),
				eleMaxHit = math.floor(info.eleMaxHit + 0.5),
				chaosMaxHit = math.floor(info.chaosMaxHit + 0.5),
				fireRes = math.floor(info.fireRes + 0.5),
				fireResMax = math.floor(info.fireResMax + 0.5),
				coldRes = math.floor(info.coldRes + 0.5),
				coldResMax = math.floor(info.coldResMax + 0.5),
				lightningRes = math.floor(info.lightningRes + 0.5),
				lightningResMax = math.floor(info.lightningResMax + 0.5),
				chaosRes = math.floor(info.chaosRes + 0.5),
				chaosResMax = math.floor(info.chaosResMax + 0.5),
				lifeRegen = tonumber(string.format("%.1f", info.lifeRegen)),
				esRegen = tonumber(string.format("%.1f", info.esRegen)),
				lifeLeechRate = tonumber(string.format("%.1f", info.lifeLeechRate)),
				armour = math.floor(info.armour + 0.5),
				physReduction = math.floor(info.physReduction + 0.5),
				blockChance = tonumber(string.format("%.1f", info.blockChance)),
				spellBlockChance = tonumber(string.format("%.1f", info.spellBlockChance)),
				suppressionChance = tonumber(string.format("%.1f", info.suppressionChance)),
			}
		end

		-- 1. Main skill (already computed in mainOutput.Minion, 0 extra cost)
		if mainSkill and mainSkill.minion then
			local mainEntry = makeEntry(mainSkill, mainOutput.Minion, true)
			if mainEntry.tier == "critical" or mainEntry.tier == "permanent" or mainEntry.tier == "auto_resummon" then
				seenKey[mainEntry.key] = true
				results[#results + 1] = mainEntry
			end
		end

		-- 2. Auxiliary permanent/critical minion skills via lightweight accelerated cachedPlayerDB pass
		local candidateAux = {}
		local seenAuxName = {}
		for _, sk in ipairs(mainEnv.player.activeSkillList or {}) do
			if sk and sk.minion and sk ~= mainSkill and not (sk.skillFlags and sk.skillFlags.disable) then
				local grp = sk.socketGroup
				local isSynthetic = grp and type(grp.label) == "string" and grp.label:match("^Advisor ") ~= nil
				if not isSynthetic then
					local tier, skName = _minionSurv.classifySkillTier(sk, b, hasMI, hasLiege, { isMain = false, isMinionBuild = isMinionBuild, env = mainEnv })
					if tier == "critical" or tier == "permanent" or tier == "auto_resummon" then
						local nKey = normSkillName(skName)
						local gIdx = (grp and groupIndexMap[grp]) or 0
						local fullKey = tostring(gIdx) .. ":" .. nKey
						if not seenKey[fullKey] and not seenAuxName[nKey] then
							seenAuxName[nKey] = true
							candidateAux[#candidateAux + 1] = {
								skillName = skName,
								normName = nKey,
								groupIndex = gIdx,
								tier = tier,
								prio = tierPriority(tier, skName),
							}
						end
					end
				end
			end
		end

		table.sort(candidateAux, function(a, b2)
			if a.prio ~= b2.prio then return a.prio > b2.prio end
			return a.groupIndex < b2.groupIndex
		end)

		if #candidateAux > 0 then
			local okBase, baseEnv, cPlayer, cEnemy, cMinion = pcall(calcs.initEnv, b, "CALCULATOR")
			if okBase and baseEnv then
				pcall(calcs.perform, baseEnv)
				local accel = { nodeAlloc = true, requirementsItems = true, requirementsGems = true, skills = true, everything = true }
				local evalCount = 0
				for _, cand in ipairs(candidateAux) do
					if evalCount >= maxAux then break end
					local targetSk = nil
					for _, sk in ipairs(baseEnv.player.activeSkillList or {}) do
						if sk and sk.minion and not (sk.skillFlags and sk.skillFlags.disable) then
							local ge = sk.activeEffect and sk.activeEffect.grantedEffect
							local n = normSkillName(ge and ge.name or "")
							local gIdx = (sk.socketGroup and groupIndexMap[sk.socketGroup]) or 0
							if n == cand.normName and (cand.groupIndex == 0 or gIdx == cand.groupIndex) then
								targetSk = sk
								break
							end
						end
					end
					if targetSk then
						local okSub, subEnv = pcall(calcs.initEnv, b, "CALCULATOR", nil, {
							cachedPlayerDB = cPlayer,
							cachedEnemyDB = cEnemy,
							cachedMinionDB = cMinion,
							env = baseEnv,
							accelerate = accel,
						})
						if okSub and subEnv then
							subEnv.player.mainSkill = targetSk
							local okPerf = pcall(calcs.perform, subEnv, false)
							if okPerf and subEnv.minion and subEnv.minion.output then
								local entry = makeEntry(targetSk, subEnv.minion.output, false)
								if entry.known then
									seenKey[entry.key] = true
									results[#results + 1] = entry
									evalCount = evalCount + 1
								end
							end
						end
					end
				end
			end
		end

		return results
	end

	function _minionSurv.collectProtectedAuxBaseline(b, maxCount)
		local list = _minionSurv.collectMinionSurvivalList(b, { maxAux = maxCount or 3 })
		local aux = {}
		for _, entry in ipairs(list) do
			if not entry.isMain and entry.known and entry.protected then
				aux[#aux + 1] = entry
			end
		end
		return aux
	end

	function _minionSurv.evaluateAuxForOverride(b, baseAuxList, override, deadlineMs)
		if not b or type(baseAuxList) ~= "table" or #baseAuxList == 0 then return nil, false end
		if deadlineMs and (GetTime() or 0) > deadlineMs then return nil, true end
		local calcs = b.calcsTab and b.calcsTab.calcs
		if not calcs then return nil, false end

		local okBase, baseEnv, cPlayer, cEnemy, cMinion = pcall(calcs.initEnv, b, "CALCULATOR", override)
		if not okBase or not baseEnv or not baseEnv.player then return nil, false end
		pcall(calcs.perform, baseEnv, true) -- skipEHP=true on base player pass for speed; aux minions run skipEHP=false

		local hasLiege = buildHasLiegeOfPrimordial(b, baseEnv)
		local hasMI = _minionSurv.detectMinionInstability(b, nil, baseEnv.player.modDB, nil, true)
		local isMinionBuild = buildIsMinionFocused(b, baseEnv)
		local groupIndexMap = {}
		if b.skillsTab and type(b.skillsTab.socketGroupList) == "table" then
			for idx, grp in ipairs(b.skillsTab.socketGroupList) do
				groupIndexMap[grp] = idx
			end
		end
		local accel = { nodeAlloc = true, requirementsItems = true, requirementsGems = true, skills = true, everything = true }
		local afterList = {}
		local partialTimedOut = false

		for _, baseEntry in ipairs(baseAuxList) do
			if deadlineMs and (GetTime() or 0) > deadlineMs then
				partialTimedOut = true
				break
			end
			local targetName = normSkillName(baseEntry.skillName)
			local targetSk = nil
			for _, sk in ipairs(baseEnv.player.activeSkillList or {}) do
				if sk and sk.minion and not (sk.skillFlags and sk.skillFlags.disable) then
					local ge = sk.activeEffect and sk.activeEffect.grantedEffect
					local n = normSkillName(ge and ge.name or "")
					local gIdx = (sk.socketGroup and groupIndexMap[sk.socketGroup]) or 0
					if n == targetName and (baseEntry.groupIndex == 0 or gIdx == baseEntry.groupIndex) then
						targetSk = sk
						break
					end
				end
			end
			if targetSk then
				local okSub, subEnv = pcall(calcs.initEnv, b, "CALCULATOR", override, {
					cachedPlayerDB = cPlayer,
					cachedEnemyDB = cEnemy,
					cachedMinionDB = cMinion,
					env = baseEnv,
					accelerate = accel,
				})
				if okSub and subEnv then
					subEnv.player.mainSkill = targetSk
					local okPerf = pcall(calcs.perform, subEnv, false)
					if okPerf and subEnv.minion and subEnv.minion.output then
						local info = _minionSurv.extractFromMinionOutput(subEnv.minion.output, targetSk, b, hasMI, hasLiege, { isMain = false, isMinionBuild = isMinionBuild, env = baseEnv })
						if info.known then
							afterList[#afterList + 1] = {
								key = baseEntry.key,
								groupIndex = baseEntry.groupIndex,
								skillName = info.skillName,
								minionName = info.minionTypeName,
								tier = info.tier,
								protected = info.protected,
								known = true,
								life = math.floor(info.life + 0.5),
								energyShield = math.floor(info.energyShield + 0.5),
								ehp = math.floor(info.ehp + 0.5),
								physMaxHit = math.floor(info.physMaxHit + 0.5),
								eleMaxHit = math.floor(info.eleMaxHit + 0.5),
								fireRes = math.floor(info.fireRes + 0.5),
								fireResMax = math.floor(info.fireResMax + 0.5),
								coldRes = math.floor(info.coldRes + 0.5),
								coldResMax = math.floor(info.coldResMax + 0.5),
								lightningRes = math.floor(info.lightningRes + 0.5),
								lightningResMax = math.floor(info.lightningResMax + 0.5),
								chaosRes = math.floor(info.chaosRes + 0.5),
								chaosResMax = math.floor(info.chaosResMax + 0.5),
								lifeRegen = tonumber(string.format("%.1f", info.lifeRegen)),
							}
						end
					end
				end
			end
		end

		return afterList, partialTimedOut
	end

	function _minionSurv.applyAuxAuditToRecord(rec, baseAuxList, afterAuxList, partialTimedOut)
		if not rec then return false, nil end
		if type(baseAuxList) ~= "table" or #baseAuxList == 0 or type(afterAuxList) ~= "table" or #afterAuxList == 0 then
			if partialTimedOut then
				rec.auxAuditStatus = "timed_out"
				rec.auxAuditTimedOut = true
			end
			return false, nil
		end
		-- Never mutate shared baseMetrics reference in place (P2-3 fix)
		if rec.before then
			local clonedBefore = shallowCopyTable(rec.before)
			clonedBefore.auxMinionSurvival = baseAuxList
			rec.before = clonedBefore
		end
		local broken, brokenCode = _minionSurv.attachAuxAuditToCandidate(nil, rec.after, rec.delta, baseAuxList, afterAuxList)
		rec.auxAuditStatus = partialTimedOut and "partial_timed_out" or "completed"
		rec.auxAuditTimedOut = partialTimedOut == true
		return broken, brokenCode
	end

	function _minionSurv.attachAuxAuditToCandidate(beforeMetrics, afterMetrics, delta, baseAuxList, afterAuxList)
		if type(baseAuxList) ~= "table" or #baseAuxList == 0 or type(afterAuxList) ~= "table" or #afterAuxList == 0 then
			return false, nil
		end
		if beforeMetrics then beforeMetrics.auxMinionSurvival = baseAuxList end
		if afterMetrics then afterMetrics.auxMinionSurvival = afterAuxList end

		local byKey = {}
		for _, a in ipairs(afterAuxList) do byKey[a.key] = a end
		local impacts = {}
		local worstLifePct = 0
		local worstEhpPct = 0
		local anyResDropped = false
		local broken = false
		local brokenCode = nil

		for _, bItem in ipairs(baseAuxList) do
			local aItem = byKey[bItem.key]
			if aItem and bItem.known and aItem.known and bItem.protected then
				local lifePct = bItem.life > 0 and ((aItem.life - bItem.life) / bItem.life * 100) or 0
				local ehpPct = bItem.ehp > 0 and ((aItem.ehp - bItem.ehp) / bItem.ehp * 100) or 0
				local physPct = bItem.physMaxHit > 0 and ((aItem.physMaxHit - bItem.physMaxHit) / bItem.physMaxHit * 100) or 0
				local fireDrop = bItem.fireRes - aItem.fireRes
				local coldDrop = bItem.coldRes - aItem.coldRes
				local lightDrop = bItem.lightningRes - aItem.lightningRes
				local chaosDrop = bItem.chaosRes - aItem.chaosRes
				local eleUncap = (bItem.fireRes >= bItem.fireResMax - 0.5 and aItem.fireRes < aItem.fireResMax - 0.5)
					or (bItem.coldRes >= bItem.coldResMax - 0.5 and aItem.coldRes < aItem.coldResMax - 0.5)
					or (bItem.lightningRes >= bItem.lightningResMax - 0.5 and aItem.lightningRes < aItem.lightningResMax - 0.5)
				local eleFurtherDrop = (bItem.fireRes < bItem.fireResMax - 0.5 and fireDrop >= 6)
					or (bItem.coldRes < bItem.coldResMax - 0.5 and coldDrop >= 6)
					or (bItem.lightningRes < bItem.lightningResMax - 0.5 and lightDrop >= 6)
				if eleUncap or eleFurtherDrop then
					anyResDropped = true
					broken = true
					brokenCode = brokenCode or "AUX_MINION_RES_UNCAP"
				end
				if bItem.tier == "critical" and bItem.chaosRes >= 0 and aItem.chaosRes < 0 then
					anyResDropped = true
					broken = true
					brokenCode = brokenCode or "AUX_MINION_CHAOS_RES_DROP"
				end
				if lifePct <= -18 or (ehpPct <= -25 and physPct <= -12) then
					broken = true
					brokenCode = brokenCode or "AUX_MINION_SURVIVAL_REGRESSION"
				end
				if lifePct < worstLifePct then worstLifePct = lifePct end
				if ehpPct < worstEhpPct then worstEhpPct = ehpPct end
				impacts[#impacts + 1] = {
					skillName = bItem.skillName,
					minionName = bItem.minionName,
					tier = bItem.tier,
					lifePct = tonumber(string.format("%.1f", lifePct)),
					ehpPct = tonumber(string.format("%.1f", ehpPct)),
					fireResDiff = aItem.fireRes - bItem.fireRes,
					coldResDiff = aItem.coldRes - bItem.coldRes,
					lightningResDiff = aItem.lightningRes - bItem.lightningRes,
					chaosResDiff = aItem.chaosRes - bItem.chaosRes,
					eleUncap = eleUncap or eleFurtherDrop,
				}
			end
		end

		if delta then
			delta.auxMinionImpacts = impacts
			delta.auxMinionWorstLifePct = tonumber(string.format("%.1f", worstLifePct))
			delta.auxMinionWorstEhpPct = tonumber(string.format("%.1f", worstEhpPct))
			delta.auxMinionResDropped = anyResDropped
		end
		return broken, brokenCode
	end

	function _minionSurv.isMinionHardConstraintBroken(before, after, opts)
		if not before or not after then return false, nil end
		if opts and opts.ignoreMinionSurvival then return false, nil end

		-- 1. Main permanent/critical minion survival guard (zero-cost from output.Minion)
		if before.minionSurvivalKnown == true and after.minionSurvivalKnown == true
			and before.minionSurvivalProtected == true and after.hasMinionInstability ~= true then
			local checks = {
				{ before.minionFireRes, before.minionFireResMax or 75, after.minionFireRes, after.minionFireResMax or 75 },
				{ before.minionColdRes, before.minionColdResMax or 75, after.minionColdRes, after.minionColdResMax or 75 },
				{ before.minionLightningRes, before.minionLightningResMax or 75, after.minionLightningRes, after.minionLightningResMax or 75 },
			}
			for _, c in ipairs(checks) do
				local bVal, bMax, aVal, aMax = num(c[1], 0), num(c[2], 75), num(c[3], 0), num(c[4], 75)
				if bVal >= bMax - 0.5 and aVal < aMax - 0.5 then
					return true, "MINION_RES_UNCAP"
				end
				if bVal < bMax - 0.5 and (bVal - aVal) >= 5 then
					return true, "MINION_RES_UNCAP"
				end
			end

			local bChaos = num(before.minionChaosRes, 0)
			local aChaos = num(after.minionChaosRes, 0)
			if before.minionSurvivalTier == "critical" and bChaos >= 0 and aChaos < 0 then
				return true, "MINION_CHAOS_RES_DROP"
			end
			if bChaos >= 0 and (bChaos - aChaos) >= 12 and aChaos < 20 then
				return true, "MINION_CHAOS_RES_DROP"
			end

			local bLife = num(before.minionLife, 0)
			local aLife = num(after.minionLife, 0)
			local lifePct = bLife > 0 and ((aLife - bLife) / bLife * 100) or 0
			local bEhp = num(before.minionEhp, 0)
			local aEhp = num(after.minionEhp, 0)
			local ehpPct = bEhp > 0 and ((aEhp - bEhp) / bEhp * 100) or 0
			local bPhys = num(before.minionPhysMaxHit, 0)
			local aPhys = num(after.minionPhysMaxHit, 0)
			local physPct = bPhys > 0 and ((aPhys - bPhys) / bPhys * 100) or 0

			local lifeLimit = before.minionSurvivalTier == "critical" and -12 or -15
			local ehpLimit = before.minionSurvivalTier == "critical" and -18 or -22
			local physLimit = before.minionSurvivalTier == "critical" and -8 or -10
			if lifePct <= lifeLimit or (ehpPct <= ehpLimit and physPct <= physLimit) then
				return true, "MINION_SURVIVAL_REGRESSION"
			end

			if not (opts and opts.ignoreSustain) then
				local bRegen = num(before.minionLifeRegen, 0)
				local aRegen = num(after.minionLifeRegen, 0)
				if bRegen >= 150 and bLife > 0 and (bRegen / bLife) >= 0.015 and aRegen < bRegen * 0.45 and (bRegen - aRegen) >= 120 then
					return true, "MINION_SUSTAIN_DROP"
				end
			end
		end

		-- 2. Auxiliary protected minions (when Top-K audit attached auxMinionSurvival)
		if type(before.auxMinionSurvival) == "table" and type(after.auxMinionSurvival) == "table" then
			local byKey = {}
			for _, a in ipairs(after.auxMinionSurvival) do byKey[a.key] = a end
			for _, bItem in ipairs(before.auxMinionSurvival) do
				local aItem = byKey[bItem.key]
				if aItem and bItem.known and aItem.known and bItem.protected then
					if (bItem.fireRes >= bItem.fireResMax - 0.5 and aItem.fireRes < aItem.fireResMax - 0.5)
						or (bItem.coldRes >= bItem.coldResMax - 0.5 and aItem.coldRes < aItem.coldResMax - 0.5)
						or (bItem.lightningRes >= bItem.lightningResMax - 0.5 and aItem.lightningRes < aItem.lightningResMax - 0.5)
						or (bItem.fireRes < bItem.fireResMax - 0.5 and (bItem.fireRes - aItem.fireRes) >= 6)
						or (bItem.coldRes < bItem.coldResMax - 0.5 and (bItem.coldRes - aItem.coldRes) >= 6)
						or (bItem.lightningRes < bItem.lightningResMax - 0.5 and (bItem.lightningRes - aItem.lightningRes) >= 6) then
						return true, "AUX_MINION_RES_UNCAP"
					end
					if bItem.tier == "critical" and bItem.chaosRes >= 0 and aItem.chaosRes < 0 then
						return true, "AUX_MINION_CHAOS_RES_DROP"
					end
					local lifePct = bItem.life > 0 and ((aItem.life - bItem.life) / bItem.life * 100) or 0
					local ehpPct = bItem.ehp > 0 and ((aItem.ehp - bItem.ehp) / bItem.ehp * 100) or 0
					local physPct = bItem.physMaxHit > 0 and ((aItem.physMaxHit - bItem.physMaxHit) / bItem.physMaxHit * 100) or 0
					if lifePct <= -18 or (ehpPct <= -25 and physPct <= -12) then
						return true, "AUX_MINION_SURVIVAL_REGRESSION"
					end
				end
			end
		end

		return false, nil
	end

	function _minionSurv.isSoftProtectedMinionDefenseNode(node, stats)
		if not node then return false end
		local dnLower = tostring(node.dn or ""):lower()
		if SOFT_PROTECTED_MINION_DEFENSE_NODES[dnLower] == true then
			return true
		end
		for _, line in ipairs(stats or {}) do
			local lower = tostring(line or ""):lower()
			if lower:find("minions", 1, true) then
				if lower:find("maximum life", 1, true)
					or lower:find("elemental resistance", 1, true)
					or lower:find("chaos resistance", 1, true)
					or lower:find("regenerate", 1, true)
					or lower:find("recover", 1, true)
					or lower:find("leech", 1, true)
					or lower:find("chance to block", 1, true)
					or lower:find("physical damage reduction", 1, true)
					or lower:find("cannot take damage", 1, true)
					or lower:find("extra maximum energy shield", 1, true) then
					return true
				end
			end
		end
		return false
	end

	_minionSurv.buildHasLiegeOfPrimordial = buildHasLiegeOfPrimordial
end

local SINGLE_ONLY_MINION_SKILLS = {
	["animate guardian"] = true,
	["summon reaper"] = true,
	["summon skitterbots"] = true,
	["herald of agony"] = true,
}

local function isSingleOnlyMinionSkill(skillName)
	if type(skillName) ~= "string" or skillName == "" then return false end
	local lower = skillName:lower():gsub("^vaal%s+", ""):gsub("^%s+", ""):gsub("%s+$", "")
	if SINGLE_ONLY_MINION_SKILLS[lower] then return true end
	if lower:match("^summon reaper of ") then return true end
	return false
end

local function resolveEffectiveMinionCount(output, buildObj, player, activeMinionLimit)
	local mainSkillObj = player and player.mainSkill or nil
	local mainGroupObj = buildObj and buildObj.skillsTab and buildObj.skillsTab.socketGroupList and buildObj.skillsTab.socketGroupList[buildObj.mainSocketGroup or 1] or nil
	if not mainSkillObj and mainGroupObj and type(mainGroupObj.displaySkillList) == "table" then
		local aIdx = tonumber(mainGroupObj.mainActiveSkill) or 1
		mainSkillObj = mainGroupObj.displaySkillList[aIdx] or mainGroupObj.displaySkillList[1]
	end
	local activeName = mainSkillObj and mainSkillObj.activeEffect and mainSkillObj.activeEffect.grantedEffect and mainSkillObj.activeEffect.grantedEffect.name or ""
	if isSingleOnlyMinionSkill(activeName) then
		return 1, activeMinionLimit
	end
	local limit = math.floor(num(activeMinionLimit, 0))
	if limit <= 0 and mainSkillObj and mainSkillObj.minion and mainSkillObj.minion.minionData and mainSkillObj.minion.minionData.limit then
		local limName = mainSkillObj.minion.minionData.limit
		local outLim = math.floor(num(output and output[limName], 0))
		if outLim > 0 then
			limit = outLim
		elseif mainSkillObj.skillModList then
			local baseLim = num(mainSkillObj.skillModList:Sum("BASE", mainSkillObj.skillCfg, limName), 0)
			local moreLim = num(mainSkillObj.skillModList:More(mainSkillObj.skillCfg, "ActiveMinionLimit"), 1)
			limit = math.floor(baseLim * moreLim)
		end
	end
	local gemCount = 1
	if mainSkillObj and mainSkillObj.activeEffect and mainSkillObj.activeEffect.srcInstance then
		local c = tonumber(mainSkillObj.activeEffect.srcInstance.count)
		if c and c > 1 then
			gemCount = math.floor(c)
		end
	end
	local effective = 1
	if gemCount > 1 then
		effective = (limit > 0 and limit < gemCount) and limit or gemCount
	elseif limit > 1 then
		effective = limit
	end
	return math.max(1, effective), math.max(0, limit)
end

-- Non-stacking / non-damage / already-totem-scaled totem skills verified against PoB Data/Skills/*.lua:
-- - Decoy / Rejuvenation / Devouring Totem: non-damage utility totems
-- - Searing Bond: burning beam DoT does not stack across totems
-- - Searing Bond of Detonation: Part 1 beam does not stack; Part 2 explosion already scales via PerStat:TotemsSummoned
-- - Explosive Arrow (Parts 1 & 2): explosiveArrowFunc in Data/Skills/act_dex.lua already multiplies fuseApplicationRate by activeTotems
local NON_STACKING_TOTEM_SKILLS = {
	["searing bond"] = true,
	["searing bond of detonation"] = true,
	["decoy totem"] = true,
	["rejuvenation totem"] = true,
	["vaal rejuvenation totem"] = true,
	["devouring totem"] = true,
	["witchhunter's pyre"] = true,
}

local function resolveMainSkillObject(buildObj, player)
	local mainSkillObj = player and player.mainSkill or nil
	if mainSkillObj then return mainSkillObj end
	local mainGroupObj = buildObj and buildObj.skillsTab and buildObj.skillsTab.socketGroupList and buildObj.skillsTab.socketGroupList[buildObj.mainSocketGroup or 1] or nil
	if mainGroupObj and type(mainGroupObj.displaySkillList) == "table" then
		local aIdx = tonumber(mainGroupObj.mainActiveSkill) or 1
		return mainGroupObj.displaySkillList[aIdx] or mainGroupObj.displaySkillList[1]
	end
	return nil
end

local function isExcludedTotemAutoScaleSkillName(nameLower, skillPart, isMinion)
	if isMinion == true then
		return true
	end
	if type(nameLower) ~= "string" or nameLower == "" then return true end
	if NON_STACKING_TOTEM_SKILLS[nameLower] then
		return true
	end
	-- Explosive Arrow Part 1 & Part 2 already factor activeTotems into fuse rate and explosion speed in PoB
	if nameLower == "explosive arrow" then
		local part = tonumber(skillPart) or 1
		if part ~= 3 then
			return true
		end
	end
	return false
end

local function isHiddenDurationScalingSkillPartName(nameLower, skillPart)
	if type(nameLower) ~= "string" or nameLower == "" then return false end
	local part = tonumber(skillPart) or 1
	-- Storm Burst: Part 1 ("1 Orb Tick") omits DurationMod; Parts 2 & 3 include it in preDamageFunc
	if nameLower == "storm burst" then
		return part == 1
	end
	-- Storm Burst of Repulsion: Part 1 ("1 Orb Tick") omits DurationMod; Part 2 includes it in preDamageFunc
	if nameLower == "storm burst of repulsion" then
		return part == 1
	end
	-- Seismic Trap & Lightning Spire Trap variants: Parts 1-3 omit averageActiveTraps (duration-scaled); Parts 4-6 include it
	if nameLower == "seismic trap"
		or nameLower == "lightning spire trap"
		or nameLower == "lightning spire trap of zapping"
		or nameLower == "lightning spire trap of overloading" then
		return part >= 1 and part <= 3
	end
	-- Ball Lightning of Orbiting: PoB Data/Skills/act_int.lua uses raw skillData.duration without DurationMod across ALL parts (1/2/3)
	if nameLower == "ball lightning of orbiting" then
		return true
	end
	-- Wintertide Brand: Part 2 ("Manual Stages") omits duration ramp; Part 1 includes it
	if nameLower == "wintertide brand" then
		return part == 2
	end
	-- Spark family: PoB computes single projectile hit only; Skill Effect Duration scales multi-hit bounces
	if nameLower == "spark"
		or nameLower == "vaal spark"
		or nameLower == "spark of the nova"
		or nameLower == "spark of unpredictability" then
		return true
	end
	return false
end

local function extractSkillMetaFromEnv(env)
	local p = env and env.player or nil
	local ms = p and p.mainSkill or nil
	local meta = {
		hasSkillMeta = false,
		skillNameLower = "",
		skillPart = 1,
		isAttack = false,
		isSpell = false,
		isMinion = false,
		isTotem = false,
		isTrap = false,
		isMine = false,
		dotCanStack = false,
		mainTotemLimit = 0,
		anyTotemLimit = 0,
	}
	if ms then
		local sf = ms.skillFlags
		local st = ms.skillTypes
		local ae = ms.activeEffect
		local ge = ae and ae.grantedEffect
		meta.skillNameLower = tostring((ge and ge.name) or ""):lower():gsub("^%s+", ""):gsub("%s+$", "")
		meta.skillPart = tonumber(ms.skillPart) or tonumber(ae and ae.srcInstance and ae.srcInstance.skillPart) or 1
		if (type(sf) == "table") or (type(st) == "table" and SkillType ~= nil) then
			meta.hasSkillMeta = true
			meta.isAttack = ((type(sf) == "table" and sf.attack == true)
				or (type(st) == "table" and SkillType and st[SkillType.Attack] == true)) == true
			meta.isSpell = ((type(sf) == "table" and sf.spell == true)
				or (type(st) == "table" and SkillType and st[SkillType.Spell] == true)) == true
			meta.isMinion = ((type(sf) == "table" and sf.minion == true)
				or (type(st) == "table" and SkillType and st[SkillType.Minion] == true)) == true
			meta.isTotem = ((type(sf) == "table" and sf.totem == true)
				or (type(st) == "table" and SkillType and st[SkillType.SummonsTotem] == true)) == true
			meta.isTrap = ((type(sf) == "table" and sf.trap == true)
				or (type(st) == "table" and SkillType and st[SkillType.Trapped] == true)) == true
			meta.isMine = ((type(sf) == "table" and sf.mine == true)
				or (type(st) == "table" and SkillType and st[SkillType.RemoteMined] == true)) == true
			meta.dotCanStack = (type(sf) == "table" and sf.DotCanStack == true) == true
		end
		if meta.isTotem then
			local outLim = num(p.output and p.output.ActiveTotemLimit, 0)
			if outLim <= 0 and ms.skillModList then
				outLim = num(ms.skillModList:Sum("BASE", ms.skillCfg, "ActiveTotemLimit", "ActiveBallistaLimit"), 0)
			end
			meta.mainTotemLimit = outLim
		end
	end
	local anyLim = meta.mainTotemLimit
	if anyLim <= 0 and p and type(p.activeSkillList) == "table" then
		for _, sk in ipairs(p.activeSkillList) do
			if sk and sk.skillModList and sk.skillFlags and sk.skillFlags.totem then
				local lim = num(sk.skillModList:Sum("BASE", sk.skillCfg, "ActiveTotemLimit", "ActiveBallistaLimit"), 0)
				if lim > anyLim then anyLim = lim end
			end
		end
	end
	if anyLim <= 0 and p and p.modDB then
		anyLim = num(p.modDB:Sum("BASE", nil, "ActiveTotemLimit", "ActiveBallistaLimit"), 0)
	end
	meta.anyTotemLimit = anyLim
	return meta
end

local function computeTotemScalingAndDurationMeta(output, buildObj, player, dotDpsCap, playerDps, combinedDps)
	local candMeta = output and output.__advisorSkillMeta or nil
	local isTotem = false
	local isMinion = false
	local dotCanStack = false
	local skillNameLower = ""
	local skillPart = 1
	local rawLimit = 0

	if type(candMeta) == "table" then
		-- Always prefer live candidate-env skill metadata stamped during calcs.perform(env)
		-- so swaps that add/remove Spell Totem (e.g. Soul Mantle) never inherit stale mainEnv flags!
		isTotem = candMeta.isTotem == true
		isMinion = candMeta.isMinion == true
		dotCanStack = candMeta.dotCanStack == true
		skillNameLower = candMeta.skillNameLower or ""
		skillPart = tonumber(candMeta.skillPart) or 1
		if isTotem then
			rawLimit = num(output and output.ActiveTotemLimit, num(candMeta.mainTotemLimit, 0))
		end
	else
		local mainSkillObj = resolveMainSkillObject(buildObj, player)
		local sf = mainSkillObj and mainSkillObj.skillFlags or nil
		local st = mainSkillObj and mainSkillObj.skillTypes or nil
		local ae = mainSkillObj and mainSkillObj.activeEffect or nil
		local ge = ae and ae.grantedEffect or nil
		isTotem = ((type(sf) == "table" and sf.totem == true)
			or (type(st) == "table" and SkillType and st[SkillType.SummonsTotem] == true)) == true
		isMinion = (type(sf) == "table" and sf.minion == true) == true
		dotCanStack = (type(sf) == "table" and sf.DotCanStack == true) == true
		skillNameLower = tostring((ge and ge.name) or ""):lower():gsub("^%s+", ""):gsub("%s+$", "")
		skillPart = tonumber(mainSkillObj and mainSkillObj.skillPart)
			or tonumber(ae and ae.srcInstance and ae.srcInstance.skillPart)
			or 1
		if isTotem then
			rawLimit = num(output and output.ActiveTotemLimit, 0)
			if rawLimit <= 0 and mainSkillObj and mainSkillObj.skillModList then
				rawLimit = num(mainSkillObj.skillModList:Sum("BASE", mainSkillObj.skillCfg, "ActiveTotemLimit", "ActiveBallistaLimit"), 0)
			end
		end
	end

	local count = math.floor(rawLimit)
	local durMod = num(output and output.DurationMod, 0)
	local durVal = num(output and output.Duration, 0)
	local durProtected = isHiddenDurationScalingSkillPartName(skillNameLower, skillPart)
	local res = {
		scaled = false,
		totemCount = 1,
		singleDps = playerDps,
		totalDps = playerDps,
		effectiveDotDps = num(output and output.TotalDotDPS, 0),
		hasNonStackingDot = false,
		isLinear = false,
		isTotem = isTotem,
		rawLimit = rawLimit,
		skillDurationMod = durMod,
		skillDuration = durVal,
		skillDurationProtected = durProtected,
	}
	if not isTotem or count <= 1 or playerDps <= 0 or isExcludedTotemAutoScaleSkillName(skillNameLower, skillPart, isMinion) then
		return res
	end

	-- Mirror PoB Modules/Calcs.lua calcFullDPS component stacking rules:
	-- Hit (TotalDPS), ImpaleDPS, TotalPoisonDPS, and DotCanStack TotalDot stack per totem;
	-- Non-stackable Ignite/Bleed/CorruptingBlood/Ground/Decay/non-stacking DoT remain 1x;
	-- Culling & Reservation multipliers apply to the combined total.
	local hitDps = num(output.TotalDPS, 0)
	local impaleDps = num(output.ImpaleDPS, 0)
	local totalDot = num(output.TotalDot, 0)
	local poisonDps = num(output.TotalPoisonDPS, 0)
	local igniteDps = num(output.TotalIgniteDPS, num(output.IgniteDPS, 0))
	local bleedDps = num(output.BleedDPS, 0)
	local cbDps = num(output.CorruptingBloodDPS, 0)
	local burnGround = math.max(num(output.BurningGroundDPS, 0), num(output.MirageBurningGroundDPS, 0))
	local causticGround = math.max(num(output.CausticGroundDPS, 0), num(output.MirageCausticGroundDPS, 0))
	local decayDps = num(output.DecayDPS, 0)
	local singleDotRaw = totalDot + poisonDps + causticGround + igniteDps + burnGround + bleedDps + cbDps + decayDps
	local singleDotCapped = math.min(singleDotRaw, dotDpsCap)
	local singleBaseNoCull = hitDps + impaleDps + singleDotCapped
	local tailMult = 1.0
	if singleBaseNoCull > 0 and combinedDps > 0 then
		local ratio = combinedDps / singleBaseNoCull
		if ratio >= 0.5 and ratio <= 5.0 then
			tailMult = ratio
		end
	end

	local scaledTotalDps = playerDps
	local scaledDotCapped = num(output.TotalDotDPS, 0)
	local hasNonStackingDot = false
	local isLinear = false
	if hitDps <= 0 and impaleDps <= 0 and singleDotRaw <= 0 and combinedDps > 0 then
		-- Edge case: showAverage hit totem skill with TotalDPS == 0 and CombinedDPS == AverageDamage
		scaledTotalDps = combinedDps * count
		scaledDotCapped = 0
		hasNonStackingDot = false
		isLinear = true
	else
		local scaledHit = (hitDps + impaleDps) * count
		local nonStackingDot = (not dotCanStack and totalDot or 0)
			+ causticGround
			+ igniteDps
			+ burnGround
			+ bleedDps
			+ cbDps
			+ decayDps
		local scaledDotRaw = (dotCanStack and (totalDot * count) or totalDot)
			+ (poisonDps * count)
			+ causticGround
			+ igniteDps
			+ burnGround
			+ bleedDps
			+ cbDps
			+ decayDps
		scaledDotCapped = math.min(scaledDotRaw, dotDpsCap)
		scaledTotalDps = (scaledHit + scaledDotCapped) * tailMult
		hasNonStackingDot = (nonStackingDot > 0)
		isLinear = (not hasNonStackingDot) and (scaledDotRaw <= dotDpsCap)
	end

	if scaledTotalDps > playerDps + 1e-6 then
		res.scaled = true
		res.totemCount = count
		res.singleDps = playerDps
		res.totalDps = scaledTotalDps
		res.effectiveDotDps = scaledDotCapped
		res.hasNonStackingDot = hasNonStackingDot
		res.isLinear = isLinear
	end
	return res
end

local function extractMainSkillParts(buildObj, mainGroupObj, mainActiveSkill)
	local activeSk = nil
	if mainGroupObj and type(mainGroupObj.displaySkillList) == "table" then
		activeSk = mainGroupObj.displaySkillList[mainActiveSkill] or mainGroupObj.displaySkillList[1]
	end
	if not activeSk then
		local player = buildObj and buildObj.calcsTab and buildObj.calcsTab.mainEnv and buildObj.calcsTab.mainEnv.player or nil
		activeSk = player and player.mainSkill or nil
	end
	local ae = activeSk and activeSk.activeEffect or nil
	local ge = ae and ae.grantedEffect or nil
	local rawParts = ge and ge.parts or nil
	if type(rawParts) ~= "table" or #rawParts <= 1 then
		return nil, "", {}
	end
	local partsList = {}
	for i, p in ipairs(rawParts) do
		partsList[#partsList + 1] = {
			index = i,
			name = tostring((type(p) == "table" and p.name) or ("Part " .. tostring(i))),
		}
	end
	local rawCurPart = tonumber(activeSk.skillPart) or tonumber(ae.srcInstance and ae.srcInstance.skillPart) or 1
	local curPart = (rawCurPart >= 1 and rawCurPart <= #partsList) and math.floor(rawCurPart) or 1
	local curPartName = (partsList[curPart] and partsList[curPart].name) or tostring(activeSk.skillPartName or "")
	return curPart, curPartName, partsList
end

local function applyMainSkillPartToBuild(b, mainSkillPart)
	local pIdx = tonumber(mainSkillPart)
	if not pIdx or pIdx < 1 or pIdx ~= math.floor(pIdx) then return false end
	local grp = b and b.skillsTab and b.skillsTab.socketGroupList and b.skillsTab.socketGroupList[b.mainSocketGroup or 1]
	if not grp then return false end
	local dList = grp.displaySkillList
	if type(dList) ~= "table" or #dList == 0 then return false end
	local aIdx = tonumber(grp.mainActiveSkill) or 1
	local activeSk = dList[aIdx] or dList[1]
	local ae = activeSk and activeSk.activeEffect
	local ge = ae and ae.grantedEffect
	local rawParts = ge and ge.parts
	if type(rawParts) ~= "table" or #rawParts <= 1 or not ae.srcInstance then
		return false
	end
	-- Strictly reject out-of-bounds skillPart values (e.g. 999) instead of clamping to the last part,
	-- which would silently switch e.g. Storm Burst to Part 2 and bypass duration protection.
	if pIdx > #rawParts then
		return false
	end
	if ae.srcInstance.skillPart ~= pIdx or ae.srcInstance.skillPartCalcs ~= pIdx then
		ae.srcInstance.skillPart = pIdx
		ae.srcInstance.skillPartCalcs = pIdx
		return true
	end
	return false
end

local function countIncludedFullDpsGroups(buildObj)
	local count = 0
	if not buildObj or not buildObj.skillsTab or type(buildObj.skillsTab.socketGroupList) ~= "table" then
		return 0
	end
	for _, group in ipairs(buildObj.skillsTab.socketGroupList) do
		local isSynthetic = type(group.label) == "string" and group.label:match("^Advisor ") ~= nil
		if not isSynthetic and group.enabled ~= false and group.slotEnabled ~= false and group.includeInFullDPS == true then
			count = count + 1
		end
	end
	return count
end

local function serializeSkillDpsList(output, primaryDps)
	local list = {}
	if not output or type(output.SkillDPS) ~= "table" then
		return list
	end
	local denom = num(primaryDps, 0)
	if denom <= 0 then
		for _, entry in ipairs(output.SkillDPS) do
			if type(entry) == "table" then
				denom = denom + num(entry.dps, 0) * math.max(1, num(entry.count, 1))
			end
		end
	end
	for _, entry in ipairs(output.SkillDPS) do
		if type(entry) == "table" and type(entry.name) == "string" and entry.name ~= "" then
			local cnt = math.max(1, num(entry.count, 1))
			local single = num(entry.dps, 0)
			local total = single * cnt
			if total > 0 then
				list[#list + 1] = {
					name = entry.name,
					dps = total,
					singleDps = single,
					count = cnt,
					sharePct = denom > 0 and tonumber(string.format("%.1f", (total / denom) * 100)) or 0,
					source = entry.source or "",
				}
			end
		end
	end
	return list
end

local function isSupportUtilityTriggeredSkill(skillObj)
	if not skillObj then return true end
	local ge = skillObj.activeEffect and skillObj.activeEffect.grantedEffect
	local nameLower = tostring((ge and ge.name) or ""):lower()
	local st = skillObj.skillTypes
	if st and SkillType then
		if st[SkillType.Curse] or st[SkillType.Hex] or st[SkillType.Mark]
			or st[SkillType.Guard] or st[SkillType.Aura] or st[SkillType.Herald]
			or st[SkillType.Banner] or st[SkillType.Warcry] or st[SkillType.Offering] then
			return true
		end
	end
	if nameLower == "steelskin" or nameLower == "molten shell" or nameLower == "immortal call"
		or nameLower == "arcane cloak" or nameLower == "frost shield" or nameLower == "bone armour"
		or nameLower == "blood rage" or nameLower == "withering step" or nameLower == "phase run"
		or nameLower == "convocation" or nameLower == "portal" or nameLower == "enduring cry"
		or nameLower == "assassin's mark" or nameLower == "sniper's mark" or nameLower == "poacher's mark"
		or nameLower == "warlord's mark" or nameLower == "alchemist's mark"
		or nameLower:match("offering$") then
		return true
	end
	-- Exclude utility trigger supports: CWDT, Automation, Call to Arms, Hextouch, Mark on Hit, Curse on Hit
	local trigGe = skillObj.triggeredBy and skillObj.triggeredBy.grantedEffect
	local trigNameLower = tostring((trigGe and trigGe.name) or ""):lower()
	if trigNameLower:find("cast when damage taken", 1, true)
		or trigNameLower:find("automation", 1, true)
		or trigNameLower:find("call to arms", 1, true)
		or trigNameLower:find("hextouch", 1, true)
		or trigNameLower:find("mark on hit", 1, true)
		or trigNameLower:find("curse on hit", 1, true)
		or trigNameLower:find("autoexertion", 1, true)
		or trigNameLower:find("arcanist brand", 1, true) then
		return true
	end
	local sg = skillObj.socketGroup
	if sg and type(sg.gemList) == "table" then
		for _, g in ipairs(sg.gemList) do
			if g.enabled ~= false then
				local gn = tostring(g.nameSpec or (g.gemData and g.gemData.name) or ""):lower()
				if gn:find("cast when damage taken", 1, true)
					or gn:find("automation", 1, true)
					or gn:find("call to arms", 1, true)
					or gn:find("hextouch", 1, true)
					or gn:find("mark on hit", 1, true)
					or gn:find("curse on hit", 1, true)
					or gn:find("autoexertion", 1, true) then
					return true
				end
			end
		end
	end
	return false
end

local function extractTriggerProfileForEnv(buildObj, output, player, breakdown)
	if not output or not player or not player.mainSkill then
		return { isApplicable = false }
	end
	local mainSkill = player.mainSkill
	local isTriggered = (mainSkill.skillFlags and mainSkill.skillFlags.triggered == true)
		or (mainSkill.triggeredBy ~= nil)
		or (mainSkill.skillData and mainSkill.skillData.triggered == true)
	if not isTriggered then
		return { isApplicable = false }
	end
	if isSupportUtilityTriggeredSkill(mainSkill) then
		return { isApplicable = false }
	end

	local skillDps = math.max(
		num(output.CombinedDPS, 0),
		num(output.TotalDPS, 0),
		num(output.TotalDotDPS, 0)
	)
	if skillDps <= 0 then
		return { isApplicable = false }
	end

	local triggerRateCap = num(output.TriggerRateCap, 0)
	local skillTriggerRate = num(output.SkillTriggerRate, num(output.SkillTriggerRate_used, 0))
	local effectiveSourceRate = num(output.EffectiveSourceRate, 0)
	if triggerRateCap <= 0 or triggerRateCap >= 1000 then
		return { isApplicable = false }
	end

	local serverTickRate = num(buildObj and buildObj.data and buildObj.data.misc and buildObj.data.misc.ServerTickRate, 30.3030303)
	local serverTickTime = num(buildObj and buildObj.data and buildObj.data.misc and buildObj.data.misc.ServerTickTime, 0.033)
	local sml = mainSkill.skillModList
	local scfg = mainSkill.skillCfg
	local icdr = 1
	local addedCooldown = 0
	local cooldownOverride = nil
	if sml then
		local incCdr = num(sml:Sum("INC", scfg, "CooldownRecovery"), 0)
		local moreCdr = num(sml:More(scfg, "CooldownRecovery"), 1)
		icdr = math.max(0.01, (1 + incCdr / 100) * moreCdr)
		addedCooldown = num(sml:Sum("BASE", scfg, "CooldownRecovery"), 0)
		cooldownOverride = sml:Override(scfg, "CooldownRecovery")
	end
	local cdrPct = math.floor((icdr - 1) * 100 + 0.5)

	local triggerCD = 0
	if mainSkill.triggeredBy and mainSkill.triggeredBy.grantedEffect and mainSkill.triggeredBy.grantedEffect.levels then
		local lvlTbl = mainSkill.triggeredBy.grantedEffect.levels[mainSkill.triggeredBy.level]
		if lvlTbl and lvlTbl.cooldown then
			triggerCD = num(lvlTbl.cooldown, 0)
		end
	end
	local triggeredCD = num(mainSkill.skillData and mainSkill.skillData.cooldown, 0)
	local addsCastTime = num(output.addsCastTime, 0)
	local baseCooldown = cooldownOverride and num(cooldownOverride, 0)
		or math.max(triggerCD + addsCastTime, triggeredCD + addedCooldown)
	local ignoresTickRate = (mainSkill.skillData and mainSkill.skillData.ignoresTickRate == true)
		or (mainSkill.triggeredBy and mainSkill.triggeredBy.ignoresTickRate == true)

	local actionCooldownAdjusted = cooldownOverride and num(cooldownOverride, 0) or (baseCooldown > 0 and (baseCooldown / icdr) or (1 / triggerRateCap))
	local actionCooldownTickRounded = 1 / triggerRateCap
	local currentTicks = math.max(1, math.floor(actionCooldownTickRounded * serverTickRate + 0.5))

	-- Exact server-tick formula aligned with PoB CalcTriggers.lua:685-696 (avoids PoB's %d truncation of 3.99999 -> 3)
	local extraCdrNeeded = nil
	local nextTriggerRateCap = 0
	if not cooldownOverride and not ignoresTickRate and baseCooldown > 0 and currentTicks > 1 then
		local nextTicks = currentTicks - 1
		local nextTickDuration = nextTicks / serverTickRate
		nextTriggerRateCap = 1 / nextTickDuration
		local requiredIcdr = baseCooldown / nextTickDuration
		local reqPct = math.ceil((requiredIcdr - 1) * 100 - 1e-6)
		-- Verify floating-point rounding actually reaches <= nextTicks
		while reqPct < 500 and math.ceil((baseCooldown / (1 + reqPct / 100)) * serverTickRate - 1e-6) > nextTicks do
			reqPct = reqPct + 1
		end
		local diff = reqPct - cdrPct
		if diff > 0 then
			extraCdrNeeded = diff
		end
	end

	-- Fallback to PoB's own CalcTriggers breakdown if formula could not determine it
	if extraCdrNeeded == nil and breakdown and type(breakdown.TriggerRateCap) == "table" then
		for _, line in ipairs(breakdown.TriggerRateCap) do
			if type(line) == "string" then
				local parsed = line:match("extra ICDR of (%d+)%% would reach next breakpoint")
				if parsed then
					extraCdrNeeded = tonumber(parsed)
					break
				end
			end
		end
	end

	-- Determine trigger chance & multi-spell / trigger-bots multipliers so we never false-positive overspeed
	local triggerChanceRatio = 1.0
	local simSpellCount = 1
	if breakdown then
		if type(breakdown.SkillTriggerRate) == "table" then
			for _, line in ipairs(breakdown.SkillTriggerRate) do
				if type(line) == "string" then
					local pct = line:match("= ([%d%.]+)%% %^8%(Effective chance to trigger%)")
					if pct then
						triggerChanceRatio = math.max(0.01, math.min(1.0, (tonumber(pct) or 100) / 100))
						break
					end
				end
			end
		end
		if type(breakdown.SimData) == "table" and type(breakdown.SimData.rowList) == "table" and #breakdown.SimData.rowList > 1 then
			simSpellCount = #breakdown.SimData.rowList
		end
	end
	local haveTriggerBots = (player.modDB and player.modDB:Flag(nil, "HaveTriggerBots") == true)
		and (mainSkill.skillTypes and SkillType and mainSkill.skillTypes[SkillType.Spell] == true)
	local effectiveActualRate = skillTriggerRate
	if haveTriggerBots then
		effectiveActualRate = effectiveActualRate / 2
	end
	if simSpellCount > 1 then
		effectiveActualRate = effectiveActualRate * simSpellCount
	end

	-- Overspeed misalignment check: source rate exceeds trigger cap AND actual trigger rate suffers frame-skip drop
	local isGlobalTrigger = mainSkill.skillFlags and mainSkill.skillFlags.globalTrigger == true
	local expectedNoOverspeedRate = math.min(triggerRateCap, effectiveSourceRate * triggerChanceRatio)
	local isOverspeed = (not isGlobalTrigger)
		and (not ignoresTickRate)
		and (effectiveSourceRate > triggerRateCap * 1.015)
		and (effectiveActualRate > 0)
		and (effectiveActualRate < triggerRateCap * 0.92)
		and (effectiveActualRate < expectedNoOverspeedRate * 0.94)

	-- Calculate how much extra CDR is needed to absorb current effectiveSourceRate without reducing attack speed
	local overspeedExtraCdrNeeded = nil
	if isOverspeed and not cooldownOverride and baseCooldown > 0 and effectiveSourceRate > 0 then
		local targetTicks = math.max(1, math.floor(serverTickRate / effectiveSourceRate))
		if targetTicks < currentTicks then
			local targetDur = targetTicks / serverTickRate
			local reqIcdr = baseCooldown / targetDur
			local reqPct = math.ceil((reqIcdr - 1) * 100 - 1e-6)
			while reqPct < 500 and math.ceil((baseCooldown / (1 + reqPct / 100)) * serverTickRate - 1e-6) > targetTicks do
				reqPct = reqPct + 1
			end
			if reqPct > cdrPct then
				overspeedExtraCdrNeeded = reqPct - cdrPct
			end
		end
	end

	local ge = mainSkill.activeEffect and mainSkill.activeEffect.grantedEffect
	local skillName = (ge and ge.name) or ""
	local trigGe = mainSkill.triggeredBy and mainSkill.triggeredBy.grantedEffect
	local triggerSourceName = (trigGe and trigGe.name) or (mainSkill.infoMessage or "")
	local targetMaxSourceRate = math.max(0.01, math.floor((triggerRateCap - 0.01) * 100) / 100)

	return {
		isApplicable = true,
		skillName = skillName,
		triggerSourceName = triggerSourceName,
		triggerRateCap = triggerRateCap,
		skillTriggerRate = skillTriggerRate,
		effectiveActualRate = effectiveActualRate,
		effectiveSourceRate = effectiveSourceRate,
		triggerChanceRatio = triggerChanceRatio,
		simSpellCount = simSpellCount,
		haveTriggerBots = haveTriggerBots == true,
		baseCooldown = baseCooldown,
		skillCooldown = num(output.SkillCooldown, actionCooldownTickRounded),
		actionCooldownAdjusted = actionCooldownAdjusted,
		actionCooldownTickRounded = actionCooldownTickRounded,
		icdr = icdr,
		cdrPct = cdrPct,
		serverTickRate = serverTickRate,
		serverTickTime = serverTickTime,
		currentTicks = currentTicks,
		extraCdrNeeded = extraCdrNeeded,
		nextTriggerRateCap = nextTriggerRateCap,
		isOverspeed = isOverspeed == true,
		targetMaxSourceRate = targetMaxSourceRate,
		overspeedExtraCdrNeeded = overspeedExtraCdrNeeded,
	}
end

-- ---------------------------------------------------------------------------
-- Mercenary (3.30 Luminary Carry & Support) Calculation Engine
-- ---------------------------------------------------------------------------
local activeMercenaryCarryCtx = nil
local isEvaluatingMercenaryBuild = false

local function detectLuminaryNodesInEnv(env, buildObj)
	local flags = {
		nobleBlood = false,
		oathOfFealty = false,
		goldenGlory = false,
		bestowedKnighthood = false,
		legendaryArms = false,
		loyalBodyguard = false,
		mercDamageSmallCount = 0,
		mercLifeSmallCount = 0,
		mercenaryDamageSmallCount = 0,
		mercenaryLifeSmallCount = 0,
	}
	local alloc = (env and env.spec and env.spec.allocNodes) or (buildObj and buildObj.spec and buildObj.spec.allocNodes)
	if type(alloc) ~= "table" then return flags end
	for _, node in pairs(alloc) do
		if type(node) == "table" then
			local dn = tostring(node.dn or ""):lower()
			if dn == "noble blood" then
				flags.nobleBlood = true
			elseif dn == "oath of fealty" then
				flags.oathOfFealty = true
			elseif dn == "golden glory" then
				flags.goldenGlory = true
			elseif dn == "bestowed knighthood" then
				flags.bestowedKnighthood = true
			elseif dn == "legendary arms" then
				flags.legendaryArms = true
			elseif dn == "loyal bodyguard" then
				flags.loyalBodyguard = true
			elseif dn:find("mercenary damage", 1, true) then
				flags.mercDamageSmallCount = flags.mercDamageSmallCount + 1
			elseif dn:find("mercenary life", 1, true) then
				flags.mercLifeSmallCount = flags.mercLifeSmallCount + 1
			elseif type(node.sd) == "table" then
				for _, line in ipairs(node.sd) do
					local ll = tostring(line or ""):lower()
					if ll:find("your mercenary and their minions deal 15% increased damage", 1, true) then
						flags.mercDamageSmallCount = flags.mercDamageSmallCount + 1
						break
					elseif ll:find("your mercenary and their minions have 15% increased maximum life", 1, true) then
						flags.mercLifeSmallCount = flags.mercLifeSmallCount + 1
						break
					elseif ll:find("light radius also apply to effect of", 1, true) then
						flags.goldenGlory = true
					elseif ll:find("50% increased effect of non-curse auras", 1, true) then
						flags.bestowedKnighthood = true
					elseif ll:find("8% more damage for", 1, true) and ll:find("mercenary", 1, true) then
						flags.legendaryArms = true
					elseif ll:find("taken from your mercenary's life before you", 1, true) then
						flags.loyalBodyguard = true
					end
				end
			end
		end
	end
	flags.mercenaryDamageSmallCount = flags.mercDamageSmallCount
	flags.mercenaryLifeSmallCount = flags.mercLifeSmallCount
	return flags
end

local function sumModListVal(modList, modName, modType, flagsReq, cfg)
	if not modList or not modList.Sum then return 0 end
	local ok, v = pcall(function()
		return modList:Sum(modType or "BASE", cfg, modName)
	end)
	return ok and num(v, 0) or 0
end

local function extractPlayerSupportStateFromEnv(env, buildObj, mercCfg)
	local state = {
		life = 0,
		lightRadiusInc = 0,
		auraEffectInc = 0,
		curseEffectInc = 0,
		linkEffectMult = 1.0,
		hasFlameLink = false,
		hasDestructiveLink = false,
		flameLinkMin = 0,
		flameLinkMax = 0,
		destructiveLinkCritChance = 0,
		destructiveLinkCritMulti = 0,
		fireFlatAtkMin = 0,
		fireFlatAtkMax = 0,
		fireFlatSpellMin = 0,
		fireFlatSpellMax = 0,
		coldFlatAtkMin = 0,
		coldFlatAtkMax = 0,
		coldFlatSpellMin = 0,
		coldFlatSpellMax = 0,
		lightFlatAtkMin = 0,
		lightFlatAtkMax = 0,
		lightFlatSpellMin = 0,
		lightFlatSpellMax = 0,
		physAsExtraColdPct = 0,
		moreColdPct = 0,
		moreSpellLightningPct = 0,
		moreSpellPct = 0,
		moreDotPct = 0,
		attackSpeedPct = 0,
		castSpeedPct = 0,
		accuracyFlat = 0,
		critChanceInc = 0,
		critMultiBase = 0,
		enemyFireRes = 0,
		enemyColdRes = 0,
		enemyLightRes = 0,
		enemyChaosRes = 0,
		enemyDamageTakenInc = 0,
		enemyPhysTakenInc = 0,
		enemyProjTakenInc = 0,
		mercIncDmg = 0,
		mercMoreDmgPct = 0,
		luminary = detectLuminaryNodesInEnv(env, buildObj),
	}
	if not env or not env.player then return state end
	local player = env.player
	local out = player.output or {}
	local modDB = player.modDB
	local enemyDB = env.enemy and env.enemy.modDB or nil

	state.life = num(out.Life, 0)
	if modDB then
		state.lightRadiusInc = num(modDB:Sum("INC", nil, "LightRadius"), 0)
		state.auraEffectInc = num(modDB:Sum("INC", nil, "AuraEffect"), 0)
		state.curseEffectInc = num(modDB:Sum("INC", nil, "CurseEffect"), 0)
	else
		state.lightRadiusInc = num(out.LightRadiusInc, 0)
	end

	local lum = state.luminary
	local mercAuraBonusInc = lum.bestowedKnighthood and 50 or 0
	local goldenGloryLinkInc = lum.goldenGlory and (state.lightRadiusInc * 0.5) or 0
	state.mercIncDmg = (lum.mercDamageSmallCount or 0) * 15
	local uniqueCount = mercCfg and num(mercCfg.uniqueItemCount, 0) or 0
	if lum.legendaryArms and uniqueCount > 0 then
		state.mercMoreDmgPct = uniqueCount * 8
	end

	-- Inspect active player skills for Links, Offensive Auras, and Curses
	local activeList = player.activeSkillList or {}
	local bestAuraSeen = {}
	for _, sk in ipairs(activeList) do
		local ge = sk and sk.activeEffect and sk.activeEffect.grantedEffect
		local sMod = sk and sk.skillModList
		local sCfg = sk and sk.skillCfg
		if ge and sMod and sk.socketGroup and sk.socketGroup.enabled ~= false and sk.socketGroup.slotEnabled ~= false then
			local gName = tostring(ge.name or "")
			local gLower = gName:lower()
			local isAdvisorSynth = type(sk.socketGroup.label) == "string" and sk.socketGroup.label:match("^Advisor ") ~= nil

			if not isAdvisorSynth and type(sk.buffList) == "table" then
				for _, buff in ipairs(sk.buffList) do
					if buff and buff.type == "Link" and type(buff.modList) == "table" then
						local linkInc = num(sMod:Sum("INC", sCfg, "LinkEffect", "BuffEffect"), 0) + goldenGloryLinkInc
						local linkMore = num(sMod:More(sCfg, "LinkEffect", "BuffEffect"), 1)
						local linkMult = math.max(0.1, (1 + linkInc / 100) * linkMore)
						state.linkEffectMult = math.max(state.linkEffectMult, linkMult)

						if gLower == "flame link" then
							state.hasFlameLink = true
							local baseMin = 0
							local baseMax = 0
							local lifePct = 3
							for _, mod in ipairs(buff.modList) do
								if mod and mod.type == "BASE" and (mod.name == "FireMin" or mod.name == "FireMax") then
									local isPercentLife = false
									for _, tag in ipairs(mod) do
										if type(tag) == "table" and tag.type == "PercentStat" and tag.stat == "Life" then
											isPercentLife = true
											lifePct = num(mod.value, 3)
											break
										end
									end
									if not isPercentLife then
										if mod.name == "FireMin" then baseMin = baseMin + num(mod.value, 0)
										elseif mod.name == "FireMax" then baseMax = baseMax + num(mod.value, 0) end
									end
								end
							end
							local fromLife = state.life * (lifePct / 100)
							local totalMin = (baseMin + fromLife) * linkMult
							local totalMax = (baseMax + fromLife) * linkMult
							if totalMax > state.flameLinkMax then
								state.flameLinkMin = totalMin
								state.flameLinkMax = totalMax
							end
						elseif gLower == "destructive link" then
							state.hasDestructiveLink = true
							local baseCritMult = 0
							for _, mod in ipairs(buff.modList) do
								if mod and mod.name == "CritMultiplier" and mod.type == "BASE" then
									baseCritMult = baseCritMult + num(mod.value, 0)
								end
							end
							state.destructiveLinkCritMulti = math.max(state.destructiveLinkCritMulti, baseCritMult * linkMult)
							-- Player MainHand weapon crit chance (used to override merc weapon base crit)
							local wCrit = 0
							if player.weaponData1 and num(player.weaponData1.CritChance, 0) > 0 then
								local baseW = num(player.weaponData1.CritChance, 5)
								local mhCrit = out.MainHand and num(out.MainHand.CritChance, 0) or 0
								if mhCrit <= 0 and modDB then
									local critInc = num(modDB:Sum("INC", { flags = ModFlag.Attack }, "CritChance"), 0)
									local critBase = num(modDB:Sum("BASE", { flags = ModFlag.Attack }, "CritChance"), 0)
									mhCrit = math.min(100, (baseW + critBase) * (1 + critInc / 100))
								end
								wCrit = math.max(baseW, mhCrit)
							end
							state.destructiveLinkCritChance = math.max(state.destructiveLinkCritChance, wCrit)
						end
					elseif buff and (buff.type == "Aura" or (buff.type == "Buff" and buff.applyAllies)) and type(buff.modList) == "table" then
						-- Check if aura affects allies (including Generosity-linked auras!)
						local auraInc = num(sMod:Sum("INC", sCfg, "AuraEffect", "BuffEffect"), 0) + mercAuraBonusInc
						local auraMore = num(sMod:More(sCfg, "AuraEffect", "BuffEffect"), 1)
						local auraMult = math.max(0.1, (1 + auraInc / 100) * auraMore)
						local auraKey = gLower:gsub("^vaal%s+", "")
						local prevMult = bestAuraSeen[auraKey] or 0
						if auraMult >= prevMult then
							bestAuraSeen[auraKey] = auraMult
							for _, mod in ipairs(buff.modList) do
								if mod and mod.value then
									local val = num(mod.value, 0) * auraMult
									local flags = tonumber(mod.flags) or 0
									local isAtk = bit.band(flags, ModFlag.Attack or 1) ~= 0
									local isSpl = bit.band(flags, ModFlag.Spell or 2) ~= 0
									local bothDmg = (not isAtk and not isSpl)
									if mod.type == "BASE" then
										if mod.name == "FireMin" then
											if isAtk or bothDmg then state.fireFlatAtkMin = state.fireFlatAtkMin + val end
											if isSpl or bothDmg then state.fireFlatSpellMin = state.fireFlatSpellMin + val end
										elseif mod.name == "FireMax" then
											if isAtk or bothDmg then state.fireFlatAtkMax = state.fireFlatAtkMax + val end
											if isSpl or bothDmg then state.fireFlatSpellMax = state.fireFlatSpellMax + val end
										elseif mod.name == "ColdMin" then
											if isAtk or bothDmg then state.coldFlatAtkMin = state.coldFlatAtkMin + val end
											if isSpl or bothDmg then state.coldFlatSpellMin = state.coldFlatSpellMin + val end
										elseif mod.name == "ColdMax" then
											if isAtk or bothDmg then state.coldFlatAtkMax = state.coldFlatAtkMax + val end
											if isSpl or bothDmg then state.coldFlatSpellMax = state.coldFlatSpellMax + val end
										elseif mod.name == "LightningMin" then
											if isAtk or bothDmg then state.lightFlatAtkMin = state.lightFlatAtkMin + val end
											if isSpl or bothDmg then state.lightFlatSpellMin = state.lightFlatSpellMin + val end
										elseif mod.name == "LightningMax" then
											if isAtk or bothDmg then state.lightFlatAtkMax = state.lightFlatAtkMax + val end
											if isSpl or bothDmg then state.lightFlatSpellMax = state.lightFlatSpellMax + val end
										elseif mod.name == "Accuracy" then
											state.accuracyFlat = state.accuracyFlat + val
										elseif mod.name == "PhysicalDamageGainAsCold" then
											state.physAsExtraColdPct = state.physAsExtraColdPct + val
										end
									elseif mod.type == "INC" then
										if mod.name == "Speed" then
											state.attackSpeedPct = state.attackSpeedPct + val
											state.castSpeedPct = state.castSpeedPct + val
										elseif mod.name == "CritChance" then
											state.critChanceInc = state.critChanceInc + val
										end
									elseif mod.type == "MORE" then
										if mod.name == "ColdDamage" then
											state.moreColdPct = state.moreColdPct + val
										elseif mod.name == "LightningDamage" and isSpl then
											state.moreSpellLightningPct = state.moreSpellLightningPct + val
										elseif mod.name == "Damage" and isSpl then
											state.moreSpellPct = state.moreSpellPct + val
										elseif mod.name == "Damage" and (gLower == "malevolence") then
											state.moreDotPct = state.moreDotPct + val
										end
									end
								end
							end
						end
					end
				end
			end
		end
	end

	-- Enemy debuffs applied by player (curses, exposure, shock, withered, ash, intimidate, unnerve, marks)
	if enemyDB then
		local baseFire = num(enemyDB:Sum("BASE", nil, "FireResist"), 0)
		local baseCold = num(enemyDB:Sum("BASE", nil, "ColdResist"), 0)
		local baseLight = num(enemyDB:Sum("BASE", nil, "LightningResist"), 0)
		local baseChaos = num(enemyDB:Sum("BASE", nil, "ChaosResist"), 0)
		-- Only count negative debuffs (enemy base boss resists are already on the mercenary's own enemyDB)
		local eFireBase = num(env.configInput and env.configInput.enemyFireResist, 0)
		local eColdBase = num(env.configInput and env.configInput.enemyColdResist, 0)
		local eLightBase = num(env.configInput and env.configInput.enemyLightningResist, 0)
		local eChaosBase = num(env.configInput and env.configInput.enemyChaosResist, 0)
		-- Compare against PoB's baseline pinnacle/normal resists by summing only non-Base sources
		local function sumDebuffResist(statName)
			local total = 0
			local list = enemyDB.mods and enemyDB.mods[statName]
			if type(list) == "table" then
				for _, mod in ipairs(list) do
					if mod and mod.type == "BASE" and mod.source ~= "Base" and mod.source ~= "Config" then
						local v = num(mod.value, 0)
						if v < 0 then total = total + v end
					end
				end
			end
			return total
		end
		state.enemyFireRes = sumDebuffResist("FireResist")
		state.enemyColdRes = sumDebuffResist("ColdResist")
		state.enemyLightRes = sumDebuffResist("LightningResist")
		state.enemyChaosRes = sumDebuffResist("ChaosResist")
		-- Also capture general ElementalResist debuffs (Elemental Weakness / Scorch)
		local eleDebuff = sumDebuffResist("ElementalResist")
		state.enemyFireRes = state.enemyFireRes + eleDebuff
		state.enemyColdRes = state.enemyColdRes + eleDebuff
		state.enemyLightRes = state.enemyLightRes + eleDebuff

		local takenInc = num(enemyDB:Sum("INC", nil, "DamageTaken"), 0)
		local projTakenInc = num(enemyDB:Sum("INC", nil, "ProjectileDamageTaken"), 0)
		state.enemyDamageTakenInc = math.max(0, takenInc)
		state.enemyProjTakenInc = math.max(0, projTakenInc)
	end

	-- Combine Flame Link added fire into total flat fire
	if state.hasFlameLink and state.flameLinkMax > 0 then
		state.fireFlatAtkMin = state.fireFlatAtkMin + state.flameLinkMin
		state.fireFlatAtkMax = state.fireFlatAtkMax + state.flameLinkMax
		state.fireFlatSpellMin = state.fireFlatSpellMin + state.flameLinkMin
		state.fireFlatSpellMax = state.fireFlatSpellMax + state.flameLinkMax
	end

	return state
end

local function buildPlayerSupportModLines(st)
	local lines = {}
	if not st then return lines end
	if st.fireFlatAtkMax >= 1 then
		lines[#lines + 1] = string.format("Adds %d to %d Fire Damage to Attacks", math.floor(st.fireFlatAtkMin), math.floor(st.fireFlatAtkMax))
	end
	if st.fireFlatSpellMax >= 1 then
		lines[#lines + 1] = string.format("Adds %d to %d Fire Damage to Spells", math.floor(st.fireFlatSpellMin), math.floor(st.fireFlatSpellMax))
	end
	if st.coldFlatAtkMax >= 1 then
		lines[#lines + 1] = string.format("Adds %d to %d Cold Damage to Attacks", math.floor(st.coldFlatAtkMin), math.floor(st.coldFlatAtkMax))
	end
	if st.coldFlatSpellMax >= 1 then
		lines[#lines + 1] = string.format("Adds %d to %d Cold Damage to Spells", math.floor(st.coldFlatSpellMin), math.floor(st.coldFlatSpellMax))
	end
	if st.lightFlatAtkMax >= 1 then
		lines[#lines + 1] = string.format("Adds %d to %d Lightning Damage to Attacks", math.floor(st.lightFlatAtkMin), math.floor(st.lightFlatAtkMax))
	end
	if st.lightFlatSpellMax >= 1 then
		lines[#lines + 1] = string.format("Adds %d to %d Lightning Damage to Spells", math.floor(st.lightFlatSpellMin), math.floor(st.lightFlatSpellMax))
	end
	if st.physAsExtraColdPct >= 1 then
		lines[#lines + 1] = string.format("Gain %d%% of Physical Damage as Extra Cold Damage", math.floor(st.physAsExtraColdPct))
	end
	if st.moreColdPct >= 1 then
		lines[#lines + 1] = string.format("%d%% more Cold Damage", math.floor(st.moreColdPct))
	end
	if st.moreSpellLightningPct >= 1 then
		lines[#lines + 1] = string.format("%d%% more Spell Lightning Damage", math.floor(st.moreSpellLightningPct))
	end
	if st.moreSpellPct >= 1 then
		lines[#lines + 1] = string.format("%d%% more Spell Damage", math.floor(st.moreSpellPct))
	end
	if st.moreDotPct >= 1 then
		lines[#lines + 1] = string.format("%d%% more Damage over Time", math.floor(st.moreDotPct))
	end
	if st.attackSpeedPct >= 1 then
		lines[#lines + 1] = string.format("%d%% increased Attack Speed", math.floor(st.attackSpeedPct))
	end
	if st.castSpeedPct >= 1 then
		lines[#lines + 1] = string.format("%d%% increased Cast Speed", math.floor(st.castSpeedPct))
	end
	if st.accuracyFlat >= 10 then
		lines[#lines + 1] = string.format("+%d to Accuracy Rating", math.floor(st.accuracyFlat))
	end
	if st.critChanceInc >= 1 then
		lines[#lines + 1] = string.format("%d%% increased Global Critical Strike Chance", math.floor(st.critChanceInc))
	end
	if st.destructiveLinkCritMulti >= 1 then
		lines[#lines + 1] = string.format("+%d%% to Global Critical Strike Multiplier", math.floor(st.destructiveLinkCritMulti))
	end
	if st.hasDestructiveLink and st.destructiveLinkCritChance > 8 then
		-- Approximate Destructive Link crit override as added base critical strike chance above typical 6% weapon base
		local extraBaseCrit = math.max(0, math.min(25, st.destructiveLinkCritChance - 6))
		if extraBaseCrit >= 0.5 then
			lines[#lines + 1] = string.format("+%.2f%% to Critical Strike Chance", extraBaseCrit)
		end
	end
	if st.enemyFireRes <= -1 then
		lines[#lines + 1] = string.format("Nearby Enemies have %d%% to Fire Resistance", math.floor(st.enemyFireRes))
	end
	if st.enemyColdRes <= -1 then
		lines[#lines + 1] = string.format("Nearby Enemies have %d%% to Cold Resistance", math.floor(st.enemyColdRes))
	end
	if st.enemyLightRes <= -1 then
		lines[#lines + 1] = string.format("Nearby Enemies have %d%% to Lightning Resistance", math.floor(st.enemyLightRes))
	end
	if st.enemyChaosRes <= -1 then
		lines[#lines + 1] = string.format("Nearby Enemies have %d%% to Chaos Resistance", math.floor(st.enemyChaosRes))
	end
	if st.enemyDamageTakenInc >= 1 then
		lines[#lines + 1] = string.format("Enemies take %d%% increased Damage", math.floor(st.enemyDamageTakenInc))
	end
	if st.enemyProjTakenInc >= 1 then
		lines[#lines + 1] = string.format("Enemies take %d%% increased Projectile Damage", math.floor(st.enemyProjTakenInc))
	end
	if st.mercIncDmg >= 1 then
		lines[#lines + 1] = string.format("%d%% increased Damage", math.floor(st.mercIncDmg))
	end
	if st.mercMoreDmgPct >= 1 then
		lines[#lines + 1] = string.format("%d%% more Damage", math.floor(st.mercMoreDmgPct))
	end
	return lines
end

local function evaluateMercenaryCarryDps(carryCtx, curState)
	if not carryCtx or not carryCtx.mercBaseDps or carryCtx.mercBaseDps <= 0 then
		return 0, carryCtx and carryCtx.mercBaseHitChance or 100
	end
	if not curState or not carryCtx.baseSupportState then
		return carryCtx.mercBaseDps, carryCtx.mercBaseHitChance or 100
	end
	local base = carryCtx.baseSupportState
	local sens = carryCtx.sensitivities or {}
	local dps = carryCtx.mercBaseDps

	local function avgFlat(minV, maxV) return (num(minV, 0) + num(maxV, 0)) * 0.5 end
	local isSpell = carryCtx.mercIsSpell == true

	local dFire = isSpell
		and (avgFlat(curState.fireFlatSpellMin, curState.fireFlatSpellMax) - avgFlat(base.fireFlatSpellMin, base.fireFlatSpellMax))
		or (avgFlat(curState.fireFlatAtkMin, curState.fireFlatAtkMax) - avgFlat(base.fireFlatAtkMin, base.fireFlatAtkMax))
	local dCold = isSpell
		and (avgFlat(curState.coldFlatSpellMin, curState.coldFlatSpellMax) - avgFlat(base.coldFlatSpellMin, base.coldFlatSpellMax))
		or (avgFlat(curState.coldFlatAtkMin, curState.coldFlatAtkMax) - avgFlat(base.coldFlatAtkMin, base.coldFlatAtkMax))
	local dLight = isSpell
		and (avgFlat(curState.lightFlatSpellMin, curState.lightFlatSpellMax) - avgFlat(base.lightFlatSpellMin, base.lightFlatSpellMax))
		or (avgFlat(curState.lightFlatAtkMin, curState.lightFlatAtkMax) - avgFlat(base.lightFlatAtkMin, base.lightFlatAtkMax))

	-- Additive flat damage deltas
	dps = dps + dFire * num(sens.perFireFlat, 0)
	dps = dps + dCold * num(sens.perColdFlat, 0)
	dps = dps + dLight * num(sens.perLightFlat, 0)

	-- Speed, Crit, Accuracy, Enemy Res, Enemy Taken, Inc/More multiplicative deltas
	local mult = 1.0
	local dSpeed = (isSpell and (curState.castSpeedPct - base.castSpeedPct) or (curState.attackSpeedPct - base.attackSpeedPct))
	if math.abs(dSpeed) > 0.01 then
		mult = mult * math.max(0.2, 1 + dSpeed * num(sens.pctPerSpeed, 0))
	end
	local dAcc = curState.accuracyFlat - base.accuracyFlat
	if math.abs(dAcc) > 1 and num(sens.pctPerAcc, 0) > 0 then
		mult = mult * math.max(0.5, 1 + dAcc * num(sens.pctPerAcc, 0))
	end
	local dCritInc = curState.critChanceInc - base.critChanceInc
	if math.abs(dCritInc) > 0.01 then
		mult = mult * math.max(0.5, 1 + dCritInc * num(sens.pctPerCritInc, 0))
	end
	local dBaseCrit = curState.destructiveLinkCritChance - base.destructiveLinkCritChance
	if math.abs(dBaseCrit) > 0.01 then
		mult = mult * math.max(0.5, 1 + dBaseCrit * num(sens.pctPerBaseCrit, 0))
	end
	local dCritMulti = curState.destructiveLinkCritMulti - base.destructiveLinkCritMulti
	if math.abs(dCritMulti) > 0.01 then
		mult = mult * math.max(0.5, 1 + dCritMulti * num(sens.pctPerCritMulti, 0))
	end
	local dFireRes = base.enemyFireRes - curState.enemyFireRes -- positive when enemy fire res lowered further
	if math.abs(dFireRes) > 0.01 then
		mult = mult * math.max(0.2, 1 + dFireRes * num(sens.pctPerFireResPen, 0))
	end
	local dColdRes = base.enemyColdRes - curState.enemyColdRes
	if math.abs(dColdRes) > 0.01 then
		mult = mult * math.max(0.2, 1 + dColdRes * num(sens.pctPerColdResPen, 0))
	end
	local dLightRes = base.enemyLightRes - curState.enemyLightRes
	if math.abs(dLightRes) > 0.01 then
		mult = mult * math.max(0.2, 1 + dLightRes * num(sens.pctPerLightResPen, 0))
	end
	local dChaosRes = base.enemyChaosRes - curState.enemyChaosRes
	if math.abs(dChaosRes) > 0.01 then
		mult = mult * math.max(0.2, 1 + dChaosRes * num(sens.pctPerChaosResPen, 0))
	end
	local dTaken = (curState.enemyDamageTakenInc + curState.enemyProjTakenInc) - (base.enemyDamageTakenInc + base.enemyProjTakenInc)
	if math.abs(dTaken) > 0.01 then
		mult = mult * math.max(0.2, 1 + dTaken * num(sens.pctPerEnemyTaken, 0))
	end
	local dInc = curState.mercIncDmg - base.mercIncDmg
	if math.abs(dInc) > 0.01 then
		mult = mult * math.max(0.2, 1 + dInc * num(sens.pctPerIncDmg, 0))
	end
	local dMoreRatio = (1 + num(curState.mercMoreDmgPct, 0) / 100) / math.max(0.1, 1 + num(base.mercMoreDmgPct, 0) / 100)
	local dSpellMore = (1 + num(curState.moreSpellPct, 0) / 100) / math.max(0.1, 1 + num(base.moreSpellPct, 0) / 100)
	local dSpellLightMore = (1 + num(curState.moreSpellLightningPct, 0) / 100) / math.max(0.1, 1 + num(base.moreSpellLightningPct, 0) / 100)
	local dColdMore = (1 + num(curState.moreColdPct, 0) / 100) / math.max(0.1, 1 + num(base.moreColdPct, 0) / 100)
	mult = mult * dMoreRatio
	if isSpell then
		mult = mult * dSpellMore * dSpellLightMore
	end
	if math.abs(dColdMore - 1) > 0.0001 and num(sens.pctPerColdResPen, 0) > 0.001 then
		mult = mult * dColdMore
	end

	local finalDps = math.max(0, dps * mult)
	local hitChance = carryCtx.mercBaseHitChance or 100
	if not isSpell and dAcc ~= 0 and hitChance < 100 then
		hitChance = math.max(50, math.min(100, hitChance + dAcc * 0.005))
	end
	return finalDps, hitChance
end

local function installMercenaryPerformHook(b)
	if not b or not b.calcsTab or not b.calcsTab.calcs then return end
	local calcsMod = b.calcsTab.calcs
	if calcsMod.__advisorMercPerformWrapped then return end
	local origPerform = calcsMod.perform
	if type(origPerform) ~= "function" then return end
	calcsMod.__advisorMercPerformWrapped = true
	calcsMod.perform = function(env, ...)
		local res = origPerform(env, ...)
		local isFullDpsPass = (select(1, ...) == true)
		if env and env.player and env.player.output then
			if not isFullDpsPass then
				local okMeta, meta = pcall(extractSkillMetaFromEnv, env)
				if okMeta and meta then
					env.player.output.__advisorSkillMeta = meta
				end
			end
			if not isEvaluatingMercenaryBuild and activeMercenaryCarryCtx then
				local okSt, st = pcall(extractPlayerSupportStateFromEnv, env, env.build, activeMercenaryCarryCtx.cfg)
				if okSt and st then
					env.player.output.__mercSupportState = st
				end
			end
		end
		return res
	end
end

local function extractMetrics(output, buildObj, ctx)
	output = output or {}
	local player = buildObj and buildObj.calcsTab and buildObj.calcsTab.mainEnv and buildObj.calcsTab.mainEnv.player or nil
	local fullDps = num(output.FullDPS, 0)
	local fullDotDps = num(output.FullDotDPS, 0)
	local combinedDps = num(output.CombinedDPS, 0)
	local totalDps = num(output.TotalDPS, 0)
	local totalDotDps = num(output.TotalDotDPS, 0)
	local minionCombined = output.Minion and num(output.Minion.CombinedDPS, num(output.Minion.TotalDPS, 0)) or 0
	local minionDotDps = output.Minion and num(output.Minion.TotalDotDPS, num(output.Minion.TotalDot, 0)) or 0
	local rawMinionLimit = num(output.ActiveMinionLimit, 0)
	local minionCount, minionLimit = resolveEffectiveMinionCount(output, buildObj, player, rawMinionLimit)
	local minionTotalDps = minionCombined * minionCount
	local spectreLimit = num(output.ActiveSpectreLimit, 0)
	local configuredSpectreCount = (buildObj and type(buildObj.spectreList) == "table") and #buildObj.spectreList or 0
	local playerDps = combinedDps > 0 and combinedDps or (totalDps + totalDotDps)
	local playerRawDps = playerDps
	local fullDpsGroupCount = countIncludedFullDpsGroups(buildObj)
	local dotDpsCap = num(buildObj and buildObj.data and buildObj.data.misc and buildObj.data.misc.DotDpsCap, 35791394.1)
	local totemScale = computeTotemScalingAndDurationMeta(output, buildObj, player, dotDpsCap, playerDps, combinedDps)
	local activeDpsField = "CombinedDPS"
	local primaryDps = playerDps
	if fullDps > 0 then
		activeDpsField = "FullDPS"
		primaryDps = fullDps
	elseif minionTotalDps > playerDps then
		activeDpsField = "MinionDPS"
		primaryDps = minionTotalDps
	elseif totemScale.scaled then
		activeDpsField = "TotemDPS"
		primaryDps = totemScale.totalDps
	end

	-- Mercenary Carry override: when a carry mercenary is configured, compute real-time mercenary DPS
	-- driven by the player's current auras, links (Flame Link / Destructive Link), light radius, curses, and Luminary ascendancy.
	local mercenaryDps = 0
	local mercenaryHitChance = nil
	local mercenaryIsAttackSkill = nil
	local mercenaryCritChance = nil
	local mercenaryCritMultiplier = nil
	local mercenarySpeed = nil
	local mercenarySkillName = nil
	local mercenaryName = nil
	local mercenaryRole = nil
	local mercenarySupportSummary = nil
	local lightRadiusInc = num(output.LightRadiusInc, 0)
	local auraEffectInc = 0
	local linkEffectMult = 1.0

	if not isEvaluatingMercenaryBuild and activeMercenaryCarryCtx then
		local supportState = output.__mercSupportState
		if not supportState and buildObj and buildObj.calcsTab and buildObj.calcsTab.mainEnv then
			local okSt, st = pcall(extractPlayerSupportStateFromEnv, buildObj.calcsTab.mainEnv, buildObj, activeMercenaryCarryCtx.cfg)
			if okSt and st then supportState = st end
		end
		if supportState then
			lightRadiusInc = num(supportState.lightRadiusInc, lightRadiusInc)
			auraEffectInc = num(supportState.auraEffectInc, 0)
			linkEffectMult = num(supportState.linkEffectMult, 1.0)
			local mDps, mHit = evaluateMercenaryCarryDps(activeMercenaryCarryCtx, supportState)
			mercenaryDps = mDps
			mercenaryHitChance = mHit
			mercenaryIsAttackSkill = (activeMercenaryCarryCtx.mercIsSpell ~= true)
			mercenaryCritChance = activeMercenaryCarryCtx.mercBaseCritChance
			mercenaryCritMultiplier = activeMercenaryCarryCtx.mercBaseCritMulti
			mercenarySpeed = activeMercenaryCarryCtx.mercBaseSpeed
			mercenarySkillName = activeMercenaryCarryCtx.mercSkillName
			mercenaryName = activeMercenaryCarryCtx.cfg and activeMercenaryCarryCtx.cfg.name or nil
			mercenaryRole = "carry"
			mercenarySupportSummary = {
				flameLinkFlatAvg = supportState.hasFlameLink and math.floor((supportState.flameLinkMin + supportState.flameLinkMax) * 0.5) or 0,
				destructiveLinkCritChance = supportState.hasDestructiveLink and tonumber(string.format("%.1f", supportState.destructiveLinkCritChance)) or 0,
				destructiveLinkCritMulti = supportState.hasDestructiveLink and math.floor(supportState.destructiveLinkCritMulti) or 0,
				linkEffectPct = math.floor((supportState.linkEffectMult - 1) * 100 + 0.5),
				lightRadiusInc = math.floor(supportState.lightRadiusInc + 0.5),
				auraEffectInc = math.floor(supportState.auraEffectInc + 0.5),
				mercMoreDmgPct = math.floor(supportState.mercMoreDmgPct + 0.5),
				mercIncDmg = math.floor(supportState.mercIncDmg + 0.5),
			}
			if mercenaryDps > primaryDps or primaryDps < 50000 then
				activeDpsField = "MercenaryDPS"
				primaryDps = mercenaryDps
			end
		end
	elseif player and player.modDB then
		lightRadiusInc = num(player.modDB:Sum("INC", nil, "LightRadius"), lightRadiusInc)
		auraEffectInc = num(player.modDB:Sum("INC", nil, "AuraEffect"), 0)
	end
	local isFullDpsMode = (activeDpsField == "FullDPS" and fullDps > 0)
	local effectiveDotDps = totalDotDps
	if activeDpsField == "FullDPS" and fullDotDps > 0 then
		effectiveDotDps = fullDotDps
	elseif activeDpsField == "MinionDPS" and minionDotDps > 0 then
		effectiveDotDps = math.min(minionDotDps * minionCount, dotDpsCap)
	elseif activeDpsField == "TotemDPS" and totemScale.effectiveDotDps > 0 then
		effectiveDotDps = totemScale.effectiveDotDps
	end
	local dotComponentSum = num(output.TotalDot, 0)
		+ num(output.TotalPoisonDPS, 0)
		+ math.max(num(output.CausticGroundDPS, 0), num(output.MirageCausticGroundDPS, 0))
		+ num(output.TotalIgniteDPS, num(output.IgniteDPS, 0))
		+ math.max(num(output.BurningGroundDPS, 0), num(output.MirageBurningGroundDPS, 0))
		+ num(output.BleedDPS, 0)
		+ num(output.CorruptingBloodDPS, 0)
		+ num(output.DecayDPS, 0)
	local poisonUncappedEst = 0
	if num(output.PoisonDPS, 0) > 0 and num(output.PoisonStacks, 0) > 0 then
		poisonUncappedEst = num(output.PoisonDPS, 0) * num(output.PoisonStacks, 0)
	end
	local uncappedDotDps = math.max(effectiveDotDps, dotComponentSum, poisonUncappedEst)
	local dotCapRatio = dotDpsCap > 0 and (effectiveDotDps / dotDpsCap) or 0
	local isDotCapped = (dotDpsCap > 0) and (
		(effectiveDotDps >= dotDpsCap * 0.999)
		or (output.showTotalDotDPS == true and effectiveDotDps >= dotDpsCap * 0.98)
		or (uncappedDotDps > dotDpsCap * 1.001)
	)
	local ehp = num(output.TotalEHP, 0)
	if ehp == math.huge or ehp > 1e12 then
		ehp = num(output.Life, 0) + num(output.EnergyShield, 0)
	end

	local isMainOutput = (buildObj and buildObj.calcsTab and output == buildObj.calcsTab.mainOutput) == true
	local isBaselineOutput = isMainOutput or (ctx ~= nil and ctx.isBaseline == true)
	local mainSkillManaCost = 0
	local triggerRate = num(output.SkillTriggerRate_used, num(output.SkillTriggerRate, num(output.TriggerRateCap, 0)))
	local triggerProfile = nil
	if isMainOutput then
		local calcsBreakdown = buildObj and buildObj.calcsTab and buildObj.calcsTab.calcsEnv and buildObj.calcsTab.calcsEnv.player and buildObj.calcsTab.calcsEnv.player.breakdown or nil
		local calcsOut = (buildObj and buildObj.calcsTab and buildObj.calcsTab.calcsOutput) or output
		local calcsPlayer = (buildObj and buildObj.calcsTab and buildObj.calcsTab.calcsEnv and buildObj.calcsTab.calcsEnv.player) or player
		triggerProfile = extractTriggerProfileForEnv(buildObj, calcsOut, calcsPlayer, calcsBreakdown)
		if (not triggerProfile or not triggerProfile.isApplicable) and player and player ~= calcsPlayer then
			triggerProfile = extractTriggerProfileForEnv(buildObj, output, player, calcsBreakdown)
		end
	end
	local skillDpsList = isMainOutput and serializeSkillDpsList(output, primaryDps) or nil
	local manaEfficiency = 0

	local curseLimit = num(output.EnemyCurseLimit, 0)
	local totemLimit = num(output.ActiveTotemLimit, 0)
	if totemLimit <= 0 and type(output.__advisorSkillMeta) == "table" then
		totemLimit = num(output.__advisorSkillMeta.anyTotemLimit, 0)
	end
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
			if player.modDB:Flag(nil, "CurseLimitIsMaximumPowerCharges") then
				curseLimit = num(output.PowerChargesMax, num(player.modDB:Sum("BASE", nil, "PowerChargesMax"), 3))
			else
				curseLimit = num(player.modDB:Sum("BASE", nil, "EnemyCurseLimit"), 0)
			end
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

	local mainEnv = buildObj and buildObj.calcsTab and buildObj.calcsTab.mainEnv or nil
	local overrideState = nil
	if ctx and type(ctx.overrideState) == "table" then
		overrideState = ctx.overrideState
	elseif ctx and ctx.overrideForDefense and not isBaselineOutput then
		overrideState = evalOverrideMechanicState(buildObj, ctx.overrideForDefense, nil)
	end

	local allocatedKeystones, ksSet, removedSet, addedSet = buildKeystoneState(
		buildObj,
		ctx,
		mainEnv,
		isBaselineOutput and true or "inherit"
	)
	if overrideState and type(overrideState.allocatedKeystones) == "table" and type(overrideState.ksSet) == "table" then
		allocatedKeystones = overrideState.allocatedKeystones
		ksSet = overrideState.ksSet
	end

	-- Adjust off-skill limits when evaluating speculative node add/remove overrides
	if ctx and not isBaselineOutput then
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
	if overrideState and overrideState.chaosInoculation ~= nil then
		chaosInoculation = overrideState.chaosInoculation == true
	elseif isBaselineOutput then
		if output.ChaosInoculation ~= nil then
			chaosInoculation = output.ChaosInoculation == true
		elseif mainModDB and mainModDB:Flag(nil, "ChaosInoculation") == true then
			chaosInoculation = true
		elseif ksSet["Chaos Inoculation"] == true then
			chaosInoculation = true
		elseif output.ChaosMaximumHitTaken == math.huge and lifeVal == 1 then
			chaosInoculation = true
		end
	else
		-- Speculative calcFunc state: NEVER fall through to stale pre-swap mainModDB!
		-- ModDBClass:FlagInternal returns nil when unset, so output.ChaosInoculation == nil
		-- after unequipping a CI-granting unique (e.g. Skin of the Lords) means NOT CI.
		chaosInoculation = (output.ChaosInoculation == true)
			or (ksSet["Chaos Inoculation"] == true)
			or (output.ChaosMaximumHitTaken == math.huge and lifeVal == 1)
	end

	local mindOverMatterPct = nil
	if output.sharedMindOverMatter ~= nil then
		mindOverMatterPct = math.max(0, math.min(100, num(output.sharedMindOverMatter, 0)))
	elseif output.DamageTakenFromManaBeforeLife ~= nil then
		mindOverMatterPct = math.max(0, math.min(100, num(output.DamageTakenFromManaBeforeLife, 0)))
	elseif isBaselineOutput and mainModDB then
		mindOverMatterPct = math.max(0, math.min(100, num(mainModDB:Sum("BASE", nil, "DamageTakenFromManaBeforeLife"), 0)))
	end
	local mindOverMatterKnown = (mindOverMatterPct ~= nil)
	local mindOverMatter = false
	if mindOverMatterPct ~= nil then
		mindOverMatter = mindOverMatterPct > 0
	elseif ksSet["Mind Over Matter"] == true then
		mindOverMatter = true
		mindOverMatterPct = 40
	end

	-- Authoritative main-skill classification (nil when unknown; never fabricate!)
	local isAttackSkill = nil
	local isSpellSkill = nil
	local isMinionSkill = nil
	local isTotemSkill = nil
	local isTrapSkill = nil
	local isMineSkill = nil
	local mainSkillIsProxy = nil
	local mainSkillForClass = player and player.mainSkill or nil
	if activeDpsField == "MinionDPS" then
		isMinionSkill = true
		isAttackSkill = false
		isSpellSkill = false
		isTotemSkill = false
		isTrapSkill = false
		isMineSkill = false
		mainSkillIsProxy = false
	elseif type(output.__advisorSkillMeta) == "table" and output.__advisorSkillMeta.hasSkillMeta then
		local cm = output.__advisorSkillMeta
		isAttackSkill = cm.isAttack == true
		isSpellSkill = cm.isSpell == true
		isMinionSkill = cm.isMinion == true
		isTotemSkill = cm.isTotem == true
		isTrapSkill = cm.isTrap == true
		isMineSkill = cm.isMine == true
		mainSkillIsProxy = (isTotemSkill or isTrapSkill or isMineSkill) == true
	elseif mainSkillForClass then
		local sf = mainSkillForClass.skillFlags
		local st = mainSkillForClass.skillTypes
		local hasSkillMeta = (type(sf) == "table") or (type(st) == "table" and SkillType ~= nil)
		if hasSkillMeta then
			local atkFlag = (type(sf) == "table" and sf.attack == true)
				or (type(st) == "table" and SkillType and st[SkillType.Attack] == true)
			local splFlag = (type(sf) == "table" and sf.spell == true)
				or (type(st) == "table" and SkillType and st[SkillType.Spell] == true)
			local minFlag = (type(sf) == "table" and sf.minion == true)
				or (type(st) == "table" and SkillType and st[SkillType.Minion] == true)
			local totFlag = (type(sf) == "table" and sf.totem == true)
				or (type(st) == "table" and SkillType and st[SkillType.SummonsTotem] == true)
			local trpFlag = (type(sf) == "table" and sf.trap == true)
				or (type(st) == "table" and SkillType and st[SkillType.Trapped] == true)
			local mineFlag = (type(sf) == "table" and sf.mine == true)
				or (type(st) == "table" and SkillType and st[SkillType.RemoteMined] == true)
			isAttackSkill = atkFlag == true
			isSpellSkill = splFlag == true
			isMinionSkill = minFlag == true
			isTotemSkill = totFlag == true
			isTrapSkill = trpFlag == true
			isMineSkill = mineFlag == true
			mainSkillIsProxy = (isTotemSkill or isTrapSkill or isMineSkill) == true
		end
	end
	local isDotPrimary = (effectiveDotDps > 0) and (primaryDps <= 0 or (effectiveDotDps / math.max(1, primaryDps)) >= 0.45)
	local hitChanceKnown = (output.HitChance ~= nil)
	-- Authoritative "Hits can't be Evaded" status (only inspect mainEnv when isBaselineOutput is true to avoid stale before-swap state!)
	local cannotBeEvaded = nil
	if isAttackSkill == true then
		if isBaselineOutput and mainSkillForClass then
			local sml = mainSkillForClass.skillModList
			local sd = mainSkillForClass.skillData
			local edb = buildObj and buildObj.calcsTab and buildObj.calcsTab.mainEnv and buildObj.calcsTab.mainEnv.enemyDB or nil
			local globalCannot = (sd and sd.cannotBeEvaded == true)
				or (edb and edb:Flag(nil, "CannotEvade") == true)
			if globalCannot then
				cannotBeEvaded = true
			elseif sml then
				local w1 = mainSkillForClass.weapon1Cfg
				local w2 = mainSkillForClass.weapon2Cfg
				if w1 and w2 then
					cannotBeEvaded = (sml:Flag(w1, "CannotBeEvaded") == true) and (sml:Flag(w2, "CannotBeEvaded") == true)
				elseif w1 then
					cannotBeEvaded = (sml:Flag(w1, "CannotBeEvaded") == true)
				elseif w2 then
					cannotBeEvaded = (sml:Flag(w2, "CannotBeEvaded") == true)
				else
					cannotBeEvaded = (sml:Flag(mainSkillForClass.skillCfg, "CannotBeEvaded") == true)
				end
			end
		elseif hitChanceKnown and num(output.HitChance, 100) < 99.5 then
			cannotBeEvaded = false
		end
	end
	local manaUnreservedKnown = (output.ManaUnreserved ~= nil)
	local netLifeRegenKnown = (output.NetLifeRegen ~= nil or output.LifeRegenRecovery ~= nil or output.LifeRegen ~= nil)
	local netEsRegenKnown = (output.NetEnergyShieldRegen ~= nil or output.EnergyShieldRegenRecovery ~= nil or output.EnergyShieldRegen ~= nil)

	local eldritchBattery = false
	if overrideState and overrideState.eldritchBattery ~= nil then
		eldritchBattery = overrideState.eldritchBattery == true
	elseif output.EnergyShieldProtectsMana ~= nil then
		eldritchBattery = output.EnergyShieldProtectsMana == true
	elseif output.ManaCostPayablePool ~= nil and esVal > 1 then
		eldritchBattery = (num(output.ManaCostPayablePool, 0) > manaUnreserved + 1)
	elseif isBaselineOutput then
		eldritchBattery = (mainModDB ~= nil and mainModDB:Flag(nil, "EnergyShieldProtectsMana") == true)
			or (ksSet["Eldritch Battery"] == true)
	else
		eldritchBattery = (ksSet["Eldritch Battery"] == true)
	end

	local bloodMagic = false
	if overrideState and overrideState.bloodMagic ~= nil then
		bloodMagic = overrideState.bloodMagic == true
	elseif isBaselineOutput then
		bloodMagic = _mech.modDBHasBloodMagic(mainModDB, manaVal)
			or (ksSet["Blood Magic"] == true)
			or (manaVal <= 0 and lifeVal > 1)
	else
		bloodMagic = (ksSet["Blood Magic"] == true)
			or (manaVal <= 0 and lifeVal > 1)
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
	elseif overrideState and overrideState.defenseMechanics ~= nil then
		defenseMechanics = overrideState.defenseMechanics
	elseif isBaselineOutput or (ctx and ctx.fullDefenseMechanics == true) then
		defenseMechanics = extractDefenseMechanics(player, output, ksSet, chaosInoculation)
	else
		defenseMechanics = compactDefenseMechanics(extractDefenseMechanics(player, output, ksSet, chaosInoculation))
	end

	local maxResistCap = (buildObj and buildObj.data and buildObj.data.misc and buildObj.data.misc.MaxResistCap) or 90
	local fireResMax = resolveResistMax("Fire", output, mainModDB, maxResistCap, isBaselineOutput)
	local coldResMax = resolveResistMax("Cold", output, mainModDB, maxResistCap, isBaselineOutput)
	local lightningResMax = resolveResistMax("Lightning", output, mainModDB, maxResistCap, isBaselineOutput)
	local chaosResMax = resolveResistMax("Chaos", output, mainModDB, maxResistCap, isBaselineOutput)
	if chaosInoculation then
		chaosResMax = math.max(100, chaosResMax)
	end

	local lifeRegenVal = num(output.LifeRegenRecovery, num(output.LifeRegen, 0))
	local netLifeRegenVal = output.NetLifeRegen ~= nil and num(output.NetLifeRegen, lifeRegenVal) or lifeRegenVal
	local esRegenVal = num(output.EnergyShieldRegenRecovery, num(output.EnergyShieldRegen, 0))
	local netEsRegenVal = output.NetEnergyShieldRegen ~= nil and num(output.NetEnergyShieldRegen, esRegenVal) or esRegenVal
	local manaRegenVal = num(output.ManaRegenRecovery, num(output.ManaRegen, 0))
	local netManaRegenVal = output.NetManaRegen ~= nil and num(output.NetManaRegen, manaRegenVal) or manaRegenVal
	local lifeDegenVal = num(output.LifeDegen, 0)
	local esDegenVal = num(output.EnergyShieldDegen, 0)
	local totalBuildDegenVal = num(output.TotalBuildDegen, 0)
	local lifeLeechRateVal = num(output.LifeLeechGainRate, num(output.LifeLeechRate, 0))
	local esLeechRateVal = num(output.EnergyShieldLeechGainRate, num(output.EnergyShieldLeechRate, 0))
	local manaLeechRateVal = num(output.ManaLeechGainRate, num(output.ManaLeechRate, 0))

	local freezeAvoidChance = num(output.FreezeAvoidChance, 0)
	local minimumActionSpeed = 0
	local freezeImmune = false
	local actionSpeedCannotBeSlowed = false
	local corruptedBloodImmune = (output.CorruptedBloodImmunity == true)
	if isBaselineOutput then
		if mainModDB then
			minimumActionSpeed = num(mainModDB:Max(nil, "MinimumActionSpeed"), 0)
			actionSpeedCannotBeSlowed = (minimumActionSpeed >= 100)
			corruptedBloodImmune = corruptedBloodImmune or (mainModDB:Flag(nil, "CorruptedBloodImmune") == true)
			freezeImmune = (mainModDB:Flag(nil, "FreezeImmune") == true)
				or (mainModDB:Flag(nil, "ElementalAilmentImmune") == true)
				or (mainModDB:Flag(nil, "UnaffectedByFreeze") == true)
				or actionSpeedCannotBeSlowed
		end
		if freezeAvoidChance >= 100 then
			freezeImmune = true
		elseif output.SelfFreezeDuration ~= nil and num(output.SelfFreezeDuration, 100) <= 0 then
			freezeImmune = true
		elseif output.SelfFreezeEffect ~= nil and num(output.SelfFreezeEffect, 100) <= 0 then
			freezeImmune = true
		end
	end

	local offOut = (activeDpsField == "MinionDPS" and type(output.Minion) == "table" and output.Minion) or output
	local fireHitAvg = num(offOut and offOut.FireHitAverage, 0)
	local coldHitAvg = num(offOut and offOut.ColdHitAverage, 0)
	local lightningHitAvg = num(offOut and offOut.LightningHitAverage, 0)
	local chaosHitAvg = num(offOut and offOut.ChaosHitAverage, 0)
	local igniteDpsVal = num(offOut and offOut.TotalIgniteDPS, num(offOut and offOut.IgniteDPS, 0))
	local fireDotDpsVal = num(offOut and offOut.FireDot, 0)
		+ igniteDpsVal
		+ math.max(num(offOut and offOut.BurningGroundDPS, 0), num(offOut and offOut.MirageBurningGroundDPS, 0))
	local mainCanChill = nil
	local mainCanShock = nil
	local canGainRage = nil
	local maximumRage = num(output.MaximumRage, 0)
	local canBeElusive = nil
	local canFortify = nil
	local hasLifeLeech = (lifeLeechRateVal > 0) or (num(output.LifeLeech, 0) > 0) or (num(output.LifeLeechInstant, 0) > 0)
	local hasEsLeech = (esLeechRateVal > 0) or (num(output.EnergyShieldLeech, 0) > 0) or (num(output.EnergyShieldLeechInstant, 0) > 0)
	local hasManaLeech = (manaLeechRateVal > 0) or (num(output.ManaLeech, 0) > 0) or (num(output.ManaLeechInstant, 0) > 0)
	if isMainOutput then
		local mainSkillObj = player and player.mainSkill or nil
		local activeFlags = (activeDpsField == "MinionDPS" and mainSkillObj and mainSkillObj.minion and mainSkillObj.minion.mainSkill and mainSkillObj.minion.mainSkill.skillFlags)
			or (mainSkillObj and mainSkillObj.skillFlags)
			or nil
		local chillChance = num(offOut and offOut.ChillChanceOnHit, 0) + num(offOut and offOut.ChillChanceOnCrit, 0)
		local shockChance = math.max(
			num(offOut and offOut.ShockChance, 0),
			num(offOut and offOut.ShockChanceOnHit, 0) + num(offOut and offOut.ShockChanceOnCrit, 0)
		)
		mainCanChill = (activeFlags ~= nil and activeFlags.chill == true)
			or (num(offOut and offOut.ChillSourceEffect, 0) > 0)
			or (num(offOut and offOut.ChillEffectMod, 0) > 0 and coldHitAvg > 0)
			or (chillChance > 0 and coldHitAvg > 0)
		mainCanShock = (activeFlags ~= nil and activeFlags.shock == true)
			or (num(offOut and offOut.ShockEffectMod, 0) > 0 and (lightningHitAvg > 0 or shockChance > 0))
			or (shockChance > 0 and lightningHitAvg > 0)
		if mainModDB then
			canGainRage = (mainModDB:Flag(nil, "Condition:CanGainRage") == true)
				or (num(mainModDB:Sum("BASE", nil, "RageRegen"), 0) > 0)
				or (mainSkillObj and mainSkillObj.skillModList and mainSkillObj.skillModList:Flag(mainSkillObj.skillCfg, "Condition:CanGainRage") == true)
				or false
			if maximumRage <= 0 and canGainRage then
				local baseMaxRage = num(mainModDB:Sum("BASE", nil, "MaximumRage"), 30)
				local moreMaxRage = num(mainModDB:More(nil, "MaximumRage"), 1)
				maximumRage = math.max(30, math.floor(baseMaxRage * moreMaxRage))
			end
			canBeElusive = (mainModDB:Flag(nil, "Condition:CanBeElusive") == true)
				or (mainSkillObj and mainSkillObj.skillModList and mainSkillObj.skillModList:Flag(mainSkillObj.skillCfg, "Condition:CanBeElusive") == true)
				or false
			canFortify = (mainModDB:Flag(nil, "Fortified") == true)
				or (mainModDB:Flag(nil, "Condition:Fortified") == true)
				or (num(mainModDB:Sum("BASE", nil, "MinimumFortification"), 0) > 0)
				or (num(mainModDB:Sum("BASE", nil, "MeleeHitChanceToFortify"), 0) > 0)
				or (mainSkillObj and mainSkillObj.skillModList and num(mainSkillObj.skillModList:Sum("BASE", mainSkillObj.skillCfg, "MeleeHitChanceToFortify"), 0) > 0)
				or false
		end
	end

	local mechanicFlags = nil
	if overrideState and type(overrideState.mechanicFlags) == "table" then
		mechanicFlags = overrideState.mechanicFlags
	elseif isBaselineOutput then
		mechanicFlags = _mech.extractMechanicFlags(mainEnv, player, output, ksSet, {
			defenseMechanics = defenseMechanics,
			chaosInoculation = chaosInoculation,
			bloodMagic = bloodMagic,
			eldritchBattery = eldritchBattery,
			mindOverMatterPct = mindOverMatterPct,
			freezeImmune = freezeImmune,
			corruptedBloodImmune = corruptedBloodImmune,
			actionSpeedCannotBeSlowed = actionSpeedCannotBeSlowed,
		})
		if buildObj then
			buildObj._advisorBaseFlags = mechanicFlags
		end
	else
		local freshFlags = _mech.extractMechanicFlags(nil, nil, output, ksSet, {
			defenseMechanics = defenseMechanics,
			chaosInoculation = chaosInoculation,
			bloodMagic = bloodMagic,
			eldritchBattery = eldritchBattery,
			mindOverMatterPct = mindOverMatterPct,
		})
		local inheritSrc = (ctx and type(ctx.baseMetrics) == "table" and ctx.baseMetrics.mechanicFlags)
			or (buildObj and buildObj._advisorBaseFlags)
			or nil
		mechanicFlags = _mech.mergeInheritedMechanicFlags(freshFlags, inheritSrc, buildObj, removedSet)
	end

	local hasMinionInstability = _minionSurv.detectMinionInstability(buildObj, ksSet, mainModDB, removedSet, isBaselineOutput)
	local hasLiegeOfPrimordial = _minionSurv.buildHasLiegeOfPrimordial(buildObj, mainEnv)
	local minionSurv = _minionSurv.extractFromMinionOutput(output.Minion, player and player.mainSkill or nil, buildObj, hasMinionInstability, hasLiegeOfPrimordial, { isMain = true, env = mainEnv })

	return {
		activeDpsField = activeDpsField,
		primaryDps = primaryDps,
		playerRawDps = playerRawDps,
		mercenaryDps = mercenaryDps,
		mercenaryHitChance = mercenaryHitChance,
		mercenaryIsAttackSkill = mercenaryIsAttackSkill,
		mercenaryCritChance = mercenaryCritChance,
		mercenaryCritMultiplier = mercenaryCritMultiplier,
		mercenarySpeed = mercenarySpeed,
		mercenarySkillName = mercenarySkillName,
		mercenaryName = mercenaryName,
		mercenaryRole = mercenaryRole,
		mercenarySupportSummary = mercenarySupportSummary,
		lightRadiusInc = lightRadiusInc,
		auraEffectInc = auraEffectInc,
		linkEffectMult = linkEffectMult,
		fullDps = fullDps,
		fullDotDps = fullDotDps,
		isFullDpsMode = isFullDpsMode,
		fullDpsGroupCount = fullDpsGroupCount,
		fullDpsSkillCount = fullDpsGroupCount,
		skillDps = skillDpsList,
		combinedDps = combinedDps,
		minionDps = minionCombined,
		minionTotalDps = minionTotalDps,
		minionCount = minionCount,
		activeMinionLimit = minionLimit,
		spectreLimit = spectreLimit,
		configuredSpectreCount = configuredSpectreCount,
		curseLimit = curseLimit,
		totemLimit = totemLimit,
		totemCount = (activeDpsField == "TotemDPS") and totemScale.totemCount or 1,
		totemDps = totemScale.singleDps,
		totemTotalDps = (activeDpsField == "TotemDPS") and totemScale.totalDps or playerDps,
		totemHasNonStackingDot = (activeDpsField == "TotemDPS") and (totemScale.hasNonStackingDot == true) or false,
		totemScalingIsLinear = (activeDpsField == "TotemDPS") and (totemScale.isLinear == true) or false,
		skillDuration = totemScale.skillDuration,
		skillDurationMod = totemScale.skillDurationMod,
		skillDurationProtected = totemScale.skillDurationProtected == true,
		zombieLimit = zombieLimit,
		skeletonLimit = skeletonLimit,
		golemLimit = golemLimit,
		brandLimit = brandLimit,
		totalDps = totalDps,
		totalDotDps = totalDotDps,
		effectiveDotDps = effectiveDotDps,
		uncappedDotDps = uncappedDotDps,
		dotDpsCap = dotDpsCap,
		dotCapRatio = dotCapRatio,
		isDotCapped = isDotCapped,
		triggerProfile = triggerProfile,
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
		fireResMax = fireResMax,
		coldResMax = coldResMax,
		lightningResMax = lightningResMax,
		chaosResMax = chaosResMax,
		fireResOverCap = num(output.FireResistOverCap, 0),
		coldResOverCap = num(output.ColdResistOverCap, 0),
		lightningResOverCap = num(output.LightningResistOverCap, 0),
		chaosResOverCap = num(output.ChaosResistOverCap, 0),
		spellSuppressionChance = num(output.SpellSuppressionChance, 0),
		spellDodgeChance = num(output.EffectiveSpellDodgeChance, num(output.SpellDodgeChance, 0)),
		accuracy = num(output.Accuracy, 0),
		stunAvoidChance = num(output.StunAvoidChance, 0),
		lifeHitPool = num(output.LifeHitPool, lifeVal),
		hitChance = num(output.HitChance, 100),
		hitChanceKnown = hitChanceKnown,
		cannotBeEvaded = cannotBeEvaded,
		isAttackSkill = isAttackSkill,
		isSpellSkill = isSpellSkill,
		isMinionSkill = isMinionSkill,
		isTotemSkill = isTotemSkill,
		isTrapSkill = isTrapSkill,
		isMineSkill = isMineSkill,
		mainSkillIsProxy = mainSkillIsProxy,
		isDotPrimary = isDotPrimary,
		manaUnreservedKnown = manaUnreservedKnown,
		netLifeRegenKnown = netLifeRegenKnown,
		netEsRegenKnown = netEsRegenKnown,
		mindOverMatter = mindOverMatter,
		mindOverMatterPct = mindOverMatterPct,
		mindOverMatterKnown = mindOverMatterKnown,
		critChance = num(output.CritChance, 0),
		critMultiplier = num(output.CritMultiplier, 1.5),
		attackBlockChance = num(output.EffectiveBlockChance, num(output.BlockChance, 0)),
		spellBlockChance = num(output.EffectiveSpellBlockChance, num(output.SpellBlockChance, 0)),
		physMaxHit = num(output.PhysicalMaximumHitTaken, 0),
		fireMaxHit = num(output.FireMaximumHitTaken, 0),
		coldMaxHit = num(output.ColdMaximumHitTaken, 0),
		lightningMaxHit = num(output.LightningMaximumHitTaken, 0),
		chaosMaxHit = num(output.ChaosMaximumHitTaken, 0),
		fireMaxHitInfinite = (output.FireMaximumHitTaken == math.huge),
		coldMaxHitInfinite = (output.ColdMaximumHitTaken == math.huge),
		lightningMaxHitInfinite = (output.LightningMaximumHitTaken == math.huge),
		chaosMaxHitInfinite = (output.ChaosMaximumHitTaken == math.huge),
		str = num(output.Str, 0),
		dex = num(output.Dex, 0),
		int = num(output.Int, 0),
		reqStr = num(output.ReqStr, 0),
		reqDex = num(output.ReqDex, 0),
		reqInt = num(output.ReqInt, 0),
		speed = num(output.Speed, 0),
		triggerRate = triggerRate,
		energyShieldRecharge = num(output.EnergyShieldRecharge, 0),
		lifeRegen = lifeRegenVal,
		netLifeRegen = netLifeRegenVal,
		esRegen = esRegenVal,
		netEsRegen = netEsRegenVal,
		manaRegen = manaRegenVal,
		netManaRegen = netManaRegenVal,
		lifeDegen = lifeDegenVal,
		esDegen = esDegenVal,
		totalBuildDegen = totalBuildDegenVal,
		freezeAvoidChance = freezeAvoidChance,
		freezeImmune = freezeImmune,
		minimumActionSpeed = minimumActionSpeed,
		actionSpeedCannotBeSlowed = actionSpeedCannotBeSlowed,
		corruptedBloodImmune = corruptedBloodImmune,
		lifeLeechRate = lifeLeechRateVal,
		esLeechRate = esLeechRateVal,
		manaLeechRate = manaLeechRateVal,
		fireHitAverage = fireHitAvg,
		coldHitAverage = coldHitAvg,
		lightningHitAverage = lightningHitAvg,
		chaosHitAverage = chaosHitAvg,
		igniteDps = igniteDpsVal,
		fireDotDps = fireDotDpsVal,
		mainCanChill = mainCanChill,
		mainCanShock = mainCanShock,
		canGainRage = canGainRage,
		maximumRage = maximumRage,
		canBeElusive = canBeElusive,
		canFortify = canFortify,
		hasLifeLeech = hasLifeLeech,
		hasEsLeech = hasEsLeech,
		hasManaLeech = hasManaLeech,
		chaosInoculation = chaosInoculation,
		eldritchBattery = eldritchBattery,
		bloodMagic = bloodMagic,
		defenseMechanics = defenseMechanics,
		mechanicFlags = mechanicFlags,
		hasMinionInstability = hasMinionInstability,
		minionSurvivalKnown = minionSurv.known,
		minionSurvivalTier = minionSurv.tier,
		minionSurvivalProtected = minionSurv.protected,
		minionSkillName = minionSurv.skillName,
		minionTypeName = minionSurv.minionTypeName,
		minionLevel = minionSurv.level,
		minionLife = minionSurv.life,
		minionEnergyShield = minionSurv.energyShield,
		minionEhp = minionSurv.ehp,
		minionPhysMaxHit = minionSurv.physMaxHit,
		minionFireMaxHit = minionSurv.fireMaxHit,
		minionColdMaxHit = minionSurv.coldMaxHit,
		minionLightningMaxHit = minionSurv.lightningMaxHit,
		minionChaosMaxHit = minionSurv.chaosMaxHit,
		minionEleMaxHit = minionSurv.eleMaxHit,
		minionFireRes = minionSurv.fireRes,
		minionColdRes = minionSurv.coldRes,
		minionLightningRes = minionSurv.lightningRes,
		minionChaosRes = minionSurv.chaosRes,
		minionFireResMax = minionSurv.fireResMax,
		minionColdResMax = minionSurv.coldResMax,
		minionLightningResMax = minionSurv.lightningResMax,
		minionChaosResMax = minionSurv.chaosResMax,
		minionFireResOverCap = minionSurv.fireResOverCap,
		minionColdResOverCap = minionSurv.coldResOverCap,
		minionLightningResOverCap = minionSurv.lightningResOverCap,
		minionChaosResOverCap = minionSurv.chaosResOverCap,
		minionLifeRegen = minionSurv.lifeRegen,
		minionEsRegen = minionSurv.esRegen,
		minionLifeLeechRate = minionSurv.lifeLeechRate,
		minionArmour = minionSurv.armour,
		minionPhysReduction = minionSurv.physReduction,
		minionBlockChance = minionSurv.blockChance,
		minionSpellBlockChance = minionSurv.spellBlockChance,
		minionSpellSuppressionChance = minionSurv.suppressionChance,
	}
end

local function isHardConstraintBroken(before, after, configuredSpectres, opts)
	if not before or not after then return false end
	opts = opts or {}
	-- 1. Core life/mana model break
	if before.chaosInoculation and not after.chaosInoculation then return true, "CI_LOST" end
	if before.bloodMagic and not after.bloodMagic then return true, "BM_LOST" end
	if before.eldritchBattery and not after.eldritchBattery then
		local reqCostEb = math.max(num(after.manaCost, 0), num(after.maxActiveSkillManaCost, 0))
		if reqCostEb > 0 and num(after.effectiveCastPool, 0) < reqCostEb then
			return true, "EB_LOST"
		end
	end
	if before.mechanicFlags and before.mechanicFlags.preciseTechnique == true then
		local bAcc = num(before.accuracy, 0)
		local bLife = num(before.life, 0)
		local aAcc = num(after.accuracy, 0)
		local aLife = num(after.life, 0)
		if bAcc > 0 and bLife > 0 and bAcc > bLife and aAcc > 0 and aLife > 0 and aAcc <= aLife then
			return true, "PRECISE_TECHNIQUE_BROKEN"
		end
	end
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
		if not isResistExemptInMetrics(after, "chaos") and not after.chaosInoculation then
			local bChaosMax = num(before.chaosResMax, 75)
			local aChaosMax = num(after.chaosResMax, 75)
			if isResistExemptInMetrics(before, "chaos") and not before.chaosInoculation then
				if after.chaosRes < 0 then
					return true, "CHAOS_RES_UNCAP"
				end
			elseif not before.chaosInoculation and before.chaosRes >= bChaosMax - 0.5 and after.chaosRes < aChaosMax - 0.5 then
				return true, "CHAOS_RES_UNCAP"
			end
		end
	end
	-- 6. Forbid newly allocating disruptive build-altering keystones
	if not opts.allowDisruptiveKeystoneAdd then
		local beforeKs = {}
		for _, ks in ipairs(before.allocatedKeystones or {}) do
			beforeKs[tostring(ks):lower()] = true
		end
		for _, ks in ipairs(after.allocatedKeystones or {}) do
			local lower = tostring(ks):lower()
			if not beforeKs[lower] and DISRUPTIVE_ADD_KEYSTONES[lower] then
				return true, "DISRUPTIVE_KEYSTONE_ADDED"
			end
		end
	end
	-- 7. Sustain / recovery floor guard (prevent RF/BM regen cliffs or total leech loss)
	if not opts.ignoreSustain then
		local aFlags = type(after.mechanicFlags) == "table" and after.mechanicFlags or {}
		local skipLifeRegenCheck = (after.chaosInoculation == true)
			or (aFlags.vaalPact == true)
			or (aFlags.zealotsOath == true)
			or (aFlags.noLifeRegen == true)
		local skipEsSustainCheck = (aFlags.theAgnostic == true)
			or (aFlags.divineFlesh == true)
			or (after.eldritchBattery == true)
		if not skipLifeRegenCheck then
			local bNetLife = num(before.netLifeRegen, num(before.lifeRegen, 0))
			local aNetLife = num(after.netLifeRegen, num(after.lifeRegen, 0))
			local bLifeReg = num(before.lifeRegen, 0)
			local aLifeReg = num(after.lifeRegen, 0)
			local netLifeDrop = bNetLife - aNetLife
			local lifeRegDrop = bLifeReg - aLifeReg
			if bNetLife >= 5 and aNetLife < 0 then
				return true, "SUSTAIN_LIFE_REGEN_NEG"
			end
			if bNetLife >= 80 and aNetLife < bNetLife * 0.70 and netLifeDrop >= 80 then
				return true, "SUSTAIN_LIFE_REGEN_DROP"
			end
			if bLifeReg >= 200 and lifeRegDrop >= 300 and (lifeRegDrop >= bLifeReg * 0.07 or (bNetLife > 0 and netLifeDrop >= bNetLife * 0.08)) then
				return true, "SUSTAIN_LIFE_REGEN_CLIFF"
			end
			if before.bloodMagic and bLifeReg >= 100 and lifeRegDrop >= bLifeReg * 0.25 and lifeRegDrop >= 60 then
				return true, "SUSTAIN_BM_REGEN_DROP"
			end
		end
		if not after.chaosInoculation then
			local bLifeLeech = num(before.lifeLeechRate, 0)
			local aLifeLeech = num(after.lifeLeechRate, 0)
			if bLifeLeech >= 50 and (aLifeLeech <= 1 or (aLifeLeech < bLifeLeech * 0.50 and (bLifeLeech - aLifeLeech) >= 80)) then
				return true, "SUSTAIN_LIFE_LEECH_DROP"
			end
		end
		if not skipEsSustainCheck then
			local bNetEs = num(before.netEsRegen, num(before.esRegen, 0))
			local aNetEs = num(after.netEsRegen, num(after.esRegen, 0))
			local bEsReg = num(before.esRegen, 0)
			local aEsReg = num(after.esRegen, 0)
			if bNetEs >= 5 and aNetEs < 0 then
				return true, "SUSTAIN_ES_REGEN_NEG"
			end
			if num(before.energyShield, 0) >= 1000 and bEsReg >= 100 and (bEsReg - aEsReg) >= 80 and aEsReg < bEsReg * 0.65 then
				return true, "SUSTAIN_ES_REGEN_DROP"
			end
			local bEsLeech = num(before.esLeechRate, 0)
			local aEsLeech = num(after.esLeechRate, 0)
			if bEsLeech >= 50 and (aEsLeech <= 1 or (aEsLeech < bEsLeech * 0.50 and (bEsLeech - aEsLeech) >= 80)) then
				return true, "SUSTAIN_ES_LEECH_DROP"
			end
		end
		if not after.bloodMagic then
			local bNetMana = num(before.netManaRegen, num(before.manaRegen, 0))
			local aNetMana = num(after.netManaRegen, num(after.manaRegen, 0))
			if bNetMana >= 10 and aNetMana < 0 then
				return true, "SUSTAIN_MANA_REGEN_NEG"
			end
			if num(before.mana, 0) >= 1500 and bNetMana >= 100 and (bNetMana - aNetMana) >= 80 and aNetMana < bNetMana * 0.65 then
				return true, "SUSTAIN_MANA_REGEN_DROP"
			end
			local bManaLeech = num(before.manaLeechRate, 0)
			local aManaLeech = num(after.manaLeechRate, 0)
			if bManaLeech >= 20 and (aManaLeech <= 1 or (aManaLeech < bManaLeech * 0.45 and (bManaLeech - aManaLeech) >= 30)) then
				return true, "SUSTAIN_MANA_LEECH_DROP"
			end
		end
	end
	-- 8. Permanent / Critical Minion survivability guard
	local mBroken, mCode = _minionSurv.isMinionHardConstraintBroken(before, after, opts)
	if mBroken then
		return true, mCode
	end
	-- 9. Hidden Skill Effect Duration scaling guard (e.g. Storm Burst / Storm Burst of Repulsion Part 1)
	if not opts.ignoreDuration and before.skillDurationProtected == true then
		local bDurMod = num(before.skillDurationMod, 0)
		local aDurMod = num(after.skillDurationMod, 0)
		if bDurMod > 0 and aDurMod > 0 and aDurMod < bDurMod * 0.995 then
			return true, "SKILL_DURATION_DROP"
		end
	end
	return false, nil
end

local function computeDelta(before, after)
	local dpsDiff = after.primaryDps - before.primaryDps
	local dpsPct = before.primaryDps > 0 and (dpsDiff / before.primaryDps * 100) or 0
	local ehpDiff = after.ehp - before.ehp
	local ehpPct = before.ehp > 0 and (ehpDiff / before.ehp * 100) or 0
	local physMaxHitDiff = after.physMaxHit - before.physMaxHit
	local physMaxHitPct = before.physMaxHit > 0 and (physMaxHitDiff / before.physMaxHit * 100) or 0
	local bEleMaxHit = (num(before.fireMaxHit, 0) + num(before.coldMaxHit, 0) + num(before.lightningMaxHit, 0)) / 3
	local aEleMaxHit = (num(after.fireMaxHit, 0) + num(after.coldMaxHit, 0) + num(after.lightningMaxHit, 0)) / 3
	local eleMaxHitPct = bEleMaxHit > 0 and ((aEleMaxHit - bEleMaxHit) / bEleMaxHit * 100) or 0
	local chaosMaxHitPct = nil
	if not before.chaosInoculation and not after.chaosInoculation
		and not before.chaosMaxHitInfinite and not after.chaosMaxHitInfinite
		and num(before.chaosMaxHit, 0) > 0 then
		chaosMaxHitPct = (num(after.chaosMaxHit, 0) - num(before.chaosMaxHit, 0)) / num(before.chaosMaxHit, 0) * 100
	end
	local attackBlockDiff = num(after.attackBlockChance, 0) - num(before.attackBlockChance, 0)
	local spellBlockDiff = num(after.spellBlockChance, 0) - num(before.spellBlockChance, 0)
	local suppressionDiff = num(after.spellSuppressionChance, 0) - num(before.spellSuppressionChance, 0)
	local bRefMaxHit = math.max(num(before.physMaxHit, 0), bEleMaxHit, num(before.life, 0) + num(before.energyShield, 0))
	local aRefMaxHit = math.max(num(after.physMaxHit, 0), aEleMaxHit, num(after.life, 0) + num(after.energyShield, 0))
	local bInflation = bRefMaxHit > 0 and (num(before.ehp, 0) / bRefMaxHit) or 0
	local aInflation = aRefMaxHit > 0 and (num(after.ehp, 0) / aRefMaxHit) or 0
	local ehpInflationRatio = math.max(bInflation, aInflation)
	local ehpAsymptotic = false
	if ehpPct < 0 then
		ehpAsymptotic = (bInflation >= 15 and aInflation >= 15)
	elseif ehpPct > 0 then
		ehpAsymptotic = (aInflation >= 15)
	else
		ehpAsymptotic = (bInflation >= 15 and aInflation >= 15)
	end

	local minionSurvKnown = (before.minionSurvivalKnown == true and after.minionSurvivalKnown == true)
	local minionLifeDiff = minionSurvKnown and (num(after.minionLife, 0) - num(before.minionLife, 0)) or 0
	local minionLifePct = (minionSurvKnown and num(before.minionLife, 0) > 0) and (minionLifeDiff / num(before.minionLife, 0) * 100) or 0
	local minionEhpDiff = minionSurvKnown and (num(after.minionEhp, 0) - num(before.minionEhp, 0)) or 0
	local minionEhpPct = (minionSurvKnown and num(before.minionEhp, 0) > 0) and (minionEhpDiff / num(before.minionEhp, 0) * 100) or 0
	local minionPhysMaxHitDiff = minionSurvKnown and (num(after.minionPhysMaxHit, 0) - num(before.minionPhysMaxHit, 0)) or 0
	local minionPhysMaxHitPct = (minionSurvKnown and num(before.minionPhysMaxHit, 0) > 0) and (minionPhysMaxHitDiff / num(before.minionPhysMaxHit, 0) * 100) or 0
	local bMinionEleMaxHit = num(before.minionEleMaxHit, 0)
	local aMinionEleMaxHit = num(after.minionEleMaxHit, 0)
	local minionEleMaxHitPct = (minionSurvKnown and bMinionEleMaxHit > 0) and ((aMinionEleMaxHit - bMinionEleMaxHit) / bMinionEleMaxHit * 100) or 0

	local delta = {
		dpsDiff = dpsDiff,
		dpsPct = dpsPct,
		ehpDiff = ehpDiff,
		ehpPct = ehpPct,
		ehpAsymptotic = ehpAsymptotic,
		ehpInflationRatio = tonumber(string.format("%.2f", ehpInflationRatio)),
		lifeDiff = after.life - before.life,
		esDiff = after.energyShield - before.energyShield,
		physMaxHitDiff = physMaxHitDiff,
		physMaxHitPct = physMaxHitPct,
		eleMaxHitPct = eleMaxHitPct,
		chaosMaxHitPct = chaosMaxHitPct,
		chaosResDiff = after.chaosRes - before.chaosRes,
		fireResDiff = after.fireRes - before.fireRes,
		coldResDiff = after.coldRes - before.coldRes,
		lightningResDiff = after.lightningRes - before.lightningRes,
		suppressionDiff = suppressionDiff,
		attackBlockDiff = attackBlockDiff,
		spellBlockDiff = spellBlockDiff,
		hitChanceDiff = after.hitChance - before.hitChance,
		triggerRateDiff = after.triggerRate - before.triggerRate,
		netLifeRegenDiff = num(after.netLifeRegen, 0) - num(before.netLifeRegen, 0),
		lifeRegenDiff = num(after.lifeRegen, 0) - num(before.lifeRegen, 0),
		netEsRegenDiff = num(after.netEsRegen, 0) - num(before.netEsRegen, 0),
		esLeechRateDiff = num(after.esLeechRate, 0) - num(before.esLeechRate, 0),
		lifeLeechRateDiff = num(after.lifeLeechRate, 0) - num(before.lifeLeechRate, 0),
		manaLeechRateDiff = num(after.manaLeechRate, 0) - num(before.manaLeechRate, 0),
		netManaRegenDiff = num(after.netManaRegen, 0) - num(before.netManaRegen, 0),
		minionSurvivalActive = (minionSurvKnown and before.minionSurvivalProtected == true and before.hasMinionInstability ~= true and after.hasMinionInstability ~= true),
		minionFragile = _minionSurv.isMinionFragile(before),
		minionLifeDiff = minionLifeDiff,
		minionLifePct = minionLifePct,
		minionEhpDiff = minionEhpDiff,
		minionEhpPct = minionEhpPct,
		minionPhysMaxHitPct = minionPhysMaxHitPct,
		minionEleMaxHitPct = minionEleMaxHitPct,
		minionFireResDiff = minionSurvKnown and (num(after.minionFireRes, 0) - num(before.minionFireRes, 0)) or 0,
		minionColdResDiff = minionSurvKnown and (num(after.minionColdRes, 0) - num(before.minionColdRes, 0)) or 0,
		minionLightningResDiff = minionSurvKnown and (num(after.minionLightningRes, 0) - num(before.minionLightningRes, 0)) or 0,
		minionChaosResDiff = minionSurvKnown and (num(after.minionChaosRes, 0) - num(before.minionChaosRes, 0)) or 0,
		minionEleMissBefore = minionSurvKnown and (
			math.max(0, num(before.minionFireResMax, 75) - num(before.minionFireRes, 0))
			+ math.max(0, num(before.minionColdResMax, 75) - num(before.minionColdRes, 0))
			+ math.max(0, num(before.minionLightningResMax, 75) - num(before.minionLightningRes, 0))
		) or 0,
		minionEleMissAfter = minionSurvKnown and (
			math.max(0, num(after.minionFireResMax, 75) - num(after.minionFireRes, 0))
			+ math.max(0, num(after.minionColdResMax, 75) - num(after.minionColdRes, 0))
			+ math.max(0, num(after.minionLightningResMax, 75) - num(after.minionLightningRes, 0))
		) or 0,
		minionChaosShortBefore = minionSurvKnown and math.max(0, 20 - num(before.minionChaosRes, 20)) or 0,
		minionChaosShortAfter = minionSurvKnown and math.max(0, 20 - num(after.minionChaosRes, 20)) or 0,
		minionLifeRegenDiff = minionSurvKnown and (num(after.minionLifeRegen, 0) - num(before.minionLifeRegen, 0)) or 0,
		minionEffectiveSurvPct = 0,
	}
	delta.effectiveEhpPct = tonumber(string.format("%.2f", computeEffectiveEhpPct(delta)))
	if delta.minionSurvivalActive then
		delta.minionEffectiveSurvPct = _minionSurv.computeEffectiveMinionSurvPct(before, after, delta)
	end
	return delta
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

local function applyMercenarySupportToBuild(b, mercCfg)
	if not b or type(mercCfg) ~= "table" or mercCfg.enabled ~= true or mercCfg.role ~= "support" then
		return
	end
	local sup = mercCfg.support
	if type(sup) ~= "table" or sup.enabled ~= true then return end

	-- 1. Inject Support Mercenary Auras & Curses as synthetic Advisor socket groups
	local function addSyntheticGemGroup(gemName, level, labelPrefix, isCurse)
		if type(gemName) ~= "string" or gemName == "" then return end
		if not b.data or not b.data.gems or not b.skillsTab or not b.skillsTab.socketGroupList then return end
		local targetData = nil
		local targetLower = gemName:lower()
		for _, gd in pairs(b.data.gems) do
			if gd.name and gd.name:lower() == targetLower then
				targetData = gd
				break
			end
		end
		if not targetData then return end
		-- Skip if player already has an enabled higher/equal version of the same aura
		if not isCurse then
			for _, grp in ipairs(b.skillsTab.socketGroupList) do
				if grp.enabled ~= false and grp.slotEnabled ~= false and type(grp.gemList) == "table" then
					for _, g in ipairs(grp.gemList) do
						if g.enabled ~= false and g.gemData and g.gemData.name and g.gemData.name:lower() == targetLower then
							return
						end
					end
				end
			end
		end
		-- Apply aura as zero-reservation synthetic group by placing into a clean group and removing reservation cost via custom mod
		b.skillsTab.socketGroupList[#b.skillsTab.socketGroupList + 1] = {
			label = labelPrefix .. targetData.name,
			enabled = true,
			includeInFullDPS = false,
			gemList = {
				{
					nameSpec = targetData.name,
					gemData = targetData,
					gemId = targetData.id,
					level = level or 20,
					quality = 0,
					enabled = true,
					enableGlobal1 = true,
					enableGlobal2 = targetData.vaalGem == true,
					count = 1,
				}
			},
		}
	end

	-- Note: To avoid deducting mana reservation from the player for mercenary-cast auras,
	-- we inject mercenary auras via PoB's native PartyTab actor/editAuras when possible,
	-- and fallback to custom ally mods + curses.
	local auraLines = {}
	if type(sup.auraSkills) == "table" then
		for _, auraName in ipairs(sup.auraSkills) do
			local clean = tostring(auraName or ""):gsub("^Vaal%s+", "")
			if clean ~= "" then
				-- Standard PoB PartyTab format: SkillName Level Effect
				-- Also provide clean ally stat lines via CustomModifierBlock for guaranteed compatibility
				local lv = math.min(24, math.max(15, math.floor((num(mercCfg.level, 83) - 63) + 1)))
				auraLines[#auraLines + 1] = clean .. " " .. tostring(lv) .. " 0"
			end
		end
	end
	if #auraLines > 0 and b.partyTab and b.partyTab.controls and b.partyTab.controls.editAuras then
		local existing = tostring(b.partyTab.controls.editAuras.buf or "")
		local merged = existing ~= "" and (existing .. "\n" .. table.concat(auraLines, "\n")) or table.concat(auraLines, "\n")
		b.partyTab.controls.editAuras:SetText(merged)
		if b.partyTab.ParseBuffs then
			pcall(function() b.partyTab:ParseBuffs(b.partyTab.actor.Aura, merged, "Aura", b.partyTab.controls.simpleAuras) end)
		end
	end

	if type(sup.curseSkills) == "table" then
		for _, curseName in ipairs(sup.curseSkills) do
			addSyntheticGemGroup(curseName, 15, "Advisor Mercenary Curse: ", true)
		end
	end

	-- 2. Inject Support Mercenary gear ally mods & config inputs into ConfigTab
	local configChanged = false
	if b.configTab and b.configTab.configSets and b.configTab.activeConfigSetId then
		local configSet = b.configTab.configSets[b.configTab.activeConfigSetId]
		if configSet then
			if type(sup.allyModLines) == "table" and #sup.allyModLines > 0 then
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
				local mercText = table.concat(sup.allyModLines, "\n")
				local replaced = false
				for _, blk in ipairs(configSet.customModsList) do
					if blk.title == "Advisor: Mercenary" then
						blk.enabled = true
						blk.text = mercText
						replaced = true
						break
					end
				end
				if not replaced then
					configSet.customModsList[#configSet.customModsList + 1] = {
						title = "Advisor: Mercenary",
						enabled = true,
						text = mercText,
					}
				end
				configChanged = true
			end
			if type(sup.configInputs) == "table" and configSet.input then
				if sup.configInputs.buffFortification and not configSet.input.buffFortification then
					configSet.input.buffFortification = true
					if sup.configInputs.overrideFortification then
						configSet.input.overrideFortification = sup.configInputs.overrideFortification
					end
					configChanged = true
				end
				if sup.configInputs.conditionEnemyScorched then
					configSet.input.conditionEnemyScorched = true
					local curVal = tonumber(configSet.input.conditionScorchedEffect) or 0
					local newVal = tonumber(sup.configInputs.conditionScorchedEffect) or 15
					if curVal < newVal then configSet.input.conditionScorchedEffect = newVal end
					configChanged = true
				end
			end
		end
		if configChanged and b.configTab.BuildModList then
			b.configTab:BuildModList()
		end
	end
end

local function computeMercenaryCarryContext(playerBuild, mercCfg, playerConfigOverrides)
	if not playerBuild or type(mercCfg) ~= "table" or mercCfg.enabled ~= true or mercCfg.role ~= "carry" then
		return nil
	end
	if type(mercCfg.companionXml) ~= "string" or #mercCfg.companionXml < 40 then
		return nil
	end

	local mainEnv = playerBuild.calcsTab and playerBuild.calcsTab.mainEnv or nil
	local baseSupportState = extractPlayerSupportStateFromEnv(mainEnv, playerBuild, mercCfg)
	local supportModLines = buildPlayerSupportModLines(baseSupportState)

	local enemyBoss = nil
	if type(playerConfigOverrides) == "table" and playerConfigOverrides.enemyIsBoss ~= nil then
		enemyBoss = playerConfigOverrides.enemyIsBoss
	elseif playerBuild.configTab and playerBuild.configTab.input and playerBuild.configTab.input.enemyIsBoss ~= nil then
		enemyBoss = playerBuild.configTab.input.enemyIsBoss
	end

	isEvaluatingMercenaryBuild = true
	local okEval, ctxOrErr = pcall(function()
		main:SetMode("BUILD", false, "AdvisorMercenary", mercCfg.companionXml)
		runFrames(2)
		local mb = getBuild()
		if not mb or not mb.calcsTab then
			error("Failed to initialize mercenary companion build")
		end
		if mb.configTab and mb.configTab.input then
			if enemyBoss ~= nil then
				mb.configTab.input.enemyIsBoss = enemyBoss
			end
		end
		if #supportModLines > 0 and mb.configTab and mb.configTab.configSets and mb.configTab.activeConfigSetId then
			local cs = mb.configTab.configSets[mb.configTab.activeConfigSetId]
			if cs then
				if not cs.customModsList then cs.customModsList = {} end
				cs.customModsList[#cs.customModsList + 1] = {
					title = "Advisor: Player Support",
					enabled = true,
					text = table.concat(supportModLines, "\n"),
				}
			end
		end
		if mb.configTab and mb.configTab.BuildModList then
			mb.configTab:BuildModList()
		end
		flushBuild()

		-- If imported mercenary PoB has multiple skill groups and group 1 has 0 DPS, select its highest-DPS group
		local mOut = mb.calcsTab.mainOutput or {}
		local function readMercOutDps(out)
			if not out then return 0 end
			local fd = num(out.FullDPS, 0)
			local cd = num(out.CombinedDPS, 0)
			local td = num(out.TotalDPS, 0) + num(out.TotalDotDPS, 0)
			local md = (out.Minion and num(out.Minion.CombinedDPS, num(out.Minion.TotalDPS, 0)) or 0) * math.max(1, num(out.ActiveMinionLimit, 1))
			return math.max(fd, cd, td, md)
		end

		if readMercOutDps(mOut) <= 0 and mb.skillsTab and mb.skillsTab.socketGroupList then
			local bestG = mb.mainSocketGroup or 1
			local bestVal = 0
			for gIdx, grp in ipairs(mb.skillsTab.socketGroupList) do
				if grp.enabled ~= false and grp.slotEnabled ~= false and grp.gemList and #grp.gemList > 0 then
					mb.mainSocketGroup = gIdx
					flushBuild()
					local d = readMercOutDps(mb.calcsTab.mainOutput)
					if d > bestVal then
						bestVal = d
						bestG = gIdx
					end
				end
			end
			mb.mainSocketGroup = bestG
			flushBuild()
			mOut = mb.calcsTab.mainOutput or {}
		end

		local overlapMult = math.max(1.0, num(mercCfg.overlapMultiplier, 1.0))
		local rawMercDps = readMercOutDps(mOut)
		local mercBaseDps = rawMercDps * overlapMult
		local mainSk = mb.calcsTab.mainEnv and mb.calcsTab.mainEnv.player and mb.calcsTab.mainEnv.player.mainSkill or nil
		local isSpell = mainSk and mainSk.skillFlags and mainSk.skillFlags.spell == true and not (mainSk.skillFlags.attack == true)
		local mercSkillName = (mainSk and mainSk.activeEffect and mainSk.activeEffect.grantedEffect and mainSk.activeEffect.grantedEffect.name) or mercCfg.primarySkill or ""

		-- Measure fast marginal sensitivities via merc's miscCalculator (pure virtual item probe on Ring 1)
		local mCalcFunc = mb.calcsTab:GetMiscCalculator(mb)
		local useMercFull = num(mOut.FullDPS, 0) > 0
		local sensitivities = {
			perFireFlat = 0,
			perColdFlat = 0,
			perLightFlat = 0,
			pctPerSpeed = 0,
			pctPerAcc = 0,
			pctPerCritInc = 0,
			pctPerBaseCrit = 0,
			pctPerCritMulti = 0,
			pctPerFireResPen = 0,
			pctPerColdResPen = 0,
			pctPerLightResPen = 0,
			pctPerChaosResPen = 0,
			pctPerEnemyTaken = 0,
			pctPerIncDmg = 0,
		}
		if mCalcFunc and rawMercDps > 0 then
			local baseSlot = mb.itemsTab and mb.itemsTab.slots and mb.itemsTab.slots["Ring 2"]
			local curRing2 = baseSlot and baseSlot.selItemId and baseSlot.selItemId > 0 and mb.itemsTab.items[baseSlot.selItemId] or nil
			local baseRingRaw = (curRing2 and curRing2.raw) or "Rarity: RARE\nMerc Probe Ring\nIron Ring\nItem Level: 84\nImplicits: 0\n"
			local function probeDeltaDps(modLine)
				local testItem = new("Item"):Item(baseRingRaw .. "\n" .. modLine .. "\n")
				if not testItem or not testItem.base then return 0 end
				local okP, pOut = pcall(mCalcFunc, { repSlotName = "Ring 2", repItem = testItem }, useMercFull)
				if not okP or not pOut then return 0 end
				return (readMercOutDps(pOut) * overlapMult) - mercBaseDps
			end
			local dmgScope = isSpell and "Spells" or "Attacks"
			local dFire = probeDeltaDps("Adds 100 to 100 Fire Damage to " .. dmgScope)
			local dCold = probeDeltaDps("Adds 100 to 100 Cold Damage to " .. dmgScope)
			local dLight = probeDeltaDps("Adds 100 to 100 Lightning Damage to " .. dmgScope)
			local dSpd = probeDeltaDps(isSpell and "10% increased Cast Speed" or "10% increased Attack Speed")
			local dAcc = isSpell and 0 or probeDeltaDps("+500 to Accuracy Rating")
			local dCritInc = probeDeltaDps("50% increased Global Critical Strike Chance")
			local dBaseCrit = probeDeltaDps("+2% to Critical Strike Chance")
			local dCritMult = probeDeltaDps("+30% to Global Critical Strike Multiplier")
			local dFireRes = probeDeltaDps("Nearby Enemies have -10% to Fire Resistance")
			local dColdRes = probeDeltaDps("Nearby Enemies have -10% to Cold Resistance")
			local dLightRes = probeDeltaDps("Nearby Enemies have -10% to Lightning Resistance")
			local dChaosRes = probeDeltaDps("Nearby Enemies have -10% to Chaos Resistance")
			local dTaken = probeDeltaDps("Enemies take 10% increased Damage")
			local dInc = probeDeltaDps("20% increased Damage")

			sensitivities.perFireFlat = math.max(0, dFire / 100)
			sensitivities.perColdFlat = math.max(0, dCold / 100)
			sensitivities.perLightFlat = math.max(0, dLight / 100)
			sensitivities.pctPerSpeed = math.max(0, dSpd / mercBaseDps / 10)
			sensitivities.pctPerAcc = math.max(0, dAcc / mercBaseDps / 500)
			sensitivities.pctPerCritInc = math.max(0, dCritInc / mercBaseDps / 50)
			sensitivities.pctPerBaseCrit = math.max(0, dBaseCrit / mercBaseDps / 2)
			sensitivities.pctPerCritMulti = math.max(0, dCritMult / mercBaseDps / 30)
			sensitivities.pctPerFireResPen = math.max(0, dFireRes / mercBaseDps / 10)
			sensitivities.pctPerColdResPen = math.max(0, dColdRes / mercBaseDps / 10)
			sensitivities.pctPerLightResPen = math.max(0, dLightRes / mercBaseDps / 10)
			sensitivities.pctPerChaosResPen = math.max(0, dChaosRes / mercBaseDps / 10)
			sensitivities.pctPerEnemyTaken = math.max(0, dTaken / mercBaseDps / 10)
			sensitivities.pctPerIncDmg = math.max(0, dInc / mercBaseDps / 20)
		end

		return {
			cfg = mercCfg,
			baseSupportState = baseSupportState,
			mercBaseDps = mercBaseDps,
			mercBaseHitChance = num(mOut.HitChance, 100),
			mercBaseCritChance = num(mOut.CritChance, 0),
			mercBaseCritMulti = num(mOut.CritMultiplier, 1.5),
			mercBaseSpeed = num(mOut.Speed, 1),
			mercSkillName = mercSkillName,
			mercIsSpell = isSpell == true,
			sensitivities = sensitivities,
		}
	end)
	isEvaluatingMercenaryBuild = false
	if okEval then
		return ctxOrErr
	end
	return nil
end

local function applyFullDpsOverridesToBuild(b, fullDpsGroupIndices)
	if type(fullDpsGroupIndices) ~= "table" then return end
	if not b or not b.skillsTab or type(b.skillsTab.socketGroupList) ~= "table" then return end
	local selected = {}
	for _, rawIdx in ipairs(fullDpsGroupIndices) do
		local idx = tonumber(rawIdx)
		if idx and idx >= 1 then
			selected[math.floor(idx)] = true
		end
	end
	for idx, group in ipairs(b.skillsTab.socketGroupList) do
		local isSynthetic = type(group.label) == "string" and group.label:match("^Advisor ") ~= nil
		if not isSynthetic then
			group.includeInFullDPS = selected[idx] == true
		end
	end
end

local function resolveMercenaryConfigParam(minionConfig, mercenaryConfig)
	if type(mercenaryConfig) == "table" then return mercenaryConfig end
	if type(minionConfig) == "table" and type(minionConfig.mercenary) == "table" then
		return minionConfig.mercenary
	end
	return nil
end

local function readXmlAttrValue(attrs, attrName)
	if type(attrs) ~= "string" then return nil end
	local v = attrs:match('%f[%w_]' .. attrName .. '="([^"]*)"')
	if v ~= nil then return v end
	return attrs:match("%f[%w_]" .. attrName .. "='([^']*)'")
end

local function parseRawXmlSkillParts(xmlText)
	if type(xmlText) ~= "string" or not xmlText:find("skillPart", 1, true) then
		return nil
	end
	-- Prefer PoB's built-in XML AST parser (lua/xml.lua) so self-closing <SkillSet id="1"/>,
	-- comments, quotes, and nested tags are parsed identically to SkillsTab:Load.
	local okXml, pobXml = pcall(require, "xml")
	if okXml and type(pobXml) == "table" and type(pobXml.ParseXML) == "function" then
		local okParse, tree = pcall(pobXml.ParseXML, xmlText)
		if okParse and type(tree) == "table" and type(tree[1]) == "table" then
			local root = tree[1]
			local rawBySet = {}
			local function collectSkillNode(skillNode, setId)
				if type(skillNode) ~= "table" or skillNode.elem ~= "Skill" then return end
				local sAttr = type(skillNode.attrib) == "table" and skillNode.attrib or {}
				if sAttr.source ~= nil then return end
				rawBySet[setId] = rawBySet[setId] or {}
				local gIdx = #rawBySet[setId] + 1
				rawBySet[setId][gIdx] = {}
				local sPart = tonumber(sAttr.skillPart)
				local mIdx = 0
				for _, child in ipairs(skillNode) do
					if type(child) == "table" and child.elem == "Gem" then
						mIdx = mIdx + 1
						local gAttr = type(child.attrib) == "table" and child.attrib or {}
						local gPart = tonumber(gAttr.skillPart)
						local gPartCalcs = tonumber(gAttr.skillPartCalcs)
						if mIdx == 1 and sPart ~= nil then
							gPart = sPart
						end
						if gPart ~= nil or gPartCalcs ~= nil then
							rawBySet[setId][gIdx][mIdx] = { part = gPart, partCalcs = gPartCalcs }
						end
					end
				end
			end
			for _, section in ipairs(root) do
				if type(section) == "table" and section.elem == "Skills" then
					for _, node in ipairs(section) do
						if type(node) == "table" and node.elem == "Skill" then
							collectSkillNode(node, 1)
						elseif type(node) == "table" and node.elem == "SkillSet" then
							local ssId = tonumber(type(node.attrib) == "table" and node.attrib.id) or 1
							rawBySet[ssId] = rawBySet[ssId] or {}
							for _, subNode in ipairs(node) do
								collectSkillNode(subNode, ssId)
							end
						end
					end
				end
			end
			return rawBySet
		end
	end
	local skillsBody = xmlText:match("<Skills[^>]*>(.-)</Skills>") or xmlText
	local rawBySet = {}
	local function parseSkillsBlock(block, setId)
		rawBySet[setId] = {}
		local gIdx = 0
		local pos = 1
		while true do
			local sStart, sEnd, sAttrs, selfClose = block:find("<Skill%f[%s/>]([^>]-)(/?>)", pos)
			if not sStart then break end
			local hasSource = readXmlAttrValue(sAttrs, "source") ~= nil
			local sPart = tonumber(readXmlAttrValue(sAttrs, "skillPart"))
			local inner = ""
			if selfClose == "/>" then
				pos = sEnd + 1
			else
				local closeStart, closeEnd = block:find("</Skill>", sEnd + 1, true)
				if closeStart then
					inner = block:sub(sEnd + 1, closeStart - 1)
					pos = closeEnd + 1
				else
					pos = sEnd + 1
				end
			end
			if not hasSource then
				gIdx = gIdx + 1
				local mIdx = 0
				for gAttrs in inner:gmatch("<Gem%f[%s/>]([^>]-)/?>") do
					mIdx = mIdx + 1
					local gPart = tonumber(readXmlAttrValue(gAttrs, "skillPart"))
					local gPartCalcs = tonumber(readXmlAttrValue(gAttrs, "skillPartCalcs"))
					if mIdx == 1 and sPart ~= nil then
						gPart = sPart
					end
					if gPart ~= nil or gPartCalcs ~= nil then
						rawBySet[setId][gIdx] = rawBySet[setId][gIdx] or {}
						rawBySet[setId][gIdx][mIdx] = { part = gPart, partCalcs = gPartCalcs }
					end
				end
			end
		end
	end
	local hasSkillSet = false
	local ssPos = 1
	while true do
		local ssStart, ssEnd, ssAttrs, ssClose = skillsBody:find("<SkillSet%f[%s/>]([^>]-)(/?>)", ssPos)
		if not ssStart then break end
		hasSkillSet = true
		local ssId = tonumber(readXmlAttrValue(ssAttrs, "id")) or 1
		if ssClose == "/>" then
			rawBySet[ssId] = rawBySet[ssId] or {}
			ssPos = ssEnd + 1
		else
			local closeStart, closeEnd = skillsBody:find("</SkillSet>", ssEnd + 1, true)
			if closeStart then
				parseSkillsBlock(skillsBody:sub(ssEnd + 1, closeStart - 1), ssId)
				ssPos = closeEnd + 1
			else
				ssPos = ssEnd + 1
			end
		end
	end
	if not hasSkillSet then
		parseSkillsBlock(skillsBody, 1)
	end
	return rawBySet
end

local function preprocessXmlSkillParts(xmlText)
	if type(xmlText) ~= "string" or not xmlText:find("skillPart", 1, true) then
		return xmlText, nil
	end
	local rawBySet = parseRawXmlSkillParts(xmlText)
	-- Prevent PoB CalcActiveSkill.lua:289 crash when raw XML carries skillPart="0", "-1", or non-integer values.
	local cleanXml = xmlText:gsub('(skillPart[Cc]?[a-zA-Z]*=")([^"]*)(")', function(prefix, val, suffix)
		if prefix ~= 'skillPart="' and prefix ~= 'skillPartCalcs="' then
			return prefix .. val .. suffix
		end
		local n = tonumber(val)
		if not n or n < 1 or n ~= math.floor(n) then
			return prefix .. "1" .. suffix
		end
		return prefix .. val .. suffix
	end)
	cleanXml = cleanXml:gsub("(skillPart[Cc]?[a-zA-Z]*=')([^']*)(')", function(prefix, val, suffix)
		if prefix ~= "skillPart='" and prefix ~= "skillPartCalcs='" then
			return prefix .. val .. suffix
		end
		local n = tonumber(val)
		if not n or n < 1 or n ~= math.floor(n) then
			return prefix .. "1" .. suffix
		end
		return prefix .. val .. suffix
	end)
	return cleanXml, rawBySet
end

local function sanitizeGemSkillPartRange(srcInst, grantedEffect, secondaryGrantedEffect, rawEntry)
	if type(srcInst) ~= "table" then return false end
	local p1 = (type(grantedEffect) == "table" and type(grantedEffect.parts) == "table") and #grantedEffect.parts or 0
	local p2 = (type(secondaryGrantedEffect) == "table" and type(secondaryGrantedEffect.parts) == "table") and #secondaryGrantedEffect.parts or 0
	local maxParts = math.max(p1, p2)
	local changed = false
	if maxParts <= 1 then
		if srcInst.skillPart ~= nil and (type(srcInst.skillPart) ~= "number" or srcInst.skillPart < 1 or srcInst.skillPart ~= math.floor(srcInst.skillPart) or srcInst.skillPart > 1) then
			srcInst.skillPart = nil
			changed = true
		end
		if srcInst.skillPartCalcs ~= nil and (type(srcInst.skillPartCalcs) ~= "number" or srcInst.skillPartCalcs < 1 or srcInst.skillPartCalcs ~= math.floor(srcInst.skillPartCalcs) or srcInst.skillPartCalcs > 1) then
			srcInst.skillPartCalcs = nil
			changed = true
		end
		return changed
	end
	local rawPart = rawEntry and rawEntry.part or nil
	local rawPartCalcs = rawEntry and rawEntry.partCalcs or nil
	local rawPartInvalid = (rawPart ~= nil) and (rawPart < 1 or rawPart ~= math.floor(rawPart) or rawPart > maxParts)
	local rawPartCalcsInvalid = (rawPartCalcs ~= nil) and (rawPartCalcs < 1 or rawPartCalcs ~= math.floor(rawPartCalcs) or rawPartCalcs > maxParts)
	if rawPartInvalid then
		if srcInst.skillPart ~= 1 then
			srcInst.skillPart = 1
			changed = true
		end
	elseif srcInst.skillPart ~= nil then
		local v = tonumber(srcInst.skillPart)
		if not v or v < 1 or v ~= math.floor(v) or v > maxParts then
			srcInst.skillPart = 1
			changed = true
		end
	end
	if rawPartCalcsInvalid then
		if srcInst.skillPartCalcs ~= 1 then
			srcInst.skillPartCalcs = 1
			changed = true
		end
	elseif srcInst.skillPartCalcs ~= nil then
		local v = tonumber(srcInst.skillPartCalcs)
		if not v or v < 1 or v ~= math.floor(v) or v > maxParts then
			srcInst.skillPartCalcs = 1
			changed = true
		end
	end
	return changed
end

local function sanitizeBuildSkillParts(b, rawBySet)
	if not b or not b.skillsTab then return false end
	local changed = false
	local visitedLists = {}
	local function scanGroupList(list, setId)
		if type(list) ~= "table" or visitedLists[list] then return end
		visitedLists[list] = true
		local rawSet = rawBySet and rawBySet[setId] or nil
		local xmlGrpIdx = 0
		for _, grp in ipairs(list) do
			if type(grp) == "table" then
				local rawGrp = nil
				if grp.source == nil then
					xmlGrpIdx = xmlGrpIdx + 1
					rawGrp = rawSet and rawSet[xmlGrpIdx] or nil
				end
				if type(grp.gemList) == "table" then
					for mIdx, gem in ipairs(grp.gemList) do
						local ge = (gem.gemData and gem.gemData.grantedEffect) or gem.grantedEffect
						local sge = gem.gemData and gem.gemData.secondaryGrantedEffect
						local rawEntry = rawGrp and rawGrp[mIdx] or nil
						if sanitizeGemSkillPartRange(gem, ge, sge, rawEntry) then
							changed = true
						end
					end
				end
				if type(grp.displaySkillList) == "table" then
					for _, sk in ipairs(grp.displaySkillList) do
						local ae = sk and sk.activeEffect
						if ae and ae.srcInstance then
							local ge = ae.grantedEffect or (ae.gemData and ae.gemData.grantedEffect)
							local sge = ae.gemData and ae.gemData.secondaryGrantedEffect
							if sanitizeGemSkillPartRange(ae.srcInstance, ge, sge, nil) then
								changed = true
							end
						end
					end
				end
			end
		end
	end
	local activeSetId = tonumber(b.skillsTab.activeSkillSetId) or 1
	scanGroupList(b.skillsTab.socketGroupList, activeSetId)
	if type(b.skillsTab.skillSets) == "table" then
		for ssId, ss in pairs(b.skillsTab.skillSets) do
			if type(ss) == "table" then
				scanGroupList(ss.socketGroupList, tonumber(ssId) or 1)
			end
		end
	end
	return changed
end

local function findUnsupportedTreeVersionInXml(xmlText)
	if type(xmlText) ~= "string" or type(treeVersions) ~= "table" then
		return nil
	end
	for specTag in xmlText:gmatch("<Spec%s[^>]->") do
		local tv = specTag:match('treeVersion="([^"]+)"') or specTag:match("treeVersion='([^']+)'")
		if tv and tv ~= "" and not treeVersions[tv] then
			return tv
		end
	end
	return nil
end

local function loadPlayerBuildCore(xmlText, configOverrides, mainSocketGroup, skillOverrides, minionConfig, mainActiveSkill, fullDpsGroupIndices, mercenaryConfig, mainSkillPart)
	local cleanXml, rawBySet = preprocessXmlSkillParts(xmlText)
	local unsupportedTreeVer = findUnsupportedTreeVersionInXml(cleanXml)
	if unsupportedTreeVer then
		local latestVer = tostring(latestTreeVersion or "")
		local pobVer = tostring(launch and launch.versionNumber or "")
		error("POB_TREE_VERSION_UNSUPPORTED|" .. unsupportedTreeVer .. "|" .. latestVer .. "|" .. pobVer)
	end
	local capturedPopup = nil
	local origOpenMessagePopup = main and main.OpenMessagePopup or nil
	if main and type(origOpenMessagePopup) == "function" then
		main.OpenMessagePopup = function(self, title, msg, ...)
			if not capturedPopup then
				local cleanTitle = StripEscapes(tostring(title or "")):gsub("%s+", " ")
				local cleanMsg = StripEscapes(tostring(msg or "")):gsub("%s+", " ")
				capturedPopup = (cleanTitle ~= "" and (cleanTitle .. ": ") or "") .. cleanMsg
			end
			return origOpenMessagePopup(self, title, msg, ...)
		end
	end
	local setModeOk, setModeErr = pcall(function()
		main:SetMode("BUILD", false, "AdvisorBuild", cleanXml)
	end)
	if main and origOpenMessagePopup then
		main.OpenMessagePopup = origOpenMessagePopup
	end
	if not setModeOk then
		error(setModeErr)
	end
	local preFrameBuild = getBuild()
	-- When Build:Init aborts early (e.g. unsupported tree/build XML), b.abortSave stays true and
	-- UpdateClassDropdowns() never ran; calling runFrames() under launch.devMode=true would crash
	-- inside Classes/DropDownControl.lua:GetSelValueByKey on an empty classDrop.list.
	if preFrameBuild and preFrameBuild.abortSave then
		local detail = capturedPopup or "Build initialization aborted by PoB"
		error("POB_BUILD_LOAD_ABORTED|" .. detail)
	end
	runFrames(2)
	local b = getBuild()
	if not b or not b.calcsTab then
		error("PoB failed to initialize build from XML")
	end
	b._advisorRequestedNodeCount = _mech.countRequestedNodesInXml(xmlText)
	-- Enforce raw XML out-of-bounds skillPart (e.g. 999) reset to 1 so PoB CalcActiveSkill.lua:285
	-- cannot silently clamp 999 to the last part (e.g. Storm Burst Part 2 bypassing duration protection).
	if sanitizeBuildSkillParts(b, rawBySet) then
		flushBuild()
	end
	installMercenaryPerformHook(b)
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
	local mercCfg = resolveMercenaryConfigParam(minionConfig, mercenaryConfig)
	applyMercenarySupportToBuild(b, mercCfg)
	applyFullDpsOverridesToBuild(b, fullDpsGroupIndices)
	if mainSocketGroup and tonumber(mainSocketGroup) then
		local idx = tonumber(mainSocketGroup)
		local grp = b.skillsTab and b.skillsTab.socketGroupList and b.skillsTab.socketGroupList[idx]
		if grp then
			b.mainSocketGroup = idx
			if mainActiveSkill and tonumber(mainActiveSkill) and tonumber(mainActiveSkill) >= 1 then
				local aIdx = math.floor(tonumber(mainActiveSkill))
				grp.mainActiveSkill = aIdx
				grp.mainActiveSkillCalcs = aIdx
			end
		end
	end
	flushBuild()
	-- If a caller selected a multi-active group without specifying mainActiveSkill and slot 1 has 0 DPS,
	-- pick the highest-DPS active sub-skill inside that group automatically.
	if mainSocketGroup and tonumber(mainSocketGroup) and not (mainActiveSkill and tonumber(mainActiveSkill)) then
		local grp = b.skillsTab and b.skillsTab.socketGroupList and b.skillsTab.socketGroupList[b.mainSocketGroup]
		local dList = grp and grp.displaySkillList
		if type(dList) == "table" and #dList > 1 then
			local curOut = b.calcsTab and b.calcsTab.mainOutput or {}
			local curDps = math.max(
				num(curOut.CombinedDPS, num(curOut.TotalDPS, 0)),
				num(curOut.TotalDotDPS, 0),
				(curOut.Minion and num(curOut.Minion.CombinedDPS, num(curOut.Minion.TotalDPS, 0)) or 0) * math.max(1, num(curOut.ActiveMinionLimit, 1))
			)
			if curDps <= 0 then
				local bestAIdx = grp.mainActiveSkill or 1
				local bestDps = curDps
				for aIdx = 1, #dList do
					if aIdx ~= (grp.mainActiveSkill or 1) then
						grp.mainActiveSkill = aIdx
						grp.mainActiveSkillCalcs = aIdx
						flushBuild()
						local out = b.calcsTab and b.calcsTab.mainOutput or {}
						local dps = math.max(
							num(out.CombinedDPS, num(out.TotalDPS, 0)),
							num(out.TotalDotDPS, 0),
							(out.Minion and num(out.Minion.CombinedDPS, num(out.Minion.TotalDPS, 0)) or 0) * math.max(1, num(out.ActiveMinionLimit, 1))
						)
						if dps > bestDps then
							bestDps = dps
							bestAIdx = aIdx
						end
					end
				end
				grp.mainActiveSkill = bestAIdx
				grp.mainActiveSkillCalcs = bestAIdx
				flushBuild()
			end
		end
	end
	if mainSkillPart and tonumber(mainSkillPart) and tonumber(mainSkillPart) >= 1 then
		if applyMainSkillPartToBuild(b, mainSkillPart) then
			flushBuild()
		end
	end
	currentBuildXml = xmlText
	return b
end

local applyPatchToLoadedBuild

local function loadXmlIntoPoB(xmlText, configOverrides, mainSocketGroup, skillOverrides, minionConfig, mainActiveSkill, fullDpsGroupIndices, mercenaryConfig, activateUtilityFlasks, mainSkillPart)
	activeMercenaryCarryCtx = nil
	local b = loadPlayerBuildCore(xmlText, configOverrides, mainSocketGroup, skillOverrides, minionConfig, mainActiveSkill, fullDpsGroupIndices, mercenaryConfig, mainSkillPart)
	if activateUtilityFlasks == true or activateUtilityFlasks == false then
		applyPatchToLoadedBuild(b, { type = "toggleFlasks", utilityOnly = true, active = activateUtilityFlasks == true })
		flushBuild()
	end
	local mercCfg = resolveMercenaryConfigParam(minionConfig, mercenaryConfig)
	if type(mercCfg) == "table" and mercCfg.enabled == true and mercCfg.role == "carry" then
		local carryCtx = computeMercenaryCarryContext(b, mercCfg, configOverrides)
		if carryCtx then
			-- Reload player build cleanly with activeMercenaryCarryCtx attached so miscCalculator & mainOutput see live support state
			activeMercenaryCarryCtx = carryCtx
			b = loadPlayerBuildCore(xmlText, configOverrides, mainSocketGroup, skillOverrides, minionConfig, mainActiveSkill, fullDpsGroupIndices, mercenaryConfig, mainSkillPart)
			if activateUtilityFlasks == true or activateUtilityFlasks == false then
				applyPatchToLoadedBuild(b, { type = "toggleFlasks", utilityOnly = true, active = activateUtilityFlasks == true })
				flushBuild()
			end
		end
	end
	return b
end

local function isItemModLineActive(item, line)
	if type(line) ~= "table" then return false end
	if line.disabled == true then return false end
	if item and type(item.CheckModLineVariant) == "function" then
		return item:CheckModLineVariant(line) and true or false
	end
	return true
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
				if isItemModLineActive(item, line) then
					local text = StripEscapes(line.line or "")
					if text ~= "" then
						modLines[#modLines + 1] = text
						local a = text:match("^Allocates (.+)$")
						if a then anoints[#anoints + 1] = a end
					end
				end
			end
			for _, line in ipairs(item.implicitModLines or {}) do
				if isItemModLineActive(item, line) then
					local text = StripEscapes(line.line or "")
					if text ~= "" then modLines[#modLines + 1] = text end
				end
			end
			for _, line in ipairs(item.explicitModLines or {}) do
				if isItemModLineActive(item, line) then
					local text = StripEscapes(line.line or "")
					if text ~= "" then modLines[#modLines + 1] = text end
				end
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
			isTalisman = item ~= nil and (
				(item.base and item.base.subType == "Talisman")
				or (tostring(item.baseName or ""):find("Talisman", 1, true) ~= nil)
				or (tostring(item.raw or ""):find("Talisman Tier:", 1, true) ~= nil)
			) or false,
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
			local enchantMods = {}
			for _, line in ipairs(item.enchantModLines or {}) do
				if isItemModLineActive(item, line) then
					local t = StripEscapes(line.line or "")
					if t ~= "" then enchantMods[#enchantMods + 1] = t end
				end
			end
			local implicitMods = {}
			for _, line in ipairs(item.implicitModLines or {}) do
				if isItemModLineActive(item, line) then
					local t = StripEscapes(line.line or "")
					if t ~= "" then implicitMods[#implicitMods + 1] = t end
				end
			end
			local mods = {}
			for _, line in ipairs(item.explicitModLines or {}) do
				if isItemModLineActive(item, line) then
					local t = StripEscapes(line.line or "")
					if t ~= "" then mods[#mods + 1] = t end
				end
			end
			flasks[#flasks + 1] = {
				slotName = slotName,
				name = StripEscapes(item.title or item.name or ""),
				baseName = StripEscapes(item.baseName or ""),
				itemType = item.type or "",
				isTincture = (item.type == "Tincture") or (item.base ~= nil and item.base.tincture ~= nil) or false,
				active = slot.active == true,
				quality = num(item.quality, 0),
				rarity = item.rarity or "",
				isUnique = (item.rarity == "UNIQUE" or item.rarity == "RELIC"),
				enchantMods = enchantMods,
				implicitMods = implicitMods,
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
						if isItemModLineActive(item, line) then
							local t = StripEscapes(line.line or "")
							if t ~= "" then mods[#mods + 1] = t end
						end
					end
					for _, line in ipairs(item.implicitModLines or {}) do
						if isItemModLineActive(item, line) then
							local t = StripEscapes(line.line or "")
							if t ~= "" then mods[#mods + 1] = t end
						end
					end
					for _, line in ipairs(item.explicitModLines or {}) do
						if isItemModLineActive(item, line) then
							local t = StripEscapes(line.line or "")
							if t ~= "" then mods[#mods + 1] = t end
						end
					end
					local isCluster = (item.clusterJewel ~= nil) or ((item.baseName or ""):match("Cluster Jewel") ~= nil)
					local isTimeless = _timeless.isTimelessJewelItem(item)
					jewels[#jewels + 1] = {
						slotName = slotName,
						nodeId = nodeId,
						name = StripEscapes(item.title or item.name or ""),
						baseName = StripEscapes(item.baseName or ""),
						rarity = item.rarity or "",
						isUnique = (item.rarity == "UNIQUE" or item.rarity == "RELIC"),
						isCluster = isCluster,
						isTimeless = isTimeless,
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
					if isItemModLineActive(item, line) then
						local t = StripEscapes(line.line or "")
						if t ~= "" then mods[#mods + 1] = t end
					end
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

local function serializeAllocatedAscendancyPassives(b)
	local out = {}
	if not b.spec or not b.spec.allocNodes then return out end
	for id, node in pairs(b.spec.allocNodes) do
		if node and node.ascendancyName and not node.isAscendancyStart then
			out[#out + 1] = {
				id = id,
				name = node.dn or ("Node " .. tostring(id)),
				type = node.type or "Normal",
				ascendancyName = tostring(node.ascendancyName),
				stats = node.sd or {},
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

local KNOWN_LOW_MAX_LEVEL_GEMS = {
	["portal"] = 1,
	["vaal breach"] = 1,
	["detonate mines"] = 1,
	["convocation"] = 1,
	["quickstep"] = 1,
	["empower"] = 3,
	["enhance"] = 3,
	["enlighten"] = 3,
	["brand recall"] = 6,
	["blood and sand"] = 6,
	["awakened empower"] = 4,
	["awakened enhance"] = 4,
	["awakened enlighten"] = 4,
}

local function resolveGemNaturalMaxLevel(gData, ge, name)
	if gData and gData.naturalMaxLevel and num(gData.naturalMaxLevel, 0) > 0 then
		return math.floor(num(gData.naturalMaxLevel, 20))
	end
	local lower = tostring(name or ""):lower():gsub("%s+support$", ""):gsub("^%s+", ""):gsub("%s+$", "")
	if KNOWN_LOW_MAX_LEVEL_GEMS[lower] then
		return KNOWN_LOW_MAX_LEVEL_GEMS[lower]
	end
	if lower:match("^awakened%s+") then
		return 5
	end
	if gData and gData.tags and gData.tags.exceptional == true then
		return 3
	end
	if ge and type(ge.levels) == "table" then
		local maxLvl = 0
		for lvlKey in pairs(ge.levels) do
			local n = tonumber(lvlKey)
			if n and n > maxLvl then maxLvl = n end
		end
		if maxLvl > 0 and maxLvl < 20 then
			return maxLvl
		end
	end
	return 20
end

local function isCwdtGemName(name)
	if type(name) ~= "string" then return false end
	local lower = name:lower():gsub("%s+support$", ""):gsub("^%s+", ""):gsub("%s+$", "")
	return lower == "cast when damage taken"
end

local function groupHasCwdt(group)
	if not group or type(group.gemList) ~= "table" then return false end
	for _, g in ipairs(group.gemList) do
		if g.enabled ~= false then
			local n = g.nameSpec or (g.gemData and g.gemData.name) or (g.grantedEffect and g.grantedEffect.name) or ""
			if isCwdtGemName(n) then return true end
		end
	end
	return false
end

local NON_DAMAGE_UTILITY_SKILLS = {
	["portal"] = true,
	["convocation"] = true,
	["blood rage"] = true,
	["berserk"] = true,
	["detonate mines"] = true,
	["desecrate"] = true,
	["unearth"] = true,
	["enduring cry"] = true,
	["ancestral cry"] = true,
	["battlemage's cry"] = true,
	["infernal cry"] = true,
	["intimidating cry"] = true,
	["rallying cry"] = true,
	["seismic cry"] = true,
	["general's cry"] = true,
	["vengeful cry"] = true,
	["withering step"] = true,
	["phase run"] = true,
	["frost wall"] = true,
	["frost shield"] = true,
	["sigil of power"] = true,
	["sniper's mark"] = true,
	["assassin's mark"] = true,
	["poacher's mark"] = true,
	["warlord's mark"] = true,
	["alchemist's mark"] = true,
	["animate guardian"] = true,
	["summon skitterbots"] = true,
	["dash"] = true,
	["flame dash"] = true,
	["frostblink"] = true,
	["blink arrow"] = true,
	["shield charge"] = true,
	["leap slam"] = true,
	["whirling blades"] = true,
	["smoke mine"] = true,
	["lightning warp"] = true,
	["quickstep"] = true,
	["bodyswap"] = true,
	["steelskin"] = true,
	["molten shell"] = true,
	["immortal call"] = true,
	["arcane cloak"] = true,
	["bone armour"] = true,
	["molten strike"] = false,
	["righteous fire"] = false,
	["death aura"] = false,
}

local function isSkillEligibleForFullDps(ge, name, linkedSupports, hasCwdt, hasAutomation)
	if not ge or ge.support == true then return false end
	if hasCwdt or hasAutomation then return false end
	local lower = tostring(name or ge.name or ""):lower():gsub("^vaal%s+", ""):gsub("^%s+", ""):gsub("%s+$", "")
	if lower == "" then return false end
	-- Explicit damage-dealing skills that might carry Buff/Aura-adjacent tags
	if lower == "righteous fire" or lower == "death aura" or lower == "herald of agony" or lower == "herald of purity" then
		return true
	end
	if isGemReservation(ge, name) then return false end
	if gemHasSkillType(ge, "Curse") or gemHasSkillType(ge, "Hex") or gemHasSkillType(ge, "Mark") then return false end
	if gemHasSkillType(ge, "Guard") or gemHasSkillType(ge, "Offering") or gemHasSkillType(ge, "Warcry") then return false end
	if NON_DAMAGE_UTILITY_SKILLS[lower] == true then
		-- Allow 5L+ dedicated movement/utility damage setups (e.g. BAMA / Frostblink Ignite / Shield Charge)
		if (linkedSupports or 0) >= 4 and (gemHasSkillType(ge, "Damage") or gemHasSkillType(ge, "Attack") or gemHasSkillType(ge, "Spell") or gemHasSkillType(ge, "Minion")) then
			return true
		end
		return false
	end
	if gemHasSkillType(ge, "Travel") and (linkedSupports or 0) < 4 then
		return false
	end
	if gemHasSkillType(ge, "Movement") and (linkedSupports or 0) < 3 and not gemHasSkillType(ge, "DamageOverTime") then
		return false
	end
	if gemHasSkillType(ge, "Damage") or gemHasSkillType(ge, "DamageOverTime")
		or gemHasSkillType(ge, "Attack") or gemHasSkillType(ge, "Spell")
		or gemHasSkillType(ge, "Minion") or gemHasSkillType(ge, "Totem")
		or gemHasSkillType(ge, "Trap") or gemHasSkillType(ge, "Mine")
		or gemHasSkillType(ge, "Brand") or gemHasSkillType(ge, "Channelling") then
		return true
	end
	return false
end

local function groupHasAutomationOrUtilityTrigger(group)
	if not group or type(group.gemList) ~= "table" then return false end
	for _, g in ipairs(group.gemList) do
		if g.enabled ~= false then
			local n = tostring(g.nameSpec or (g.gemData and g.gemData.name) or ""):lower()
			if n:find("automation", 1, true) or n:find("call to arms", 1, true)
				or n:find("autoexertion", 1, true) or n:find("hextouch", 1, true)
				or n:find("mark on hit", 1, true) or n:find("curse on hit", 1, true) then
				return true
			end
		end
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
		local isSourceGroup = (type(group.source) == "string" and group.source ~= "")
		local isSynthetic = type(group.label) == "string" and group.label:match("^Advisor ") ~= nil
		local hasCwdt = groupHasCwdt(group)
		local hasAutomation = groupHasAutomationOrUtilityTrigger(group)
		local linkedSupports = 0
		for _, g in ipairs(group.gemList or {}) do
			if g.enabled ~= false then
				local ge = (g.gemData and g.gemData.grantedEffect) or g.grantedEffect
				if ge and ge.support == true then
					linkedSupports = linkedSupports + 1
				end
			end
		end
		local canIncludeInFullDPS = false
		for gIdx, gem in ipairs(group.gemList or {}) do
			local gData = gem.gemData
			local ge = (gData and gData.grantedEffect) or gem.grantedEffect
			local ge2 = gData and gData.secondaryGrantedEffect
			local isSupport = ge and ge.support == true or false
			local name = gem.nameSpec or (gData and gData.name) or (ge and ge.name) or ""
			local isVaal = (gData and gData.vaalGem == true) or (name:match("^Vaal ") ~= nil)
			local isReservation = (not isSupport) and (isGemReservation(ge, name) or isGemReservation(ge2, name))
			local isGuard = (not isSupport) and (gemHasSkillType(ge, "Guard") or gemHasSkillType(ge2, "Guard"))
			local isOffering = (not isSupport) and (
				gemHasSkillType(ge, "Offering")
				or gemHasSkillType(ge2, "Offering")
				or (name == "Bone Offering" or name == "Flesh Offering" or name == "Spirit Offering" or name == "Blood Offering")
			)
			local isItemGranted = isSourceGroup or (gData == nil and gem.grantedEffect ~= nil)
			local isExceptional = (gData and gData.tags and gData.tags.exceptional == true) or false
			local maxLevel = resolveGemNaturalMaxLevel(gData, ge, name)
			if not isSupport and not activeName and gem.enabled ~= false and name ~= "" then
				activeName = name
			end
			if not isSynthetic and group.enabled ~= false and group.slotEnabled ~= false and gem.enabled ~= false and not isSupport then
				if isSkillEligibleForFullDps(ge, name, linkedSupports, hasCwdt, hasAutomation)
					or (ge2 and isSkillEligibleForFullDps(ge2, name, linkedSupports, hasCwdt, hasAutomation)) then
					canIncludeInFullDPS = true
				end
			end
			gems[#gems + 1] = {
				gemIndex = gIdx,
				name = name,
				gemId = gem.gemId or "",
				level = num(gem.level, maxLevel),
				maxLevel = maxLevel,
				quality = num(gem.quality, 0),
				count = num(gem.count, 1),
				enabled = gem.enabled ~= false,
				enableGlobal1 = gem.enableGlobal1 ~= false,
				enableGlobal2 = gem.enableGlobal2 == true,
				isSupport = isSupport,
				isVaal = isVaal,
				isReservation = isReservation,
				isGuard = isGuard,
				isOffering = isOffering,
				isItemGranted = isItemGranted,
				isExceptional = isExceptional,
				isAwakened = (gData and gData.tags and gData.tags.awakened == true) or (name:match("^Awakened ") ~= nil),
			}
		end
		local activeSkills = {}
		if type(group.displaySkillList) == "table" then
			for aIdx, dSk in ipairs(group.displaySkillList) do
				local ge = dSk and dSk.activeEffect and dSk.activeEffect.grantedEffect
				local skName = (ge and ge.name) or (dSk and dSk.activeEffect and dSk.activeEffect.srcInstance and dSk.activeEffect.srcInstance.nameSpec) or ""
				if skName ~= "" then
					local effSupports = (type(dSk.effectList) == "table") and math.max(linkedSupports, #dSk.effectList - 1) or linkedSupports
					if not isSynthetic and group.enabled ~= false and group.slotEnabled ~= false and isSkillEligibleForFullDps(ge, skName, effSupports, hasCwdt, hasAutomation) then
						canIncludeInFullDPS = true
					end
					activeSkills[#activeSkills + 1] = {
						index = aIdx,
						name = skName,
						isItemGranted = isSourceGroup or (dSk.activeEffect and dSk.activeEffect.srcInstance and dSk.activeEffect.srcInstance.gemData == nil) or false,
					}
				end
			end
		end
		local mainActIdx = tonumber(group.mainActiveSkill) or 1
		local selectedActive = group.displaySkillList and (group.displaySkillList[mainActIdx] or group.displaySkillList[1])
		local selectedActiveName = selectedActive and selectedActive.activeEffect and selectedActive.activeEffect.grantedEffect and selectedActive.activeEffect.grantedEffect.name or nil
		local displayName = selectedActiveName or activeName or (group.label and group.label ~= "" and group.label) or ("技能组 #" .. idx)
		groups[#groups + 1] = {
			index = idx,
			label = (group.label and group.label ~= "" and group.label) or selectedActiveName or activeName or ("技能组 #" .. idx),
			displayName = displayName,
			activeSkillName = selectedActiveName or activeName or "",
			mainActiveSkill = mainActIdx,
			activeSkills = activeSkills,
			source = group.source or "",
			hasCwdt = hasCwdt,
			slot = group.slot or "",
			enabled = group.enabled ~= false,
			canIncludeInFullDPS = canIncludeInFullDPS,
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
		"buffFortification", "overrideFortification",
		"multiplierRage", "configResonanceCount", "configUnholyResonanceCount",
		"feedingFrenzyFeedingFrenzyActive",
		"conditionEnemyShocked", "conditionEnemyChilled", "conditionEnemyIgnited",
		"conditionEnemyIntimidated", "conditionEnemyUnnerved", "conditionEnemyCoveredInAsh",
		"multiplierWitheredStackCount", "conditionEnemyCursed",
		"conditionLeeching", "conditionLeechingLife", "conditionLeechingEnergyShield", "conditionLeechingMana",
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

local CLASSIC_MOVEMENT_SKILLS = {
	["blink arrow"] = true,
	["shield charge"] = true,
	["leap slam"] = true,
	["whirling blades"] = true,
	["frostblink"] = true,
	["flame dash"] = true,
	["dash"] = true,
	["smoke mine"] = true,
	["phase run"] = true,
	["withering step"] = true,
	["lightning warp"] = true,
	["quickstep"] = true,
	["bodyswap"] = true,
}

local function isPureMovementSkill(activeSkill, supportCount, effectiveDps)
	local ge = activeSkill and activeSkill.activeEffect and activeSkill.activeEffect.grantedEffect
	if not ge then return false end
	local nameLower = tostring(ge.name or ""):lower()
	local isClassic = CLASSIC_MOVEMENT_SKILLS[nameLower] == true
	local isTravel = gemHasSkillType(ge, "Travel")
	local isMovement = gemHasSkillType(ge, "Movement")
	if isClassic then
		-- A 5L/6L damage setup (e.g. BAMA / Ignites / Shield Charge main) with high DPS is a real main skill
		if (supportCount or 0) >= 4 and num(effectiveDps, 0) >= 80000 then
			return false
		end
		return true
	end
	if isTravel and (supportCount or 0) <= 3 and num(effectiveDps, 0) < 50000 then
		return true
	end
	if isMovement and (supportCount or 0) <= 2 and num(effectiveDps, 0) < 25000 then
		return true
	end
	return false
end

local function findBestMainSocketGroup(b)
	local bestIdx = b.mainSocketGroup or 1
	local bestActiveIdx = 1
	local bestScore = -1
	if not b.skillsTab or not b.skillsTab.socketGroupList then
		return bestIdx, bestActiveIdx
	end
	local origIdx = b.mainSocketGroup
	local origMainGroup = b.skillsTab.socketGroupList[origIdx]
	local origActiveIdx = origMainGroup and origMainGroup.mainActiveSkill or 1

	for idx, group in ipairs(b.skillsTab.socketGroupList) do
		local isSynthetic = type(group.label) == "string" and group.label:match("^Advisor ") ~= nil
		if group.enabled ~= false and group.slotEnabled ~= false and not isSynthetic then
			local groupSupportCount = 0
			local hasGemActive = false
			for _, g in ipairs(group.gemList or {}) do
				if g.enabled ~= false then
					local ge = (g.gemData and g.gemData.grantedEffect) or g.grantedEffect
					if ge then
						if ge.support then
							groupSupportCount = groupSupportCount + 1
						else
							hasGemActive = true
						end
					end
				end
			end
			local displayList = type(group.displaySkillList) == "table" and group.displaySkillList or {}
			local hasActive = hasGemActive or (#displayList > 0)
			if hasActive then
				local savedActive = group.mainActiveSkill
				local savedActiveCalcs = group.mainActiveSkillCalcs
				local subCount = math.max(1, #displayList)
				for aIdx = 1, subCount do
					b.mainSocketGroup = idx
					group.mainActiveSkill = aIdx
					group.mainActiveSkillCalcs = aIdx
					flushBuild()
					local out = b.calcsTab and b.calcsTab.mainOutput or {}
					local playerDps = num(out.CombinedDPS, num(out.TotalDPS, 0))
					local totalDot = num(out.TotalDotDPS, 0)
					if playerDps <= 0 and totalDot > 0 then
						playerDps = totalDot
					end
					local dotCap = num(b.data and b.data.misc and b.data.misc.DotDpsCap, 35791394.1)
					local candPlayer = b.calcsTab and b.calcsTab.mainEnv and b.calcsTab.mainEnv.player or nil
					local totemMeta = computeTotemScalingAndDurationMeta(out, b, candPlayer, dotCap, playerDps, num(out.CombinedDPS, 0))
					if totemMeta.scaled and totemMeta.totalDps > playerDps then
						playerDps = totemMeta.totalDps
					end
					local minionDps = out.Minion and num(out.Minion.CombinedDPS, num(out.Minion.TotalDPS, 0)) or 0
					local minionMult = math.max(1, num(out.ActiveMinionLimit, 1))
					local effectiveDps = math.max(playerDps, minionDps * minionMult)

					local curDisplayList = type(group.displaySkillList) == "table" and group.displaySkillList or displayList
					local activeSkill = curDisplayList[aIdx] or curDisplayList[1]
					local linkedSupports = groupSupportCount
					if activeSkill and type(activeSkill.effectList) == "table" then
						local effectSupports = math.max(0, #activeSkill.effectList - 1)
						if effectSupports > linkedSupports then
							linkedSupports = effectSupports
						end
					end
					local moveMult = isPureMovementSkill(activeSkill, linkedSupports, effectiveDps) and 0.05 or 1.0
					-- Favor linked main skills slightly when DPS is close or utility spells have minor proc DPS
					local score = effectiveDps * (1 + linkedSupports * 0.15) * moveMult
					if score > bestScore then
						bestScore = score
						bestIdx = idx
						bestActiveIdx = aIdx
					end
				end
				group.mainActiveSkill = savedActive
				group.mainActiveSkillCalcs = savedActiveCalcs
			end
		end
	end
	b.mainSocketGroup = origIdx
	if origMainGroup then
		origMainGroup.mainActiveSkill = origActiveIdx
		origMainGroup.mainActiveSkillCalcs = origActiveIdx
	end
	flushBuild()
	-- For Luminary / Mercenary Carry builds with negligible player DPS (< 50k), prefer an active Link skill
	-- (Flame Link / Destructive Link) over a 100-DPS Animate Guardian or utility Shield Charge.
	local ascendLower = tostring((b.spec and b.spec.curAscendClassName) or ""):lower()
	if bestScore < 50000 and (ascendLower == "luminary" or activeMercenaryCarryCtx ~= nil) then
		for idx, group in ipairs(b.skillsTab.socketGroupList) do
			local isSynthetic = type(group.label) == "string" and group.label:match("^Advisor ") ~= nil
			if group.enabled ~= false and group.slotEnabled ~= false and not isSynthetic then
				local dList = type(group.displaySkillList) == "table" and group.displaySkillList or {}
				for aIdx, sk in ipairs(dList) do
					local ge = sk and sk.activeEffect and sk.activeEffect.grantedEffect
					local gName = tostring(ge and ge.name or ""):lower()
					if gName == "flame link" or gName == "destructive link" or gName == "intuitive link" then
						return idx, aIdx
					end
				end
			end
		end
	end
	return bestIdx, bestActiveIdx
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

local function serializeCurseProfile(b)
	local env = b and b.calcsTab and b.calcsTab.mainEnv or nil
	local player = env and env.player or nil
	local modDB = player and player.modDB or nil
	local output = (b and b.calcsTab and b.calcsTab.mainOutput) or (player and player.output) or {}
	local configInput = (env and env.configInput) or (b and b.configTab and b.configTab.input) or {}

	local curseLimitIsPowerCharges = (modDB and modDB:Flag(nil, "CurseLimitIsMaximumPowerCharges") == true) or false
	local noCurseLimit = (modDB and (modDB:Flag(nil, "NoCurseLimit") == true or modDB:Flag(nil, "CursesIgnoreHexLimit") == true)) or false
	local limit = num(output.EnemyCurseLimit, 0)
	if limit <= 0 and modDB then
		if curseLimitIsPowerCharges then
			limit = num(output.PowerChargesMax, num(modDB:Sum("BASE", nil, "PowerChargesMax"), 3))
		else
			limit = num(modDB:Sum("BASE", nil, "EnemyCurseLimit"), 1)
		end
	end
	if limit <= 0 then limit = 1 end

	local seen = {}
	local activeCurses = {}
	local function addCurse(name, isMark, source)
		if type(name) ~= "string" or name == "" then return end
		local key = name:lower()
		if seen[key] then return end
		seen[key] = true
		activeCurses[#activeCurses + 1] = {
			name = name,
			isMark = isMark == true,
			source = source or "skill",
		}
	end

	-- 1. Enabled enemy-targeting curses/marks from activeSkillList (includes active gems & item on-hit curses)
	if player and type(player.activeSkillList) == "table" then
		for _, activeSkill in ipairs(player.activeSkillList) do
			local sg = activeSkill and activeSkill.socketGroup
			local isSynthetic = sg and type(sg.label) == "string" and sg.label:match("^Advisor ") ~= nil
			local groupOk = (not sg) or (sg.enabled ~= false and sg.slotEnabled ~= false)
			if activeSkill and groupOk and not isSynthetic and type(activeSkill.buffList) == "table" then
				local isMark = activeSkill.skillTypes and SkillType and activeSkill.skillTypes[SkillType.Mark] == true or false
				local isAura = activeSkill.skillTypes and SkillType and activeSkill.skillTypes[SkillType.Aura] == true or false
				local ignoreHexLimit = (not isMark) and (
					(modDB and modDB:Flag(activeSkill.skillCfg, "CursesIgnoreHexLimit") == true)
					or (activeSkill.skillData and activeSkill.skillData.ignoreHexLimit == true)
				)
				local selfOnlyAura = isAura and (
					(modDB and modDB:Flag(nil, "SelfAurasOnlyAffectYou") == true)
					or (activeSkill.skillModList and activeSkill.skillModList:Flag(activeSkill.skillCfg, "SelfAurasAffectYouAndLinkedTarget") == true)
				)
				local srcType = (sg and type(sg.source) == "string" and sg.source ~= "") and "item" or "skill"
				for _, buff in ipairs(activeSkill.buffList) do
					if buff and (buff.type == "Curse" or buff.type == "CurseBuff") and type(buff.name) == "string" and buff.name ~= "" then
						local boTKey = "balanceOfTerrorSelfCast" .. buff.name:gsub(" ", "")
						local skipBoT = (not isMark) and (configInput[boTKey] == true)
						if not skipBoT and not ignoreHexLimit and not selfOnlyAura then
							addCurse(buff.name, isMark, srcType)
						end
					end
				end
			end
		end
	end

	-- 2. ExtraCurse list mods (e.g. flask curse auras), strictly excluding self-curses (applyToPlayer == true, e.g. Soul Mantle)
	if modDB and b and b.data and b.data.skills then
		for _, value in ipairs(modDB:List(nil, "ExtraCurse") or {}) do
			if type(value) == "table" and not value.applyToPlayer and value.skillId then
				local ge = b.data.skills[value.skillId]
				if ge and type(ge.name) == "string" and ge.name ~= "" then
					local isMark = ge.skillTypes and SkillType and ge.skillTypes[SkillType.Mark] == true or false
					addCurse(ge.name, isMark, "mod")
				end
			end
		end
	end

	table.sort(activeCurses, function(a, b2) return a.name < b2.name end)
	return {
		limit = math.floor(limit),
		curseLimitIsPowerCharges = curseLimitIsPowerCharges,
		noCurseLimit = noCurseLimit,
		activeCurses = activeCurses,
	}
end

local function isClusterJewelIncEffect(jewel)
	if not jewel then return false end
	if jewel.jewelData and num(jewel.jewelData.clusterJewelIncEffect, 0) > 0 then
		return true
	end
	for _, list in ipairs({ jewel.explicitModLines, jewel.implicitModLines, jewel.enchantModLines }) do
		if type(list) == "table" then
			for _, line in ipairs(list) do
				local text = StripEscapes(type(line) == "table" and (line.line or "") or tostring(line or "")):lower()
				if text:find("increased effect of small passive skills", 1, true) then
					return true
				end
			end
		end
	end
	return false
end

local function findRedundantSmallPassivesInSubgraph(subGraph, allocNodes, parentSocketId)
	if not subGraph or type(subGraph.nodes) ~= "table" or not subGraph.entranceNode then
		return nil
	end
	local entrance = subGraph.entranceNode
	if not entrance or not entrance.id or not allocNodes[entrance.id] then
		return nil
	end

	local clusterNodeSet = {}
	local allocInCluster = {}
	for _, node in ipairs(subGraph.nodes) do
		if node and node.id then
			clusterNodeSet[node.id] = node
			if allocNodes[node.id] then
				allocInCluster[node.id] = node
			end
		end
	end

	-- Required nodes: entrance + all allocated Notables, Sockets, Keystones,
	-- plus any allocated node connecting out of this cluster (other than parentSocket).
	local requiredSet = { [entrance.id] = true }
	local nonEntranceRequiredCount = 0
	local notableNames = {}
	for nid, node in pairs(allocInCluster) do
		local isReq = (nid == entrance.id)
			or (node.type == "Notable")
			or (node.type == "Socket")
			or (node.type == "Keystone")
		if not isReq then
			for _, linked in ipairs(node.linked or {}) do
				if linked and linked.id and linked.id ~= parentSocketId and not clusterNodeSet[linked.id] and allocNodes[linked.id] then
					isReq = true
					break
				end
			end
		end
		if isReq then
			if not requiredSet[nid] then
				requiredSet[nid] = true
				nonEntranceRequiredCount = nonEntranceRequiredCount + 1
			end
			if node.type == "Notable" and node.dn and node.dn ~= "" then
				notableNames[#notableNames + 1] = node.dn
			end
		end
	end
	if nonEntranceRequiredCount < 1 then
		return nil
	end

	local removable = {}
	for nid, node in pairs(allocInCluster) do
		if node.type == "Normal" and not requiredSet[nid] then
			removable[#removable + 1] = node
		end
	end
	if #removable == 0 or #removable > 12 then
		return nil
	end
	table.sort(removable, function(a, b2) return (tonumber(a.id) or 0) < (tonumber(b2.id) or 0) end)

	local totalRequired = 0
	for _ in pairs(requiredSet) do totalRequired = totalRequired + 1 end

	local function allRequiredConnected(allowedSet)
		local visited = { [entrance.id] = true }
		local queue = { entrance }
		local head = 1
		local reqReached = 1
		while head <= #queue do
			local cur = queue[head]
			head = head + 1
			for _, nb in ipairs(cur.linked or {}) do
				if nb and nb.id and allowedSet[nb.id] and not visited[nb.id] then
					visited[nb.id] = true
					if requiredSet[nb.id] then
						reqReached = reqReached + 1
					end
					queue[#queue + 1] = nb
				end
			end
		end
		return reqReached == totalRequired
	end

	-- Exact minimum-keep search: find smallest subset of `removable` needed to connect all `requiredSet`.
	local chosenKeep = nil
	local function searchKeep(startIdx, needCount, currentAllowed)
		if needCount == 0 then
			if allRequiredConnected(currentAllowed) then
				chosenKeep = {}
				for k, v in pairs(currentAllowed) do
					if v then chosenKeep[k] = true end
				end
				return true
			end
			return false
		end
		local maxStart = #removable - needCount + 1
		for i = startIdx, maxStart do
			local rNode = removable[i]
			currentAllowed[rNode.id] = true
			if searchKeep(i + 1, needCount - 1, currentAllowed) then
				return true
			end
			currentAllowed[rNode.id] = nil
		end
		return false
	end

	local baseAllowed = {}
	for rid in pairs(requiredSet) do baseAllowed[rid] = true end

	for k = 0, #removable - 1 do
		if searchKeep(1, k, baseAllowed) then
			break
		end
	end
	if not chosenKeep then
		return nil
	end

	local redundantIds = {}
	for _, rNode in ipairs(removable) do
		if not chosenKeep[rNode.id] then
			redundantIds[#redundantIds + 1] = rNode.id
		end
	end
	if #redundantIds == 0 then
		return nil
	end
	table.sort(notableNames)
	return {
		savedPoints = #redundantIds,
		redundantNodeIds = redundantIds,
		notableNames = notableNames,
	}
end

local function serializeJewelAudit(b)
	local emptySockets = {}
	local redundantClusters = {}
	if not b or not b.itemsTab or not b.itemsTab.slots then
		return { emptySockets = emptySockets, redundantClusters = redundantClusters }
	end

	-- 1. Allocated passive tree & cluster sub-socket jewel sockets with no jewel equipped
	if b.spec and b.spec.allocNodes then
		for nodeId, node in pairs(b.spec.allocNodes) do
			if node and node.type == "Socket" then
				local slotName = "Jewel " .. tostring(nodeId)
				local slot = b.itemsTab.slots[slotName]
				local itemId = (slot and slot.selItemId and slot.selItemId > 0) and slot.selItemId
					or (b.spec.jewels and b.spec.jewels[nodeId] or 0)
				local item = (itemId and itemId > 0 and b.itemsTab.items) and b.itemsTab.items[itemId] or nil
				if not item then
					emptySockets[#emptySockets + 1] = {
						kind = (node.expansionJewel ~= nil) and "cluster" or "tree",
						slotName = slotName,
						nodeId = nodeId,
						name = node.dn or "Jewel Socket",
					}
				end
			end
		end
	end

	-- 2. Abyssal sockets on equipped gear (verified against PoB item.abyssalSocketCount & ItemsTab Abyssal Socket slots)
	local abyssalParentSlots = { "Belt", "Helmet", "Gloves", "Boots", "Body Armour", "Weapon 1", "Weapon 2" }
	for _, parentSlotName in ipairs(abyssalParentSlots) do
		local pSlot = b.itemsTab.slots[parentSlotName]
		local pItem = pSlot and pSlot.selItemId and pSlot.selItemId > 0 and b.itemsTab.items[pSlot.selItemId] or nil
		local abCount = pItem and math.floor(num(pItem.abyssalSocketCount, 0)) or 0
		if pItem and abCount > 0 then
			for i = 1, abCount do
				local abSlotName = parentSlotName .. " Abyssal Socket " .. tostring(i)
				local abSlot = b.itemsTab.slots[abSlotName]
				local abItem = abSlot and abSlot.selItemId and abSlot.selItemId > 0 and b.itemsTab.items[abSlot.selItemId] or nil
				if abSlot and not abItem then
					emptySockets[#emptySockets + 1] = {
						kind = "abyssal",
						slotName = abSlotName,
						parentSlot = parentSlotName,
						itemName = StripEscapes(pItem.title or pItem.name or pItem.baseName or ""),
						baseName = StripEscapes(pItem.baseName or ""),
					}
				end
			end
		end
	end

	table.sort(emptySockets, function(a, b2) return tostring(a.slotName) < tostring(b2.slotName) end)

	-- 3. Large / Medium Cluster Jewel redundant small passive pathing audit (graph connectivity proof)
	if b.spec and type(b.spec.subGraphs) == "table" and b.spec.allocNodes then
		for sgKey, subGraph in pairs(b.spec.subGraphs) do
			local parentSocket = subGraph and subGraph.parentSocket
			local parentSocketId = parentSocket and parentSocket.id
			local jewel = nil
			if parentSocketId then
				if type(b.spec.GetSocketedJewel) == "function" then
					jewel = b.spec:GetSocketedJewel(parentSocketId)
				elseif b.spec.jewels and b.spec.jewels[parentSocketId] then
					jewel = b.itemsTab.items[b.spec.jewels[parentSocketId]]
				end
			end
			if jewel and jewel.clusterJewel and jewel.clusterJewel.size ~= "Small" and not isClusterJewelIncEffect(jewel) then
				local res = findRedundantSmallPassivesInSubgraph(subGraph, b.spec.allocNodes, parentSocketId)
				if res and res.savedPoints >= 1 then
					local skillName = ""
					if jewel.clusterJewel.skills and jewel.clusterJewelSkill and jewel.clusterJewel.skills[jewel.clusterJewelSkill] then
						skillName = jewel.clusterJewel.skills[jewel.clusterJewelSkill].name or ""
					end
					redundantClusters[#redundantClusters + 1] = {
						subGraphId = sgKey,
						parentSocketId = parentSocketId,
						clusterSize = jewel.clusterJewel.size,
						jewelName = StripEscapes(jewel.title or jewel.name or jewel.baseName or ""),
						baseName = StripEscapes(jewel.baseName or ""),
						clusterSkill = skillName,
						totalNodes = num(jewel.clusterJewelNodeCount, #subGraph.nodes),
						savedPoints = res.savedPoints,
						redundantNodeIds = res.redundantNodeIds,
						notableNames = res.notableNames,
					}
				end
			end
		end
	end
	table.sort(redundantClusters, function(a, b2) return (tonumber(a.parentSocketId) or 0) < (tonumber(b2.parentSocketId) or 0) end)

	return {
		emptySockets = emptySockets,
		redundantClusters = redundantClusters,
	}
end

local function collectFullDpsGroupBreakdown(b, metrics, skills)
	local fullDpsSkills = {}
	local altTriggerProfile = nil
	if not b or not b.skillsTab or type(b.skillsTab.socketGroupList) ~= "table" then
		return fullDpsSkills, altTriggerProfile
	end
	local includedGroups = {}
	for _, g in ipairs(skills or {}) do
		if g.enabled and g.includeInFullDPS then
			includedGroups[#includedGroups + 1] = g
		end
	end
	if #includedGroups == 0 then
		return fullDpsSkills, altTriggerProfile
	end

	local origMainIdx = b.mainSocketGroup
	local totalFullDps = num(metrics and metrics.fullDps, num(metrics and metrics.primaryDps, 0))
	local needTriggerFallback = not (metrics and metrics.triggerProfile and metrics.triggerProfile.isApplicable == true)
	local rawItems = {}
	local rawSum = 0

	if #includedGroups >= 2 then
		for _, g in ipairs(includedGroups) do
			b.mainSocketGroup = g.index
			flushBuild()
			local gOut = b.calcsTab and b.calcsTab.mainOutput or {}
			local gPlayer = b.calcsTab and b.calcsTab.mainEnv and b.calcsTab.mainEnv.player or nil
			local gCombined = num(gOut.CombinedDPS, 0)
			local gTotal = num(gOut.TotalDPS, 0)
			local gDot = num(gOut.TotalDotDPS, 0)
			local gPlayerDps = gCombined > 0 and gCombined or (gTotal + gDot)
			local gMinionSingle = gOut.Minion and num(gOut.Minion.CombinedDPS, num(gOut.Minion.TotalDPS, 0)) or 0
			local gMinionCount = 1
			if gMinionSingle > 0 then
				gMinionCount = resolveEffectiveMinionCount(gOut, b, gPlayer, num(gOut.ActiveMinionLimit, 0))
			end
			local gMinionDps = gMinionSingle * gMinionCount
			local isMinion = gMinionDps > gPlayerDps
			local gDps = isMinion and gMinionDps or gPlayerDps
			local gemCount = 1
			if not isMinion then
				local sgObj = b.skillsTab.socketGroupList[g.index]
				local actIdx = sgObj and tonumber(sgObj.mainActiveSkill) or 1
				local dSk = sgObj and sgObj.displaySkillList and (sgObj.displaySkillList[actIdx] or sgObj.displaySkillList[1])
				local srcCnt = dSk and dSk.activeEffect and dSk.activeEffect.srcInstance and tonumber(dSk.activeEffect.srcInstance.count)
				if srcCnt and srcCnt > 1 then
					gemCount = math.floor(srcCnt)
					gDps = gDps * gemCount
				end
			else
				gemCount = gMinionCount
			end
			if gDps > 0 then
				rawSum = rawSum + gDps
				rawItems[#rawItems + 1] = {
					groupIndex = g.index,
					name = g.displayName or g.activeSkillName or g.label,
					slot = g.slot or "",
					dps = gDps,
					count = gemCount,
					isMinion = isMinion,
				}
				if needTriggerFallback and not altTriggerProfile and totalFullDps > 0 and (gDps / totalFullDps) >= 0.15 then
					local calcsBreakdown = b.calcsTab and b.calcsTab.calcsEnv and b.calcsTab.calcsEnv.player and b.calcsTab.calcsEnv.player.breakdown or nil
					local calcsOut = (b.calcsTab and b.calcsTab.calcsOutput) or gOut
					local calcsPlayer = (b.calcsTab and b.calcsTab.calcsEnv and b.calcsTab.calcsEnv.player) or gPlayer
					local candTp = extractTriggerProfileForEnv(b, calcsOut, calcsPlayer, calcsBreakdown)
					if candTp and candTp.isApplicable then
						altTriggerProfile = candTp
					end
				end
			end
		end
		b.mainSocketGroup = origMainIdx
		flushBuild()
	else
		local g = includedGroups[1]
		if totalFullDps > 0 then
			rawSum = totalFullDps
			rawItems[#rawItems + 1] = {
				groupIndex = g.index,
				name = g.displayName or g.activeSkillName or g.label,
				slot = g.slot or "",
				dps = totalFullDps,
				count = 1,
				isMinion = false,
			}
		end
	end

	local denom = rawSum > 0 and rawSum or totalFullDps
	for _, item in ipairs(rawItems) do
		item.sharePct = denom > 0 and tonumber(string.format("%.1f", (item.dps / denom) * 100)) or 0
		fullDpsSkills[#fullDpsSkills + 1] = item
	end
	table.sort(fullDpsSkills, function(a, b2) return a.dps > b2.dps end)
	return fullDpsSkills, altTriggerProfile
end

local function buildSnapshot(b)
	local output = b.calcsTab and b.calcsTab.mainOutput or {}
	local skills = serializeSkills(b)
	local mainGroupObj = b.skillsTab and b.skillsTab.socketGroupList and b.skillsTab.socketGroupList[b.mainSocketGroup or 1] or nil
	local mainActiveSkill = mainGroupObj and (tonumber(mainGroupObj.mainActiveSkill) or 1) or 1
	local mainSkillName = ""
	if mainGroupObj and type(mainGroupObj.displaySkillList) == "table" then
		local activeSk = mainGroupObj.displaySkillList[mainActiveSkill] or mainGroupObj.displaySkillList[1]
		local ge = activeSk and activeSk.activeEffect and activeSk.activeEffect.grantedEffect
		if ge and ge.name and ge.name ~= "" then
			mainSkillName = ge.name
		end
	end
	if mainSkillName == "" then
		for _, g in ipairs(skills) do
			if g.index == b.mainSocketGroup then
				mainSkillName = (g.activeSkillName and g.activeSkillName ~= "" and g.activeSkillName) or g.label
				break
			end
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
	local mainSkillPart, mainSkillPartName, mainSkillParts = extractMainSkillParts(b, mainGroupObj, mainActiveSkill)
	local metrics = extractMetrics(output, b)
	metrics.allocatedNodeCount = allocatedCount
	metrics.requestedNodeCount = b._advisorRequestedNodeCount
	if metrics.isFullDpsMode or (metrics.fullDpsGroupCount and metrics.fullDpsGroupCount >= 1) then
		local fullDpsSkills, altTriggerProfile = collectFullDpsGroupBreakdown(b, metrics, skills)
		metrics.fullDpsSkills = fullDpsSkills
		if #fullDpsSkills > 0 then
			metrics.fullDpsSkillCount = #fullDpsSkills
		end
		if altTriggerProfile and (not metrics.triggerProfile or not metrics.triggerProfile.isApplicable) then
			metrics.triggerProfile = altTriggerProfile
		end
	else
		metrics.fullDpsSkills = {}
	end
	return {
		summary = {
			className = b.spec and b.spec.curClassName or "",
			ascendClassName = b.spec and b.spec.curAscendClassName or "",
			level = charLevel,
			remainingLevelUpPoints = remainingLevelUpPoints,
			treeVersion = b.spec and b.spec.treeVersion or "",
			mainSocketGroup = b.mainSocketGroup or 1,
			mainActiveSkill = mainActiveSkill,
			mainSkillName = mainSkillName,
			mainSkillPart = mainSkillPart,
			mainSkillPartName = mainSkillPartName,
			mainSkillParts = mainSkillParts,
			allocatedNodeCount = allocatedCount,
			requestedNodeCount = b._advisorRequestedNodeCount,
		},
		metrics = metrics,
		manaReservations = serializeManaReservations(b),
		spectreList = b.spectreList or {},
		skills = skills,
		slots = serializeSlots(b),
		flasks = serializeFlasks(b),
		jewels = serializeJewels(b),
		curseProfile = serializeCurseProfile(b),
		jewelAudit = serializeJewelAudit(b),
		allocatedPassives = serializeAllocatedPassives(b),
		allocatedAscendancyPassives = serializeAllocatedAscendancyPassives(b),
		luminaryNodes = detectLuminaryNodesInEnv(b.calcsTab and b.calcsTab.mainEnv, b),
		minionSurvivalList = _minionSurv.collectMinionSurvivalList(b),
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

applyPatchToLoadedBuild = function(b, patch)
	local pType = patch.type
	if pType == "equipItem" or pType == "equipFlask" or pType == "equipJewel" or pType == "replaceJewel" then
		local slotName = patch.slotName
		if (not slotName or slotName == "") and patch.nodeId then
			slotName = "Jewel " .. tostring(patch.nodeId)
		end
		local slot = b.itemsTab and b.itemsTab.slots and b.itemsTab.slots[slotName]
		if not slot then error("Unknown slot: " .. tostring(slotName)) end
		local curItem = slot.selItemId and slot.selItemId > 0 and b.itemsTab.items[slot.selItemId] or nil
		local newItem = new("Item"):Item(patch.rawText)
		if not newItem or not newItem.base then
			error("Invalid item raw text for slot " .. tostring(slotName))
		end
		newItem:NormaliseQuality()
		b.itemsTab:AddItem(newItem, true)
		slot:SetSelItemId(newItem.id)
		b.itemsTab:PopulateSlots()
		if _timeless.parseJewelSlotNodeId(slotName, slot) and (_timeless.itemChangesPassiveTree(curItem) or _timeless.itemChangesPassiveTree(newItem)) then
			if b.spec and b.spec.BuildAllDependsAndPaths then
				b.spec:BuildAllDependsAndPaths()
			end
		end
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
	elseif pType == "addSkillGroup" then
		if not b.skillsTab or not b.skillsTab.socketGroupList then error("SkillsTab not initialized") end
		local newGroup = {
			enabled = true,
			includeInFullDPS = false,
			mainActiveSkill = 1,
			mainActiveSkillCalcs = 1,
			label = tostring(patch.label or ""),
			slot = nil,
			gemList = {},
		}
		for _, gSpec in ipairs(patch.gems or {}) do
			local gd = findGemDataByName(b, gSpec.name or gSpec.gemName)
			if gd and not isAwakenedGem(gd, gSpec.name or gSpec.gemName) then
				local maxNat = gd.naturalMaxLevel or 20
				newGroup.gemList[#newGroup.gemList + 1] = {
					nameSpec = gd.name,
					gemData = gd,
					gemId = gd.id,
					level = math.min(tonumber(gSpec.level) or maxNat, maxNat),
					quality = math.min(tonumber(gSpec.quality) or 20, 20),
					enabled = gSpec.enabled ~= false,
					enableGlobal1 = gSpec.enableGlobal1 ~= false,
					enableGlobal2 = gSpec.enableGlobal2 == true,
					count = 1,
				}
			end
		end
		if #newGroup.gemList == 0 then
			error("No valid gems in addSkillGroup patch")
		end
		b.skillsTab.socketGroupList[#b.skillsTab.socketGroupList + 1] = newGroup
		if b.skillsTab.ProcessSocketGroup then
			pcall(b.skillsTab.ProcessSocketGroup, b.skillsTab, newGroup)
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
local BASE_PROTECTED_UTILITY_SUPPORTS = {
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
	-- Core build-defining & 3.30 Greater/exceptional utility supports
	["archmage"] = true,
	["trinity"] = true,
	["unholy trinity"] = true,
	["nightblade"] = true,
	["spellblade"] = true,
	["energy blade"] = true,
	["impending doom"] = true,
	["corrupting cry"] = true,
	["decay"] = true,
	["spell cascade"] = true,
	["devour"] = true,
	["overloaded intensity"] = true,
	["locust mine"] = true,
	["minefield"] = true,
	["cluster traps"] = true,
	["multiple traps"] = true,
	["flamewood"] = true,
	["battlemage's cry"] = true,
	["autoexertion"] = true,
	["cast when stunned"] = true,
	["cast on ward break"] = true,
	["manaforged arrows"] = true,
	["focused ballista"] = true,
	["sacred wisp"] = true,
	["trauma"] = true,
	["pinpoint"] = true,
	["blasphemy"] = true,
	["eldritch blasphemy"] = true,
	["slower projectiles"] = true,
}

local PROTECTED_UTILITY_SUPPORTS = {}
for k, v in pairs(BASE_PROTECTED_UTILITY_SUPPORTS) do
	PROTECTED_UTILITY_SUPPORTS[k] = v
end

local BASE_ALWAYS_BLACKLISTED_REPLACEMENT_SUPPORTS = {
	["cast on death"] = true,
	["cast on critical strike"] = true,
	["cast while channelling"] = true,
	["cast when damage taken"] = true,
	["cast when stunned"] = true,
	["cast on melee kill"] = true,
	["cast on ward break"] = true,
	["automation"] = true,
	["spellslinger"] = true,
	["arcanist brand"] = true,
	["battlemage's cry"] = true,
	["general's cry"] = true,
	["autoexertion"] = true,
	["manaforged arrows"] = true,
	["hextouch"] = true,
	["mark on hit"] = true,
	["curse on hit"] = true,
	["blasphemy"] = true,
	["eldritch blasphemy"] = true,
	["arrogance"] = true,
	["generosity"] = true,
	["divine blessing"] = true,
	["eternal blessing"] = true,
	["guardian's blessing"] = true,
	["call to arms"] = true,
	["urgent orders"] = true,
	["sacred wisp"] = true,
	["impending doom"] = true,
	["corrupting cry"] = true,
	-- High-risk self-harm / specialized / 3.30 handicap supports
	["sacrifice"] = true,
	["vaal sacrifice"] = true,
	["vaal temptation"] = true,
	["trauma"] = true,
	["pacifism"] = true,
	["bloodsoaked banner"] = true,
	["encumbrance"] = true,
	["constriction"] = true,
	["taxation"] = true,
	["diminishment"] = true,
	["disempower"] = true,
	["lethargy"] = true,
	["penance"] = true,
	["nullification"] = true,
	["mediocrity"] = true,
	["impotence"] = true,
	["destitution"] = true,
	["poverty"] = true,
}

local ALWAYS_BLACKLISTED_REPLACEMENT_SUPPORTS = {}
for k, v in pairs(BASE_ALWAYS_BLACKLISTED_REPLACEMENT_SUPPORTS) do
	ALWAYS_BLACKLISTED_REPLACEMENT_SUPPORTS[k] = v
end

local MINE_FORM_SUPPORTS = {
	["high-impact mine"] = true,
	["blastchain mine"] = true,
	["minefield"] = true,
	["locust mine"] = true,
	["charged mines"] = true,
}

local TRAP_FORM_SUPPORTS = {
	["trap"] = true,
	["cluster traps"] = true,
	["multiple traps"] = true,
	["charged traps"] = true,
	["advanced traps"] = true,
}

local TOTEM_FORM_SUPPORTS = {
	["spell totem"] = true,
	["ballista totem"] = true,
	["flamewood"] = true,
	["focused ballista"] = true,
	["multiple totems"] = true,
	["earthbreaker"] = true,
}

local MANA_POOL_REQUIRED_SUPPORTS = {
	["arcane surge"] = true,
	["archmage"] = true,
	["inspiration"] = true,
	["mana leech"] = true,
}

local CI_FORBIDDEN_SUPPORTS = {
	["lifetap"] = true,
	["bloodthirst"] = true,
	["sacrifice"] = true,
	["vaal sacrifice"] = true,
	["arrogance"] = true,
}

local FLAT_RESERVATION_AURAS = {
	["precision"] = true,
	["clarity"] = true,
	["vitality"] = true,
}

local function normalizeSupportGemName(gemName)
	if type(gemName) ~= "string" then return "" end
	return gemName:lower():gsub("^awakened%s+", ""):gsub("%s+support$", ""):gsub("^%s+", ""):gsub("%s+$", "")
end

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
	local norm = normalizeSupportGemName(gemName)
	local normNoGreater = norm:gsub("^greater%s+", "")
	if PROTECTED_UTILITY_SUPPORTS[norm] or PROTECTED_UTILITY_SUPPORTS[normNoGreater] then
		return true
	end
	if norm:find("multiple projectiles", 1, true) or norm:find("cast on ", 1, true)
		or norm:find("cast when ", 1, true) or norm:find("cast while ", 1, true)
		or norm:find("proliferation", 1, true) or norm:find("blessing", 1, true) then
		return true
	end
	return false
end

local function detectMainGroupForm(mainGroup, activeSkill)
	local form = { mine = false, trap = false, totem = false, brand = false }
	local flags = activeSkill and activeSkill.skillFlags or nil
	if flags then
		if flags.mine then form.mine = true end
		if flags.trap then form.trap = true end
		if flags.totem then form.totem = true end
		if flags.brand then form.brand = true end
	end
	for _, g in ipairs((mainGroup and mainGroup.gemList) or {}) do
		if g.enabled ~= false then
			local norm = normalizeSupportGemName(g.nameSpec or (g.gemData and g.gemData.name) or "")
			if MINE_FORM_SUPPORTS[norm] then form.mine = true end
			if TRAP_FORM_SUPPORTS[norm] then form.trap = true end
			if TOTEM_FORM_SUPPORTS[norm] then form.totem = true end
		end
	end
	return form
end

local function isDisallowedReplacementSupport(gd, mainGroupForm, baseMetrics)
	local rawName = gd and gd.name or ""
	local norm = normalizeSupportGemName(rawName)
	local normNoGreater = norm:gsub("^greater%s+", "")
	if norm == "" then return true end
	if ALWAYS_BLACKLISTED_REPLACEMENT_SUPPORTS[norm] or ALWAYS_BLACKLISTED_REPLACEMENT_SUPPORTS[normNoGreater] then
		return true
	end
	if norm:find("cast on ", 1, true) or norm:find("cast when ", 1, true) or norm:find("cast while ", 1, true) then
		return true
	end
	-- Form-changing supports: only allow when the skill group ALREADY uses that form
	if not mainGroupForm.mine and (MINE_FORM_SUPPORTS[norm] or MINE_FORM_SUPPORTS[normNoGreater]) then
		return true
	end
	if not mainGroupForm.trap and (TRAP_FORM_SUPPORTS[norm] or TRAP_FORM_SUPPORTS[normNoGreater]) then
		return true
	end
	if not mainGroupForm.totem and (TOTEM_FORM_SUPPORTS[norm] or TOTEM_FORM_SUPPORTS[normNoGreater]) then
		return true
	end
	if not mainGroupForm.mine and not mainGroupForm.trap and (norm == "swift assembly" or normNoGreater == "swift assembly") then
		return true
	end
	-- Resource / mechanism conflict blacklist
	local noManaPool = (baseMetrics.bloodMagic == true)
		or (num(baseMetrics.mana, 0) <= 0)
		or (not baseMetrics.eldritchBattery and num(baseMetrics.manaUnreserved, 0) <= 0)
	if noManaPool and (MANA_POOL_REQUIRED_SUPPORTS[norm] or MANA_POOL_REQUIRED_SUPPORTS[normNoGreater]) then
		return true
	end
	local isCI = (baseMetrics.chaosInoculation == true) or (num(baseMetrics.life, 0) <= 1)
	if isCI and (CI_FORBIDDEN_SUPPORTS[norm] or CI_FORBIDDEN_SUPPORTS[normNoGreater]) then
		return true
	end
	-- Bloodthirst only makes sense on Low Life builds
	if (norm == "bloodthirst" or normNoGreater == "bloodthirst") then
		local lifeTotal = num(baseMetrics.life, 0)
		local lifeUnres = num(baseMetrics.lifeUnreserved, lifeTotal)
		if lifeTotal <= 1 or lifeUnres > lifeTotal * 0.55 then
			return true
		end
	end
	return false
end

local function groupHasArrogance(group)
	if not group or type(group.gemList) ~= "table" then return false end
	for _, g in ipairs(group.gemList) do
		if g.enabled ~= false then
			local norm = normalizeSupportGemName(g.nameSpec or (g.gemData and g.gemData.name) or "")
			if norm == "arrogance" then return true end
		end
	end
	return false
end

local function resolveGroupLabel(group, idx)
	if group.label and group.label ~= "" then return group.label end
	local mainActIdx = tonumber(group.mainActiveSkill) or 1
	local selectedActive = group.displaySkillList and (group.displaySkillList[mainActIdx] or group.displaySkillList[1])
	local geSel = selectedActive and selectedActive.activeEffect and selectedActive.activeEffect.grantedEffect
	if geSel and geSel.name and geSel.name ~= "" then
		return geSel.name
	end
	for _, gem in ipairs(group.gemList or {}) do
		local ge = (gem.gemData and gem.gemData.grantedEffect) or gem.grantedEffect
		if gem.enabled ~= false and (not ge or not ge.support) then
			local n = gem.nameSpec or (gem.gemData and gem.gemData.name) or (ge and ge.name) or ""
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
	local baseMetrics = extractMetrics(calcBase, b, { isBaseline = true })
	local baseLightDM = baseMetrics.defenseMechanics
	local useFullDPS = baseMetrics.activeDpsField == "FullDPS"
	local configuredSpectres = (b and type(b.spectreList) == "table") and #b.spectreList or 0
	local upgrades = {}
	local replacements = {}

	-- 1. Level / Quality upgrades across ALL enabled socket groups (Awakened supports removed in current league)
	for gGroupIdx, group in ipairs(socketGroups) do
		local isSynthetic = type(group.label) == "string" and group.label:match("^Advisor ") ~= nil
		local isSourceGroup = type(group.source) == "string" and group.source ~= ""
		if group.enabled ~= false and group.slotEnabled ~= false and not isSynthetic and not isSourceGroup and group.gemList and #group.gemList > 0 then
			local groupLabel = resolveGroupLabel(group, gGroupIdx)
			local isMainGroup = (gGroupIdx == mainGroupIdx)
			local hasCwdt = groupHasCwdt(group)
			local hasArrogance = groupHasArrogance(group)
			for gIdx, gem in ipairs(group.gemList) do
				if gem.enabled ~= false and gem.gemData then
					local origLevel = gem.level
					local origQuality = gem.quality
					local origGemData = gem.gemData
					local origGemId = gem.gemId
					local origNameSpec = gem.nameSpec or origGemData.name or ""
					local origGe = origGemData.grantedEffect
					local origGe2 = origGemData.secondaryGrantedEffect
					local isSupport = origGe and origGe.support == true or false
					local isReservation = (not isSupport) and (isGemReservation(origGe, origNameSpec) or isGemReservation(origGe2, origNameSpec))
					local isGuard = (not isSupport) and (gemHasSkillType(origGe, "Guard") or gemHasSkillType(origGe2, "Guard"))
					local nameLower = origNameSpec:lower()
					-- Legacy Standard builds may still socket removed Awakened supports: keep import/calc compatible,
					-- but never generate upgrade recommendations targeting Awakened gems.
					if not isAwakenedGem(origGemData, origNameSpec) then
						local maxNatLevel = resolveGemNaturalMaxLevel(origGemData, origGe, origNameSpec)
						local isExceptional = (origGemData.tags and origGemData.tags.exceptional == true)
							or origNameSpec == "Empower Support" or origNameSpec == "Enhance Support" or origNameSpec == "Enlighten Support"
						local isQualityExpOnly = (nameLower == "empower support" or nameLower == "empower"
							or nameLower == "enlighten support" or nameLower == "enlighten"
							or nameLower == "enhance support" or nameLower == "enhance")

						-- Protect CWDT-linked gems (raising level breaks trigger reqLevel threshold!)
						-- and intentionally underleveled flat-reservation auras (Precision/Clarity/Vitality or Arrogance-linked)
						local skipLevelUpgrade = hasCwdt
							or (FLAT_RESERVATION_AURAS[nameLower] == true and origLevel < maxNatLevel)
							or (hasArrogance and isReservation and origLevel < maxNatLevel)

						-- Skip CWDT-linked Guard skills completely to prevent temporary shield EHP inflation
						local skipGemAll = hasCwdt and (isGuard or isCwdtGemName(origNameSpec))

						local candidates = {}
						if not skipGemAll then
							if origQuality < 20 and not (isQualityExpOnly and origLevel >= maxNatLevel) then
								candidates[#candidates + 1] = { kind = "quality20", label = origNameSpec .. " 品质升至 20%", level = origLevel, quality = 20, gemData = origGemData }
							end
							if not skipLevelUpgrade then
								if origLevel < maxNatLevel then
									candidates[#candidates + 1] = { kind = "levelMax", label = origNameSpec .. " 升至 " .. maxNatLevel .. "/20", level = maxNatLevel, quality = isQualityExpOnly and origQuality or math.max(origQuality, 20), gemData = origGemData }
								end
								if maxNatLevel == 20 and origLevel < 21 then
									candidates[#candidates + 1] = { kind = "level21", label = origNameSpec .. " 升至 21/20", level = 21, quality = math.max(origQuality, 20), gemData = origGemData }
								elseif isExceptional and maxNatLevel == 3 and origLevel < 4 then
									candidates[#candidates + 1] = { kind = "level21", label = origNameSpec .. " 升至 4/20", level = 4, quality = isQualityExpOnly and origQuality or math.max(origQuality, 20), gemData = origGemData }
								end
							end
							if origQuality < 23 and origLevel >= maxNatLevel and not isQualityExpOnly then
								candidates[#candidates + 1] = { kind = "quality23", label = origNameSpec .. " 升至 " .. origLevel .. "/23", level = origLevel, quality = 23, gemData = origGemData }
							end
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
								-- Guard skills (Steelskin/Molten Shell/Immortal Call) have temporary uptime (~25%);
								-- dampen their EHP spike so temporary shields don't hijack top upgrade recommendations.
								if isGuard and not isMainGroup and delta.ehpPct > 8 then
									delta.ehpPct = math.min(8, delta.ehpPct * 0.2)
								end
								local sc = scoreMetricsDelta(delta, objective)
								local minionSurvUpgrade = delta.minionSurvivalActive == true and (delta.minionLifePct > 1.0 or delta.minionEhpPct > 1.0)
								if sc > 0.25 or delta.dpsPct > 0.3 or delta.ehpPct > 0.3 or minionSurvUpgrade then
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

	-- 2. Support gem replacement scan on weakest non-protected support slot(s) in main group (and FullDPS groups)
	local targetGroupIndices = {}
	local targetSeen = {}
	if socketGroups[mainGroupIdx] then
		targetGroupIndices[#targetGroupIndices + 1] = mainGroupIdx
		targetSeen[mainGroupIdx] = true
	end
	if useFullDPS then
		for gGroupIdx, grp in ipairs(socketGroups) do
			local isSynthetic = type(grp.label) == "string" and grp.label:match("^Advisor ") ~= nil
			local isSourceGroup = type(grp.source) == "string" and grp.source ~= ""
			if not targetSeen[gGroupIdx] and not isSynthetic and not isSourceGroup
				and grp.enabled ~= false and grp.slotEnabled ~= false and grp.includeInFullDPS == true
				and grp.gemList and #grp.gemList > 0 then
				targetGroupIndices[#targetGroupIndices + 1] = gGroupIdx
				targetSeen[gGroupIdx] = true
				if #targetGroupIndices >= 3 then break end
			end
		end
	end

	for _, targetGroupIdx in ipairs(targetGroupIndices) do
		local mainGroup = socketGroups[targetGroupIdx]
		local isPrimaryGroup = (targetGroupIdx == mainGroupIdx)
		local mainActIdx = (mainGroup and tonumber(mainGroup.mainActiveSkill)) or 1
		local mainActiveSkill = mainGroup and mainGroup.displaySkillList and (mainGroup.displaySkillList[mainActIdx] or mainGroup.displaySkillList[1]) or nil
		local mainLinkedSupports = 0
		if mainGroup and mainGroup.gemList then
			for _, g in ipairs(mainGroup.gemList) do
				if g.enabled ~= false and g.gemData and g.gemData.grantedEffect and g.gemData.grantedEffect.support then
					mainLinkedSupports = mainLinkedSupports + 1
				end
			end
		end
		local skipReplacementForMovement = isPureMovementSkill(mainActiveSkill, mainLinkedSupports, baseMetrics.primaryDps)
			or (activeMercenaryCarryCtx ~= nil and num(baseMetrics.playerRawDps, 0) < 50000)

		if mainGroup and mainGroup.gemList and #mainGroup.gemList > 0 and not skipReplacementForMovement then
			local mainGroupLabel = resolveGroupLabel(mainGroup, targetGroupIdx)
			local mainGroupForm = detectMainGroupForm(mainGroup, mainActiveSkill)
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

			local activeEffect = mainActiveSkill and mainActiveSkill.activeEffect or nil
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
						if not isHardConstraintBroken(baseMetrics, after, configuredSpectres) then
							local delta = computeDelta(baseMetrics, after)
							local sc = scoreMetricsDelta(delta, objective)
							if sc > 1.0 then
								slotBest[#slotBest + 1] = {
									kind = "replaceSupport",
									title = "辅助替换：" .. origNameSpec .. " -> " .. gd.name .. " (" .. tostring(lvl) .. "/" .. tostring(qual) .. ")",
									groupIndex = targetGroupIdx,
									groupLabel = mainGroupLabel,
									isMainGroup = isPrimaryGroup,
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
										groupIndex = targetGroupIdx,
										gemIndex = target.gIdx,
										gemName = gd.name,
										level = lvl,
										quality = qual,
									},
								}
							end
						end
					end
				end

				for _, gd in pairs(b.data.gems) do
					local ge = gd.grantedEffect
					local isAwakened = isAwakenedGem(gd, gd.name)
					local allowGem = ge and ge.support and not (gd.tags and gd.tags.vaalgem)
						and not existingNames[gd.name]
						and not isAwakened
						and not isDisallowedReplacementSupport(gd, mainGroupForm, baseMetrics)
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
								evalReplacementCandidate(gd, resolveGemNaturalMaxLevel(gd, ge, gd.name), 20)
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
	local baseMetrics = extractMetrics(calcBase, b, { isBaseline = true })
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
	local baseAuxList = _minionSurv.collectProtectedAuxBaseline(b, 3)
	local auxDeadline = #baseAuxList > 0 and ((GetTime() or 0) + (tonumber(params.auxAuditBudgetMs) or 260)) or nil
	local trimmed = {}
	for i = 1, #candidates do
		if #trimmed >= limit then break end
		local cand = candidates[i]
		local auxBroken = false
		if #baseAuxList > 0 then
			local targetNode = b.spec.tree.nodes and b.spec.tree.nodes[cand.nodeId]
			if targetNode and auxDeadline and (GetTime() or 0) <= auxDeadline then
				local ov = { addNodes = { [targetNode] = true } }
				if amuletWithoutAnoint then
					ov.repSlotName = "Amulet"
					ov.repItem = amuletWithoutAnoint
				end
				local afterAux, timedOut = _minionSurv.evaluateAuxForOverride(b, baseAuxList, ov, auxDeadline)
				if afterAux then
					auxBroken = _minionSurv.applyAuxAuditToRecord(cand, baseAuxList, afterAux, timedOut)
				elseif timedOut then
					cand.auxAuditStatus = "timed_out"
					cand.auxAuditTimedOut = true
				end
			else
				cand.auxAuditStatus = "timed_out"
				cand.auxAuditTimedOut = true
			end
		end
		if not auxBroken then
			trimmed[#trimmed + 1] = cand
		end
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

local function isSoftProtectedPassiveNode(b, node, protectMinionDefense)
	if not node then return false end
	if node.type == "Keystone" then
		return true
	end
	if node.dn and SOFT_PROTECTED_KEYSTONES[node.dn] then
		return true
	end
	local stats = resolveNodeStats(b, node)
	if protectMinionDefense and _minionSurv.isSoftProtectedMinionDefenseNode(node, stats) then
		return true
	end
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
			or lower:find("gain elusive", 1, true)
			or lower:find("maximum rage", 1, true)
			or lower:match("gain %+?%d+ rage")
			or lower:find("rage on hit", 1, true)
			or lower:find("loss of rage", 1, true)
			or lower:find("per %d+ rage", 1, false)
			or lower:find("fortification", 1, true)
			or lower:find("fortify on melee hit", 1, true)
			or lower:find("leeched as energy shield", 1, true)
			or lower:find("leeched as life", 1, true)
			or lower:find("leeched as mana", 1, true)
			or lower:match("strike skills target %d+ additional") then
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
	local baseMetrics = extractMetrics(calcBase, b, { isBaseline = true })
	local baseLightDM = baseMetrics.defenseMechanics
	local useFullDPS = baseMetrics.activeDpsField == "FullDPS"
	local protectSpectreLimit, configuredSpectres = isSpectreLimitProtected(b, baseMetrics)
	local baseAuxList = _minionSurv.collectProtectedAuxBaseline(b, 3)
	local protectMinionDefense = (baseMetrics.minionSurvivalProtected == true) or (#baseAuxList > 0)
	local function buildPassiveCtx(removeSet, addSet)
		local ctx = {}
		if removeSet then ctx.removeNodes = removeSet end
		if addSet then ctx.addNodes = addSet end
		local touchesKeystone = false
		if type(removeSet) == "table" then
			for k, v in pairs(removeSet) do
				if v and type(k) == "table" and k.type == "Keystone" then touchesKeystone = true; break end
			end
		end
		if not touchesKeystone and type(addSet) == "table" then
			for k, v in pairs(addSet) do
				if v and type(k) == "table" and k.type == "Keystone" then touchesKeystone = true; break end
			end
		end
		if touchesKeystone or nodesMayAffectDefenseExemption(removeSet) or nodesMayAffectDefenseExemption(addSet) then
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
				if isSoftProtectedPassiveNode(b, dNode, protectMinionDefense) then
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
						-- Check core operational breaks (allow res/attr/sustain deficit to be checked later on full swap;
						-- for standalone weakNodes disallow EB/mana/CI/BM/limits!)
						local coreBroken = isHardConstraintBroken(baseMetrics, after, configuredSpectres, { ignoreAttributes = true, ignoreResists = true, ignoreSustain = true })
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
					local isDisruptiveKeystone = (linked.type == "Keystone")
						and (DISRUPTIVE_ADD_KEYSTONES[tostring(linked.dn or ""):lower()] == true)
					if not isDisruptiveKeystone and distMap[linked.id] == nil then
						local nextDist = curDist + 1
						distMap[linked.id] = nextDist
						parentMap[linked.id] = cur.id
						anchorMap[linked.id] = anchorMap[cur.id]
						if linked.type ~= "Mastery" and linked.type ~= "Keystone" and nextDist < MAX_BFS_DEPTH then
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

	-- Per-bucket budgeted Top-K auxiliary minion survivability audit (AG / Support Spectres / Golems)
	-- Each bucket gets its own guaranteed budget so swaps are never starved by weakNodes!
	local auxAuditStats = { weakAudited = 0, weakTimedOut = 0, masteryAudited = 0, masteryTimedOut = 0, swapsAudited = 0, swapsTimedOut = 0, elapsedMs = 0 }
	if #baseAuxList > 0 then
		local auxStartMs = GetTime() or 0
		local weakDeadline = auxStartMs + (tonumber(params.auxWeakBudgetMs) or 350)
		local safeWeak = {}
		for _, w in ipairs(topWeak) do
			local wn = b.spec.nodes and b.spec.nodes[w.nodeId]
			local auxBroken = false
			if wn and (GetTime() or 0) <= weakDeadline then
				local afterAux, timedOut = _minionSurv.evaluateAuxForOverride(b, baseAuxList, { removeNodes = { [wn] = true } }, weakDeadline)
				if afterAux then
					auxBroken = _minionSurv.applyAuxAuditToRecord(w, baseAuxList, afterAux, timedOut)
					if timedOut then
						auxAuditStats.weakTimedOut = auxAuditStats.weakTimedOut + 1
					else
						auxAuditStats.weakAudited = auxAuditStats.weakAudited + 1
					end
				elseif timedOut then
					w.auxAuditStatus = "timed_out"
					w.auxAuditTimedOut = true
					auxAuditStats.weakTimedOut = auxAuditStats.weakTimedOut + 1
				end
			elseif wn then
				w.auxAuditStatus = "timed_out"
				w.auxAuditTimedOut = true
				auxAuditStats.weakTimedOut = auxAuditStats.weakTimedOut + 1
			end
			if not auxBroken then
				safeWeak[#safeWeak + 1] = w
			end
		end
		topWeak = safeWeak

		local masteryDeadline = (GetTime() or 0) + (tonumber(params.auxMasteryBudgetMs) or 240)
		local safeMastery = {}
		for _, ms in ipairs(topMasterySwaps) do
			local mn = b.spec.nodes and b.spec.nodes[ms.nodeId]
			local eff = b.spec.tree and b.spec.tree.masteryEffects and b.spec.tree.masteryEffects[ms.effectId]
			local auxBroken = false
			if mn and eff and (GetTime() or 0) <= masteryDeadline then
				local effNode = buildMasteryEffectNode(b, mn, eff)
				local afterAux, timedOut = _minionSurv.evaluateAuxForOverride(b, baseAuxList, { removeNodes = { [mn] = true }, addNodes = { [effNode] = true } }, masteryDeadline)
				if afterAux then
					auxBroken = _minionSurv.applyAuxAuditToRecord(ms, baseAuxList, afterAux, timedOut)
					if timedOut then
						auxAuditStats.masteryTimedOut = auxAuditStats.masteryTimedOut + 1
					else
						auxAuditStats.masteryAudited = auxAuditStats.masteryAudited + 1
					end
				elseif timedOut then
					ms.auxAuditStatus = "timed_out"
					ms.auxAuditTimedOut = true
					auxAuditStats.masteryTimedOut = auxAuditStats.masteryTimedOut + 1
				end
			elseif mn and eff then
				ms.auxAuditStatus = "timed_out"
				ms.auxAuditTimedOut = true
				auxAuditStats.masteryTimedOut = auxAuditStats.masteryTimedOut + 1
			end
			if not auxBroken then
				safeMastery[#safeMastery + 1] = ms
			end
		end
		topMasterySwaps = safeMastery

		local swapsDeadline = (GetTime() or 0) + (tonumber(params.auxSwapsBudgetMs) or 400)
		local safeSwaps = {}
		for _, sw in ipairs(topSwaps) do
			local auxBroken = false
			if sw.patch and (GetTime() or 0) <= swapsDeadline then
				local remSet, addSet = {}, {}
				for _, rid in ipairs(sw.patch.removeNodeIds or {}) do
					local rn = b.spec.nodes and b.spec.nodes[rid]
					if rn then remSet[rn] = true end
				end
				for _, aid in ipairs(sw.patch.addNodeIds or {}) do
					local an = b.spec.nodes and b.spec.nodes[aid]
					if an then addSet[an] = true end
				end
				local afterAux, timedOut = _minionSurv.evaluateAuxForOverride(b, baseAuxList, { removeNodes = remSet, addNodes = addSet }, swapsDeadline)
				if afterAux then
					auxBroken = _minionSurv.applyAuxAuditToRecord(sw, baseAuxList, afterAux, timedOut)
					if timedOut then
						auxAuditStats.swapsTimedOut = auxAuditStats.swapsTimedOut + 1
					else
						auxAuditStats.swapsAudited = auxAuditStats.swapsAudited + 1
					end
				elseif timedOut then
					sw.auxAuditStatus = "timed_out"
					sw.auxAuditTimedOut = true
					auxAuditStats.swapsTimedOut = auxAuditStats.swapsTimedOut + 1
				end
			elseif sw.patch then
				sw.auxAuditStatus = "timed_out"
				sw.auxAuditTimedOut = true
				auxAuditStats.swapsTimedOut = auxAuditStats.swapsTimedOut + 1
			end
			if not auxBroken then
				safeSwaps[#safeSwaps + 1] = sw
			end
		end
		topSwaps = safeSwaps
		auxAuditStats.elapsedMs = math.max(0, (GetTime() or 0) - auxStartMs)
	end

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
		auxAuditSummary = #baseAuxList > 0 and auxAuditStats or nil,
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
	{ id = "explicit.stat_2866361420", line = "20% increased Armour", value = 20, label = "全局护甲百分比", scope = "globalArmourEva" },
	{ id = "explicit.stat_2106365538", line = "20% increased Evasion Rating", value = 20, label = "全局闪避百分比", scope = "globalArmourEva" },
	{ id = "explicit.stat_2748665614", line = "10% increased maximum Mana", value = 10, label = "最大魔力百分比", scope = "manaPct" },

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
	{ id = "explicit.stat_1004011302", line = "15% increased Cooldown Recovery Rate", value = 15, label = "冷却回复速率", scope = "cdrSlot" },

	-- Attributes & Accuracy
	{ id = "pseudo.pseudo_total_strength", line = "+45 to Strength", value = 45, label = "力量" },
	{ id = "pseudo.pseudo_total_dexterity", line = "+45 to Dexterity", value = 45, label = "敏捷" },
	{ id = "pseudo.pseudo_total_intelligence", line = "+45 to Intelligence", value = 45, label = "智慧" },
	{ id = "pseudo.pseudo_total_all_attributes", line = "+25 to all Attributes", value = 25, label = "全属性", scope = "allAttr" },
	{ id = "explicit.stat_734614379", line = "10% increased Strength", value = 10, label = "力量百分比", scope = "attrPct" },
	{ id = "explicit.stat_4139681126", line = "10% increased Dexterity", value = 10, label = "敏捷百分比", scope = "attrPct" },
	{ id = "explicit.stat_656461285", line = "10% increased Intelligence", value = 10, label = "智慧百分比", scope = "attrPct" },
	{ id = "explicit.stat_3143208761", line = "10% increased Attributes", value = 10, label = "全属性百分比", scope = "attrPct" },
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

	-- Damage over Time Multipliers & Faster Ailments
	{ id = "explicit.stat_3988349707", line = "+25% to Damage over Time Multiplier", value = 25, label = "持续伤害加成", scope = "dotMulti" },
	{ id = "explicit.stat_3382807662", line = "+25% to Fire Damage over Time Multiplier", value = 25, label = "火焰持续伤害加成", scope = "eleDotMulti" },
	{ id = "explicit.stat_1950806024", line = "+25% to Cold Damage over Time Multiplier", value = 25, label = "冰霜持续伤害加成", scope = "eleDotMulti" },
	{ id = "explicit.stat_4055307827", line = "+25% to Chaos Damage over Time Multiplier", value = 25, label = "混沌持续伤害加成", scope = "eleDotMulti" },
	{ id = "explicit.stat_1314617696", line = "+25% to Physical Damage over Time Multiplier", value = 25, label = "物理持续伤害加成", scope = "eleDotMulti" },
	{ id = "explicit.stat_538241406", line = "Damaging Ailments deal damage 12% faster", value = 12, label = "伤害异常加速", scope = "ailmentFaster" },
	{ id = "explicit.stat_2907156609", line = "Poisons you inflict deal Damage 15% faster", value = 15, label = "中毒伤害加速", scope = "poisonFaster" },
	{ id = "explicit.stat_2443492284", line = "Ignites you inflict deal Damage 15% faster", value = 15, label = "点燃伤害加速", scope = "igniteFaster" },
	{ id = "explicit.stat_3828375170", line = "Bleeding you inflict deals Damage 15% faster", value = 15, label = "流血伤害加速", scope = "bleedFaster" },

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
	{ id = "explicit.stat_2843100721", line = "+1 to Level of Socketed Gems", value = 1, label = "插槽内宝石等级", scope = "socketedGemsSlot" },
	{ id = "explicit.stat_2027269580", line = "+2 to Level of Socketed Bow Gems", value = 2, label = "插槽内弓类宝石等级", scope = "bowOnly" },

	-- Mercenary Carry / Luminary Support & Aura Scaling (verified official PoE Trade Stat IDs)
	{ id = "explicit.stat_1263695895", line = "20% increased Light Radius", value = 20, label = "照亮范围", scope = "lightRadiusSlot" },
	{ id = "explicit.stat_1880071428", line = "15% increased effect of Non-Curse Auras from your Skills", value = 15, label = "非诅咒光环效果", scope = "auraEffectSlot" },
	{ id = "explicit.stat_2353576063", line = "15% increased Effect of your Curses", value = 15, label = "诅咒效果", scope = "curseEffectSlot" },
	{ id = "explicit.stat_2452998583", line = "+2 to Level of Socketed Aura Gems", value = 2, label = "插槽内光环宝石等级", scope = "auraGemSlot" },

	-- Minion Specific
	{ id = "explicit.stat_1589917703", line = "Minions deal 60% increased Damage", value = 60, label = "召唤生物伤害", scope = "minionSlot" },
	{ id = "explicit.stat_3091578504", line = "Minions have 25% increased Attack and Cast Speed", value = 25, label = "召唤生物攻施速", scope = "minionSlot" },
	{ id = "explicit.stat_491450213", line = "Minions have 50% increased Critical Strike Chance", value = 50, label = "召唤生物暴击率", scope = "minionSlot" },
	{ id = "explicit.stat_1854213750", line = "Minions have +30% to Critical Strike Multiplier", value = 30, label = "召唤生物暴击伤害", scope = "minionSlot" },
	{ id = "explicit.stat_770672621", line = "Minions have 30% increased maximum Life", value = 30, label = "召唤生物最大生命", scope = "minionSlot" },
	{ id = "explicit.stat_1423639565", line = "Minions have +20% to all Elemental Resistances", value = 20, label = "召唤生物全元素抗性", scope = "minionSlot" },
	{ id = "explicit.stat_3837707023", line = "Minions have +20% to Chaos Resistance", value = 20, label = "召唤生物混沌抗性", scope = "minionSlot" },
	{ id = "explicit.stat_2479683456", line = "Minions Regenerate 2% of Life per second", value = 2, label = "召唤生物生命秒回", scope = "minionSlot" },
}

-- Regular Jewel (jewel.base) dedicated marginal stat probes (audited against CN & INTL catalogs)
local JEWEL_BASE_PROBE_MODS = {
	{ id = "explicit.stat_983749596", line = "7% increased maximum Life", value = 7, label = "最大生命百分比" },
	{ id = "explicit.stat_2482852589", line = "8% increased maximum Energy Shield", value = 8, label = "最大护盾百分比" },
	{ id = "explicit.stat_3556824919", line = "+12% to Global Critical Strike Multiplier", value = 12, label = "全局暴击伤害" },
	{ id = "explicit.stat_274716455", line = "+16% to Critical Strike Multiplier for Spell Damage", value = 16, label = "法术暴击伤害" },
	{ id = "explicit.stat_1569407745", line = "+15% to Critical Strike Multiplier with Elemental Skills", value = 15, label = "元素技能暴伤" },
	{ id = "explicit.stat_4237442815", line = "+15% to Melee Critical Strike Multiplier", value = 15, label = "近战暴击伤害" },
	{ id = "explicit.stat_681332047", line = "6% increased Attack Speed", value = 6, label = "攻击速度" },
	{ id = "explicit.stat_2891184298", line = "5% increased Cast Speed", value = 5, label = "施法速度" },
	{ id = "explicit.stat_2672805335", line = "4% increased Attack and Cast Speed", value = 4, label = "攻击与施法速度" },
	{ id = "explicit.stat_3988349707", line = "+8% to Damage over Time Multiplier", value = 8, label = "持续伤害加成" },
	{ id = "explicit.stat_3382807662", line = "+8% to Fire Damage over Time Multiplier", value = 8, label = "火焰持续伤害加成" },
	{ id = "explicit.stat_1950806024", line = "+8% to Cold Damage over Time Multiplier", value = 8, label = "冰霜持续伤害加成" },
	{ id = "explicit.stat_4055307827", line = "+8% to Chaos Damage over Time Multiplier", value = 8, label = "混沌持续伤害加成" },
	{ id = "explicit.stat_1314617696", line = "+8% to Physical Damage over Time Multiplier", value = 8, label = "物理持续伤害加成" },
	{ id = "explicit.stat_2154246560", line = "10% increased Damage", value = 10, label = "全局伤害" },
	{ id = "explicit.stat_2974417149", line = "12% increased Spell Damage", value = 12, label = "法术伤害" },
	{ id = "explicit.stat_1310194496", line = "12% increased Global Physical Damage", value = 12, label = "全局物理伤害" },
	{ id = "explicit.stat_3141070085", line = "10% increased Elemental Damage", value = 10, label = "元素伤害" },
	{ id = "explicit.stat_1589917703", line = "Minions deal 16% increased Damage", value = 16, label = "召唤生物伤害" },
	{ id = "explicit.stat_3091578504", line = "Minions have 6% increased Attack and Cast Speed", value = 6, label = "召唤生物攻施速" },
	{ id = "explicit.stat_770672621", line = "Minions have 12% increased maximum Life", value = 12, label = "召唤生物最大生命" },
	{ id = "explicit.stat_1423639565", line = "Minions have +10% to all Elemental Resistances", value = 10, label = "召唤生物全元素抗性" },
	{ id = "explicit.stat_1263695895", line = "10% increased Light Radius", value = 10, label = "照亮范围" },
	{ id = "explicit.stat_1880071428", line = "6% increased effect of Non-Curse Auras from your Skills", value = 6, label = "非诅咒光环效果" },
	{ id = "pseudo.pseudo_total_elemental_resistance", line = "+12% to all Elemental Resistances", value = 36, label = "总元素抗性" },
	{ id = "pseudo.pseudo_total_chaos_resistance", line = "+12% to Chaos Resistance", value = 12, label = "混沌抗性" },
	{ id = "pseudo.pseudo_total_strength", line = "+16 to Strength", value = 16, label = "力量" },
	{ id = "pseudo.pseudo_total_dexterity", line = "+16 to Dexterity", value = 16, label = "敏捷" },
	{ id = "pseudo.pseudo_total_intelligence", line = "+16 to Intelligence", value = 16, label = "智慧" },
}

-- Abyss Jewel (jewel.abyss) dedicated marginal stat probes (audited against CN & INTL catalogs)
local JEWEL_ABYSS_PROBE_MODS = {
	{ id = "explicit.stat_3299347043", line = "+40 to maximum Life", value = 40, label = "最大生命" },
	{ id = "explicit.stat_3489782002", line = "+40 to maximum Energy Shield", value = 40, label = "最大能量护盾" },
	{ id = "explicit.stat_1050105434", line = "+40 to maximum Mana", value = 40, label = "最大魔力" },
	{ id = "explicit.stat_3032590688", line = "Adds 8 to 14 Physical Damage to Attacks", value = 11, label = "攻击物理点伤" },
	{ id = "explicit.stat_1573130764", line = "Adds 14 to 28 Fire Damage to Attacks", value = 21, label = "攻击火焰点伤" },
	{ id = "explicit.stat_4067062424", line = "Adds 14 to 28 Cold Damage to Attacks", value = 21, label = "攻击冰霜点伤" },
	{ id = "explicit.stat_1754445556", line = "Adds 4 to 48 Lightning Damage to Attacks", value = 26, label = "攻击闪电点伤" },
	{ id = "explicit.stat_674553446", line = "Adds 14 to 24 Chaos Damage to Attacks", value = 19, label = "攻击混沌点伤" },
	{ id = "explicit.stat_1133016593", line = "Adds 14 to 28 Fire Damage to Spells", value = 21, label = "法术火焰点伤" },
	{ id = "explicit.stat_2469416729", line = "Adds 14 to 28 Cold Damage to Spells", value = 21, label = "法术冰霜点伤" },
	{ id = "explicit.stat_2831165374", line = "Adds 4 to 48 Lightning Damage to Spells", value = 26, label = "法术闪电点伤" },
	{ id = "explicit.stat_2300399854", line = "Adds 14 to 24 Chaos Damage to Spells", value = 19, label = "法术混沌点伤" },
	{ id = "explicit.stat_1585344030", line = "6% increased Attack Speed if you've dealt a Critical Strike Recently", value = 6, label = "近期暴击攻速" },
	{ id = "explicit.stat_1174076861", line = "6% increased Cast Speed if you've dealt a Critical Strike Recently", value = 6, label = "近期暴击施速" },
	{ id = "explicit.stat_2937483991", line = "+14% to Critical Strike Multiplier if you've Killed Recently", value = 14, label = "近期击杀暴伤" },
	{ id = "explicit.stat_3556824919", line = "+12% to Global Critical Strike Multiplier", value = 12, label = "全局暴击伤害" },
	{ id = "explicit.stat_412745376", line = "Minions deal 20% increased Damage if you've used a Minion Skill Recently", value = 20, label = "近期召唤物增伤" },
	{ id = "explicit.stat_4227567885", line = "Minions have 8% increased Attack and Cast Speed if you or your Minions have Killed Recently", value = 8, label = "召唤物近期攻施速" },
	{ id = "explicit.stat_1172029298", line = "Minions deal 14 to 20 additional Physical Damage", value = 17, label = "召唤物理点伤" },
	{ id = "explicit.stat_3351784991", line = "Minions deal 18 to 30 additional Fire Damage", value = 24, label = "召唤火焰点伤" },
	{ id = "explicit.stat_3152982863", line = "Minions deal 18 to 30 additional Cold Damage", value = 24, label = "召唤冰霜点伤" },
	{ id = "explicit.stat_2930653471", line = "Minions deal 6 to 48 additional Lightning Damage", value = 27, label = "召唤闪电点伤" },
	{ id = "explicit.stat_2889601781", line = "Minions deal 18 to 28 additional Chaos Damage", value = 23, label = "召唤混沌点伤" },
	{ id = "explicit.stat_770672621", line = "Minions have 12% increased maximum Life", value = 12, label = "召唤生物最大生命" },
	{ id = "explicit.stat_1423639565", line = "Minions have +10% to all Elemental Resistances", value = 10, label = "召唤生物全元素抗性" },
	{ id = "explicit.stat_2479683456", line = "Minions Regenerate 1% of Life per second", value = 1, label = "召唤生物生命秒回" },
	{ id = "explicit.stat_3680664274", line = "+6% chance to Suppress Spell Damage", value = 6, label = "法术压制率" },
	{ id = "explicit.stat_1871765599", line = "45% chance to Avoid being Shocked", value = 45, label = "避免感电" },
	{ id = "explicit.stat_1783006896", line = "45% chance to Avoid being Ignited", value = 45, label = "避免点燃" },
	{ id = "explicit.stat_1514829491", line = "45% chance to Avoid being Frozen", value = 45, label = "避免冰冻" },
	{ id = "pseudo.pseudo_total_elemental_resistance", line = "+12% to all Elemental Resistances", value = 36, label = "总元素抗性" },
	{ id = "pseudo.pseudo_total_chaos_resistance", line = "+12% to Chaos Resistance", value = 12, label = "混沌抗性" },
	{ id = "pseudo.pseudo_total_strength", line = "+16 to Strength", value = 16, label = "力量" },
	{ id = "pseudo.pseudo_total_dexterity", line = "+16 to Dexterity", value = 16, label = "敏捷" },
	{ id = "pseudo.pseudo_total_intelligence", line = "+16 to Intelligence", value = 16, label = "智慧" },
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
	if scope == "globalArmourEva" then return isAmulet or isBelt end
	if scope == "manaPct" then return isAmulet or isRing or isBelt or slotName == "Body Armour" end
	if scope == "attrPct" then return isAmulet or isBelt or slotName == "Body Armour" end
	if scope == "cdrSlot" then return isBelt or slotName == "Boots" end
	if scope == "ailmentFaster" then return slotName == "Boots" or slotName == "Gloves" or isBelt or isAmulet or isQuiver end
	if scope == "poisonFaster" then return slotName == "Boots" or slotName == "Gloves" or isRing or isAmulet or isAttackWeapon end
	if scope == "igniteFaster" then return slotName == "Boots" or slotName == "Gloves" or isRing or isAmulet or isBelt or isCasterWeapon end
	if scope == "bleedFaster" then return slotName == "Boots" or slotName == "Gloves" or isAmulet or isQuiver or isAttackWeapon end
	if scope == "bowOnly" then return isBow end
	if scope == "socketedGemsSlot" then return isBow or itemType == "Staff" or itemType == "Warstaff" or slotName == "Body Armour" end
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
	if scope == "lightRadiusSlot" then return slotName == "Helmet" or slotName == "Body Armour" or isRing or isAmulet or isWeaponSlot or isShield end
	if scope == "auraEffectSlot" then return slotName == "Body Armour" or slotName == "Helmet" or isAmulet or isShield or isWeaponSlot end
	if scope == "curseEffectSlot" then return slotName == "Helmet" or slotName == "Body Armour" or isAmulet or isRing or isWeaponSlot end
	if scope == "auraGemSlot" then return slotName == "Helmet" or slotName == "Body Armour" or slotName == "Gloves" or slotName == "Boots" or isShield end
	return true
end

local BASE_CORE_MECHANIC_UNIQUES = {
	["nimis"] = "投射物随机方向发射并返回，构筑核心机制戒指",
	["kalandra's touch"] = "镜像复制另一枚戒指的全部词缀",
	["ashes of the stars"] = "提供全技能宝石等级与品质的核心机制项链",
	["aegis aurora"] = "格挡时按护甲回复能量护盾的核心防御盾牌",
	["heatshiver"] = "冰缓/冻结额外附加高额火焰伤害的核心头盔",
	["fury valve"] = "额外投射物转化为分裂机制的核心项链",
	["kikazaru"] = "大幅降低自身所受诅咒效果的核心机制戒指",
	["soul mantle"] = "提供额外图腾、自带法术图腾与自诅咒的核心胸甲",
	["darkness enthroned"] = "双深渊珠宝槽并大幅增幅珠宝效果的核心腰带",
	["defiance of destiny"] = "受击前优先回复缺失生命的核心防猝死项链",
	["nebulis"] = "按最大冰/电抗性提供巨额元素增伤的核心武器",
	["kaom's heart"] = "以无孔换取巨额基础最大生命的核心胸甲",
	["the annihilating light"] = "牺牲抗性换取元素技能三倍伤害的核心长杖",
	["coward's legacy"] = "满血亦视作低血（配合苦痛灵曲）的核心腰带",
	["widowhail"] = "巨幅增幅箭袋全部词缀效果的核心弓",
	["ungil's harmony"] = "提供高额全局暴击率并锁非暴伤的核心项链",
	["ancient skull"] = "召唤物暴击触发低语大幅增伤与攻速的核心头盔",
	["svalinn"] = "幸运格挡与格挡触发插槽法术的核心盾牌",
	["rathpith globe"] = "按最大生命提供高额法术伤害与暴击的核心盾牌",
	["void battery"] = "+1 最大暴击球并按暴击球提供巨额法伤的核心法杖",
	["ralakesh's impatience"] = "常驻视作满暴击/狂怒/耐力球的核心鞋子",
	["badge of the brotherhood"] = "最大狂怒球等于最大暴击球的核心机制项链",
	["malachai's loop"] = "+2 最大暴击球上限的核心盾牌",
	["replica alberon's warpath"] = "力量堆叠转化为巨额混沌点伤的核心鞋子",
	["the iron fortress"] = "力量提供格挡与额外近战伤害的核心胸甲",
	["crown of eyes"] = "法术增伤按 150% 作用于攻击伤害的核心头盔",
	["the ivory tower"] = "保留生命转护盾且混沌伤优先扣魔力的核心胸甲",
	["shavronne's wrappings"] = "混沌伤害无法穿透能量护盾的低血核心胸甲",
	["ephemeral edge"] = "按最大能量护盾提供巨额闪电点伤的核心武器",
	["mageblood"] = "左侧魔法功能药剂常驻生效的核心腰带",
	["headhunter"] = "击杀稀有怪窃取词缀的核心刷图腰带",
	["chains of command"] = "击杀召唤幻化守卫武器的核心召唤胸甲",
	["arakaali's fang"] = "击杀召唤蜘蛛的核心召唤武器",
	["death's oath"] = "常驻死亡光环混沌持续伤害的核心胸甲",
	["doryani's prototype"] = "附近敌人电抗等于自身电抗且护甲承接电击的核心胸甲",
	["mahuxotl's machination"] = "内置神圣血肉等多基石联动的核心盾牌",
	["the fourth vow"] = "护甲同时减免混沌击中伤害的核心胸甲",
	["cloak of flame"] = "高额物理伤害转为火焰承伤的核心胸甲",
	["lightning coil"] = "高额物理伤害转为闪电承伤的核心胸甲",
	["dialla's malefaction"] = "按插槽颜色提供宝石等级与品质的核心胸甲",
	["crystallised omniscience"] = "三属性转化为全知并换取元素穿透与抗性的核心项链",
	["original sin"] = "全元素伤转为混沌伤且附近敌人混抗归零的核心戒指",
	["the squire"] = "副手 3 孔辅助主手单手武器技能的核心盾牌",
	["dawnbreaker"] = "高比例物理与冰电承伤转为火焰的核心盾牌",
	["sandstorm visage"] = "法术基础暴击率等于主手武器暴击率的核心头盔",
	["indigon"] = "按近期耗蓝大幅增幅法术伤害的核心头盔",
	["perseverance"] = "按护甲与闪避较低值提供攻击增伤并常驻猛攻的核心腰带",
	["replica dragonfang's flight"] = "+3 指定技能宝石等级与保留效能的核心项链",
	["skin of the lords"] = "提供+2 宝石等级、全局防御与随机基石的核心胸甲",
	["skin of the loyal"] = "提供全局宝石等级与 100% 全局防御的核心胸甲",
	["betrayal's sting"] = "额外施加双倍中毒层数的核心机制戒指",
	["leper's alms"] = "反射异常状态并放大流血/中毒持续的核心盾牌",
}

local CORE_MECHANIC_UNIQUES = {}
for k, v in pairs(BASE_CORE_MECHANIC_UNIQUES) do
	CORE_MECHANIC_UNIQUES[k] = v
end

local function lookupCoreMechanicUnique(currentItem)
	if not currentItem then return nil end
	local candidates = {}
	if type(currentItem.title) == "string" and currentItem.title ~= "" then
		candidates[#candidates + 1] = currentItem.title
	end
	if type(currentItem.name) == "string" and currentItem.name ~= "" then
		candidates[#candidates + 1] = currentItem.name
		local beforeComma = currentItem.name:match("^([^,]+),")
		if beforeComma then candidates[#candidates + 1] = beforeComma end
	end
	for _, rawName in ipairs(candidates) do
		local norm = StripEscapes(rawName):lower():gsub("^%s+", ""):gsub("%s+$", "")
		norm = norm:gsub("^foulborn%s+", "")
		if CORE_MECHANIC_UNIQUES[norm] then
			return CORE_MECHANIC_UNIQUES[norm]
		end
	end
	return nil
end

local BASE_UNIQUE_MECHANIC_PATTERNS = {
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
	"count as having maximum number of",
	"your maximum .* charges is equal to",
	"reflects your other ring",
	"projectiles return",
	"projectiles split",
	"additional projectiles.*split",
	"quality of all skill gems",
	"level of all skill gems",
	"recover .* on block",
	"chance to block .* is lucky",
	"effect of bonuses gained from your equipped quiver",
	"increased effect of .*quiver",
	"abyssal sockets?",
	"effect of socketed abyss jewels",
	"triple damage",
	"before being hit",
	"reduced effect of curses on you",
	"as extra .* damage",
	"damage cannot bypass energy shield",
	"armour also applies to ",
	"leftmost %d+ magic utility flasks",
	"modifiers to spell damage also apply to attack damage",
	"your critical strikes do not deal extra damage",
	"sacrifice .* of your life",
	"has no sockets",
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

local UNIQUE_MECHANIC_PATTERNS = {}
for i, pat in ipairs(BASE_UNIQUE_MECHANIC_PATTERNS) do
	UNIQUE_MECHANIC_PATTERNS[i] = pat
end

local appliedRulePatchFingerprint = "builtin:empty"

local function rebuildBoolMapFromBase(baseMap, patchTbl, normalizer)
	local out = {}
	for k, v in pairs(baseMap) do
		out[k] = v
	end
	if type(patchTbl) == "table" then
		if type(patchTbl.remove) == "table" then
			for _, raw in ipairs(patchTbl.remove) do
				local k = normalizer and normalizer(raw) or tostring(raw or ""):lower():gsub("^%s+", ""):gsub("%s+$", "")
				if k ~= "" then out[k] = nil end
			end
		end
		if type(patchTbl.add) == "table" then
			-- Support both array {"foo"} and object {["foo"] = ...}
			if #patchTbl.add > 0 then
				for _, raw in ipairs(patchTbl.add) do
					local k = normalizer and normalizer(raw) or tostring(raw or ""):lower():gsub("^%s+", ""):gsub("%s+$", "")
					if k ~= "" then out[k] = true end
				end
			else
				for rawKey, val in pairs(patchTbl.add) do
					if val then
						local k = normalizer and normalizer(rawKey) or tostring(rawKey or ""):lower():gsub("^%s+", ""):gsub("%s+$", "")
						if k ~= "" then out[k] = true end
					end
				end
			end
		end
	end
	return out
end

local function applyAdvisorRulePatches(params)
	params = params or {}
	local fp = tostring(params.fingerprint or "builtin:empty")
	if fp == appliedRulePatchFingerprint and params.force ~= true then
		return { ok = true, fingerprint = appliedRulePatchFingerprint, skipped = true }
	end
	local patch = type(params.patch) == "table" and params.patch or {}

	-- 1. Core mechanic uniques (map<lowerName, reason>)
	local nextCoreUniques = {}
	for k, v in pairs(BASE_CORE_MECHANIC_UNIQUES) do
		nextCoreUniques[k] = v
	end
	if type(patch.coreMechanicUniques) == "table" then
		if type(patch.coreMechanicUniques.remove) == "table" then
			for _, raw in ipairs(patch.coreMechanicUniques.remove) do
				local k = tostring(raw or ""):lower():gsub("^foulborn%s+", ""):gsub("^%s+", ""):gsub("%s+$", "")
				if k ~= "" then nextCoreUniques[k] = nil end
			end
		end
		if type(patch.coreMechanicUniques.add) == "table" then
			for rawKey, reason in pairs(patch.coreMechanicUniques.add) do
				local k = tostring(rawKey or ""):lower():gsub("^foulborn%s+", ""):gsub("^%s+", ""):gsub("%s+$", "")
				if k ~= "" and type(reason) == "string" and reason ~= "" then
					nextCoreUniques[k] = reason
				end
			end
		end
	end
	CORE_MECHANIC_UNIQUES = nextCoreUniques

	-- 2. Unique mechanic patterns (array of lowercase Lua patterns)
	local removePatternSet = {}
	if type(patch.uniqueMechanicPatterns) == "table" and type(patch.uniqueMechanicPatterns.remove) == "table" then
		for _, raw in ipairs(patch.uniqueMechanicPatterns.remove) do
			local p = tostring(raw or ""):lower():gsub("^%s+", ""):gsub("%s+$", "")
			if p ~= "" then removePatternSet[p] = true end
		end
	end
	local nextPatterns = {}
	local seenPattern = {}
	for _, pat in ipairs(BASE_UNIQUE_MECHANIC_PATTERNS) do
		if not removePatternSet[pat] and not seenPattern[pat] then
			seenPattern[pat] = true
			nextPatterns[#nextPatterns + 1] = pat
		end
	end
	if type(patch.uniqueMechanicPatterns) == "table" and type(patch.uniqueMechanicPatterns.add) == "table" then
		for _, raw in ipairs(patch.uniqueMechanicPatterns.add) do
			local p = tostring(raw or ""):lower():gsub("^%s+", ""):gsub("%s+$", "")
			if p ~= "" and not seenPattern[p] then
				seenPattern[p] = true
				nextPatterns[#nextPatterns + 1] = p
			end
		end
	end
	UNIQUE_MECHANIC_PATTERNS = nextPatterns

	-- 3. Protected utility supports & blacklisted candidate supports
	PROTECTED_UTILITY_SUPPORTS = rebuildBoolMapFromBase(
		BASE_PROTECTED_UTILITY_SUPPORTS,
		patch.protectedUtilitySupports,
		normalizeSupportGemName
	)
	ALWAYS_BLACKLISTED_REPLACEMENT_SUPPORTS = rebuildBoolMapFromBase(
		BASE_ALWAYS_BLACKLISTED_REPLACEMENT_SUPPORTS,
		patch.blacklistedCandidateSupports,
		normalizeSupportGemName
	)

	-- 4. Disruptive add keystones
	DISRUPTIVE_ADD_KEYSTONES = rebuildBoolMapFromBase(
		BASE_DISRUPTIVE_ADD_KEYSTONES,
		patch.disruptiveAddKeystones,
		nil
	)

	appliedRulePatchFingerprint = fp
	return {
		ok = true,
		fingerprint = appliedRulePatchFingerprint,
		skipped = false,
	}
end

local function classifyUniqueSlot(currentItem, baseMetrics, emptyMetrics)
	if not currentItem or not (currentItem.rarity == "UNIQUE" or currentItem.rarity == "RELIC") then
		return false, ""
	end
	local coreReason = lookupCoreMechanicUnique(currentItem)
	if coreReason then
		return true, "核心机制暗金：" .. coreReason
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
			local okMatch, matched = pcall(string.match, lower, pat)
			if okMatch and matched then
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

	local baseFlags = type(baseMetrics.mechanicFlags) == "table" and baseMetrics.mechanicFlags or {}
	local isAcrobatics = (baseFlags.acrobatics == true)
	local suppressionGap = 0
	if not isAcrobatics and baseMetrics.spellSuppressionChance >= 99.5 then
		suppressionGap = math.max(0, math.ceil(100 - emptyMetrics.spellSuppressionChance))
	end

	local hitChanceGap = 0
	local hitNotNeeded = (baseMetrics.isAttackSkill == false)
		or (baseMetrics.isMinionSkill == true)
		or (baseMetrics.cannotBeEvaded == true)
		or (baseFlags.resoluteTechnique == true)
	if not hitNotNeeded and baseMetrics.hitChance >= 99.5 and emptyMetrics.hitChance < 99.5 then
		hitChanceGap = tonumber(string.format("%.1f", math.max(0, 100 - emptyMetrics.hitChance)))
	end

	local manaReservationGap = 0
	if not baseMetrics.bloodMagic and baseMetrics.manaUnreserved >= 0 and emptyMetrics.manaUnreserved < 0 then
		manaReservationGap = math.ceil(-emptyMetrics.manaUnreserved)
	end

	local minionEleResGap = 0
	if baseMetrics.minionSurvivalKnown == true and emptyMetrics.minionSurvivalKnown == true
		and baseMetrics.minionSurvivalProtected == true and baseMetrics.hasMinionInstability ~= true then
		local mFireGap = math.max(0, math.ceil(math.min(num(baseMetrics.minionFireRes, 0), num(emptyMetrics.minionFireResMax, 75)) - num(emptyMetrics.minionFireRes, 0)))
		local mColdGap = math.max(0, math.ceil(math.min(num(baseMetrics.minionColdRes, 0), num(emptyMetrics.minionColdResMax, 75)) - num(emptyMetrics.minionColdRes, 0)))
		local mLightGap = math.max(0, math.ceil(math.min(num(baseMetrics.minionLightningRes, 0), num(emptyMetrics.minionLightningResMax, 75)) - num(emptyMetrics.minionLightningRes, 0)))
		minionEleResGap = math.max(mFireGap, mColdGap, mLightGap)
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
		minionEleResGap = minionEleResGap,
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
	if (slotGap.minionEleResGap or 0) > 0 then lines[#lines + 1] = "Minions have +" .. tostring(slotGap.minionEleResGap) .. "% to all Elemental Resistances" end
	return table.concat(lines, "\n") .. "\n"
end

local TWO_HANDED_NO_OFFHAND_TYPES = {
	["Staff"] = true,
	["Warstaff"] = true,
	["Two Handed Sword"] = true,
	["Two Handed Axe"] = true,
	["Two Handed Mace"] = true,
	["Fishing Rod"] = true,
}

local TWO_HANDED_TYPES = {
	["Bow"] = true,
	["Staff"] = true,
	["Warstaff"] = true,
	["Two Handed Sword"] = true,
	["Two Handed Axe"] = true,
	["Two Handed Mace"] = true,
	["Fishing Rod"] = true,
}

local function getForbiddenEmptySlots(b)
	local forbidden = {}
	if not b then return forbidden end
	local slots = b.itemsTab and b.itemsTab.slots or {}
	local items = b.itemsTab and b.itemsTab.items or {}
	local function getSlotItem(sName)
		local s = slots[sName]
		return s and s.selItemId and s.selItemId > 0 and items[s.selItemId] or nil
	end

	-- 1. Two-handed weapons (except Bow, which equips a Quiver in Weapon 2) cannot equip Weapon 2
	local w1Item = getSlotItem("Weapon 1")
	if w1Item and TWO_HANDED_NO_OFFHAND_TYPES[w1Item.type] then
		forbidden["Weapon 2"] = true
	end

	-- 2. Main skill strictly requiring Unarmed (e.g. Poisonous Concoction / Explosive Concoction)
	local player = b.calcsTab and b.calcsTab.mainEnv and b.calcsTab.mainEnv.player or nil
	local mainSkill = player and player.mainSkill or nil
	local mainGe = mainSkill and mainSkill.activeEffect and mainSkill.activeEffect.grantedEffect or nil
	local mainNameLower = tostring((mainGe and mainGe.name) or ""):lower()
	if mainNameLower:find("concoction", 1, true) then
		forbidden["Weapon 1"] = true
	elseif mainGe and type(mainGe.weaponTypes) == "table" and mainGe.weaponTypes["None"] == true then
		local onlyUnarmed = true
		for wt, allowed in pairs(mainGe.weaponTypes) do
			if wt ~= "None" and allowed then
				onlyUnarmed = false
				break
			end
		end
		if onlyUnarmed then
			forbidden["Weapon 1"] = true
		end
	end

	-- 3. Unarmed unique gloves (Facebreaker / Doryani's Fist)
	local glovesItem = getSlotItem("Gloves")
	if glovesItem then
		local gTitle = StripEscapes(glovesItem.title or glovesItem.name or ""):lower()
		if gTitle:find("facebreaker", 1, true) or gTitle:find("doryani's fist", 1, true) then
			forbidden["Weapon 1"] = true
		end
	end

	-- 4. Hollow Palm Technique (One With Nothing) requires empty Weapon 1, Weapon 2, and Gloves
	local hasHollowPalm = false
	if player and player.modDB and player.modDB:Flag(nil, "HollowPalmTechnique") then
		hasHollowPalm = true
	end
	if not hasHollowPalm and b.spec and b.spec.allocNodes then
		for _, node in pairs(b.spec.allocNodes) do
			if node and tostring(node.dn or ""):lower():find("hollow palm", 1, true) then
				hasHollowPalm = true
				break
			end
		end
	end
	if not hasHollowPalm and slots then
		for sName, s in pairs(slots) do
			if type(sName) == "string" and sName:find("Jewel", 1, true) then
				local it = s.selItemId and s.selItemId > 0 and items[s.selItemId] or nil
				if it and (itemTextMatchesPattern(it, "one with nothing") or itemTextMatchesPattern(it, "hollow palm")) then
					hasHollowPalm = true
					break
				end
			end
		end
	end
	if hasHollowPalm then
		forbidden["Weapon 1"] = true
		forbidden["Weapon 2"] = true
		forbidden["Gloves"] = true
	end

	return forbidden
end

local function isJewelSlotName(slotName)
	if type(slotName) ~= "string" then return false end
	return (slotName:match("^Jewel %d+$") ~= nil) or (slotName:find("Abyssal Socket", 1, true) ~= nil)
end

local function isClusterJewelItem(item)
	if not item then return false end
	return (item.clusterJewel ~= nil) or (tostring(item.baseName or ""):find("Cluster Jewel", 1, true) ~= nil)
end

local function isWatchersEyeItem(item)
	if not item then return false end
	local titleLower = StripEscapes(item.title or item.name or ""):lower()
	if titleLower:find("watcher's eye", 1, true) or titleLower:find("守望之眼", 1, true) then
		return true
	end
	if titleLower:find("sublime vision", 1, true) or titleLower:find("崇高愿景", 1, true)
		or titleLower:find("bound by destiny", 1, true) or titleLower:find("命运之缚", 1, true) then
		return false
	end
	if (item.rarity == "UNIQUE" or item.rarity == "RELIC")
		and StripEscapes(item.baseName or ""):lower() == "prismatic jewel"
		and (titleLower == "" or titleLower == "?" or titleLower == "prismatic jewel") then
		local hasAuraMod = false
		for _, line in ipairs(item.explicitModLines or {}) do
			local text = StripEscapes(type(line) == "table" and (line.line or "") or tostring(line or "")):lower()
			if text:find("aura skills other than ", 1, true)
				or text:find("influenced items are equipped", 1, true) then
				return false
			end
			if text:find("while affected by ", 1, true) or text:find("while using ", 1, true) then
				hasAuraMod = true
			end
		end
		return hasAuraMod
	end
	return false
end

local function formatRolledModLineForDisplay(modLine, text)
	local hasRange = text:match("%(%-?[%d%.]+%-%-?[%d%.]+%)") ~= nil
	if not hasRange then
		return text
	end
	local rangeVal = (type(modLine) == "table" and modLine.range ~= nil) and modLine.range or 0.5
	local scalarVal = (type(modLine) == "table") and modLine.valueScalar or nil
	if itemLib and type(itemLib.applyRange) == "function" then
		local okR, rolled = pcall(itemLib.applyRange, text, rangeVal, scalarVal)
		if okR and type(rolled) == "string" and rolled ~= "" then
			return StripEscapes(rolled)
		end
	end
	local rNum = tonumber(rangeVal) or 0.5
	return text:gsub("([%+-]?)%((%-?[%d%.]+)%-(%-?[%d%.]+)%)", function(sign, aStr, bStr)
		local a = tonumber(aStr)
		local b = tonumber(bStr)
		if not a or not b then return sign .. aStr end
		local val = a + rNum * (b - a)
		local hasDec = (aStr:find("%.", 1, true) ~= nil) or (bStr:find("%.", 1, true) ~= nil)
		local formatted = hasDec
			and (string.format("%.2f", val):gsub("0+$", ""):gsub("%.$", ""))
			or tostring(math.floor(val + 0.5))
		return sign .. formatted
	end)
end

local function collectImplicitLinesFromItem(item)
	local rawLines = {}
	local displayLines = {}
	if not item then return rawLines, displayLines end
	if type(item.implicitModLines) == "table" then
		for _, modLine in ipairs(item.implicitModLines) do
			if (type(modLine) ~= "table") or isItemModLineActive(item, modLine) then
				local text = StripEscapes(type(modLine) == "table" and (modLine.line or "") or tostring(modLine or ""))
				if text ~= "" then
					local rawLine = text
					if type(modLine) == "table" then
						if modLine.range ~= nil and rawLine:match("%(%-?[%d%.]+%-%-?[%d%.]+%)") then
							local rStr
							if type(modLine.range) == "number" then
								rStr = string.format("%.6f", modLine.range):gsub("0+$", ""):gsub("%.$", "")
							else
								rStr = tostring(modLine.range)
							end
							rawLine = "{range:" .. rStr .. "}" .. rawLine
						end
						if modLine.corruptedRange ~= nil then
							local crStr = type(modLine.corruptedRange) == "number"
								and (string.format("%.2f", modLine.corruptedRange):gsub("0+$", ""):gsub("%.$", ""))
								or tostring(modLine.corruptedRange)
							rawLine = "{corruptedRange:" .. crStr .. "}" .. rawLine
						end
						if modLine.crafted then rawLine = "{crafted}" .. rawLine end
						if modLine.synthesis then rawLine = "{synthesis}" .. rawLine end
						if modLine.unscalable then rawLine = "{unscalable}" .. rawLine end
					end
					for seg in rawLine:gmatch("[^\r\n]+") do
						if seg ~= "" then rawLines[#rawLines + 1] = seg end
					end
					local disp = formatRolledModLineForDisplay(modLine, text)
					for seg in disp:gmatch("[^\r\n]+") do
						if seg ~= "" then displayLines[#displayLines + 1] = seg end
					end
				end
			end
		end
	end
	return rawLines, displayLines
end

local function collectModLinesFromItem(item)
	local lines = {}
	if not item then return lines end
	for _, list in ipairs({ item.enchantModLines, item.implicitModLines, item.explicitModLines }) do
		if type(list) == "table" then
			for _, line in ipairs(list) do
				if (type(line) ~= "table") or isItemModLineActive(item, line) then
					local text = StripEscapes(type(line) == "table" and (line.line or "") or tostring(line or ""))
					if text ~= "" then lines[#lines + 1] = formatRolledModLineForDisplay(line, text) end
				end
			end
		end
	end
	return lines
end

local function collectOptimizableJewelDescriptors(b)
	local descriptors = {}
	if not b or not b.itemsTab or not b.itemsTab.slots then return descriptors end
	local seen = {}

	-- 1. Allocated passive tree & cluster sub-socket jewel sockets (skip Cluster Jewel parent sockets)
	if b.spec and b.spec.allocNodes then
		local nodeIds = {}
		for nodeId, node in pairs(b.spec.allocNodes) do
			if node and node.type == "Socket" then
				nodeIds[#nodeIds + 1] = nodeId
			end
		end
		table.sort(nodeIds, function(a, b2) return (tonumber(a) or 0) < (tonumber(b2) or 0) end)
		for _, nodeId in ipairs(nodeIds) do
			local node = b.spec.allocNodes[nodeId]
			local slotName = "Jewel " .. tostring(nodeId)
			local slot = b.itemsTab.slots[slotName]
			if slot and not seen[slotName] then
				seen[slotName] = true
				local itemId = (slot.selItemId and slot.selItemId > 0) and slot.selItemId
					or (b.spec.jewels and b.spec.jewels[nodeId] or 0)
				local item = (itemId and itemId > 0 and b.itemsTab.items) and b.itemsTab.items[itemId] or nil
				if not isClusterJewelItem(item) then
					descriptors[#descriptors + 1] = {
						slotName = slotName,
						slotKind = "jewel",
						jewelCategory = "base",
						nodeId = nodeId,
						isClusterSubSocket = (node.expansionJewel ~= nil),
						parentSlot = nil,
						parentItemName = "",
						socketEffectPct = 100,
						currentItem = item,
					}
				end
			end
		end
	end

	-- 2. Equipped gear Abyssal Sockets (e.g. Stygian Vise, Darkness Enthroned, Bubonic Trail, etc.)
	local abyssalParentSlots = { "Belt", "Helmet", "Gloves", "Boots", "Body Armour", "Weapon 1", "Weapon 2" }
	for _, parentSlotName in ipairs(abyssalParentSlots) do
		local pSlot = b.itemsTab.slots[parentSlotName]
		local pItem = pSlot and pSlot.selItemId and pSlot.selItemId > 0 and b.itemsTab.items[pSlot.selItemId] or nil
		local abCount = pItem and math.floor(num(pItem.abyssalSocketCount, 0)) or 0
		if pItem and abCount > 0 then
			local effMod = num(pItem.socketedJewelEffectModifier, 1)
			local effPct = math.floor(effMod * 100 + 0.5)
			for i = 1, abCount do
				local abSlotName = parentSlotName .. " Abyssal Socket " .. tostring(i)
				local abSlot = b.itemsTab.slots[abSlotName]
				if abSlot and not seen[abSlotName] then
					seen[abSlotName] = true
					local abItem = abSlot.selItemId and abSlot.selItemId > 0 and b.itemsTab.items[abSlot.selItemId] or nil
					descriptors[#descriptors + 1] = {
						slotName = abSlotName,
						slotKind = "abyss_jewel",
						jewelCategory = "abyss",
						nodeId = nil,
						isClusterSubSocket = false,
						parentSlot = parentSlotName,
						parentItemName = StripEscapes(pItem.title or pItem.name or pItem.baseName or ""),
						socketEffectPct = effPct,
						currentItem = abItem,
					}
				end
			end
		end
	end

	return descriptors
end

local function evaluateSingleJewelSlotWeight(b, desc, calcFunc, baseMetrics, baseLightDM, hasBaseExempt, useFullDPS, objective)
	local slotName = desc.slotName
	local currentItem = desc.currentItem
	local isAbyss = desc.jewelCategory == "abyss"
	local isUnique = currentItem ~= nil and (currentItem.rarity == "UNIQUE" or currentItem.rarity == "RELIC")
	local isWE = isWatchersEyeItem(currentItem)
	local defaultBase = isAbyss and "Murderous Eye Jewel" or "Crimson Jewel"
	local baseName = (currentItem and currentItem.baseName and currentItem.baseName ~= "") and currentItem.baseName or defaultBase
	local itemType = isAbyss and "AbyssJewel" or "BaseJewel"

	-- Unique jewels are protected by default (never blindly replaced with rare jewels)
	if isUnique then
		local itemTitle = StripEscapes(currentItem.title or currentItem.name or baseName)
		local reason = isWE
			and "守望之眼（三相珠宝）已受保护，请在上方「守望之眼寻优」模块中进行词缀对比与查价"
			or ("暗金珠宝「" .. itemTitle .. "」默认锁槽保护，防止破坏核心构筑机制")
		return {
			slotName = slotName,
			slotKind = desc.slotKind,
			jewelCategory = desc.jewelCategory,
			nodeId = desc.nodeId,
			isClusterSubSocket = desc.isClusterSubSocket == true,
			parentSlot = desc.parentSlot,
			parentItemName = desc.parentItemName or "",
			socketEffectPct = desc.socketEffectPct or 100,
			equipped = true,
			isEmptySocket = false,
			isUnique = true,
			isWatchersEye = isWE,
			jewelLocked = true,
			hasUniqueMechanic = true,
			uniqueMechanicReason = reason,
			itemName = itemTitle,
			baseName = baseName,
			itemType = itemType,
			slotGap = nil,
			currentContribScore = 0,
			potentialScore = 0,
			statWeights = {},
		}
	end

	local probeBase = isAbyss and "Murderous Eye Jewel" or "Crimson Jewel"
	local emptyRaw = "Rarity: RARE\nAdvisor Jewel Probe\n" .. probeBase .. "\nItem Level: 84\nImplicits: 0\n"
	local emptyItem = new("Item"):Item(emptyRaw)

	local emptyMetrics = baseMetrics
	if currentItem then
		local emptyCtx = { defenseMechanics = baseLightDM }
		if itemMayAffectDefenseExemption(currentItem) then
			emptyCtx = { overrideForDefense = { repSlotName = slotName, repItem = emptyItem } }
		end
		local okEmpty, emptyOut = pcall(calcFunc, { repSlotName = slotName, repItem = emptyItem }, useFullDPS)
		if okEmpty and emptyOut then
			emptyMetrics = extractMetrics(emptyOut, b, emptyCtx)
		end
	end
	local emptyLightDM = emptyMetrics.defenseMechanics or baseLightDM
	local emptyDelta = computeDelta(emptyMetrics, baseMetrics)
	local currentContribScore = scoreMetricsDelta(emptyDelta, objective)
	local slotGap = computeSlotGap(baseMetrics, emptyMetrics, {})

	local compRaw = buildCompensatedBaseRaw(probeBase, slotGap)
	local compItem = new("Item"):Item(compRaw)
	local okComp, compOut = pcall(calcFunc, { repSlotName = slotName, repItem = compItem }, useFullDPS)
	local compMetrics = (okComp and compOut) and extractMetrics(compOut, b, { defenseMechanics = emptyLightDM, baseMetrics = emptyMetrics }) or emptyMetrics
	local compDelta = computeDelta(compMetrics, baseMetrics)
	local marginalCurrentContrib = scoreMetricsDelta(compDelta, objective)

	local probeList = isAbyss and JEWEL_ABYSS_PROBE_MODS or JEWEL_BASE_PROBE_MODS
	local weights = {}
	local bestById = {}
	for _, probe in ipairs(probeList) do
		local testRaw = compRaw .. probe.line .. "\n"
		local testItem = new("Item"):Item(testRaw)
		local okTest, testOut = pcall(calcFunc, { repSlotName = slotName, repItem = testItem }, useFullDPS)
		if okTest and testOut then
			local testMetrics = extractMetrics(testOut, b, { defenseMechanics = emptyLightDM, baseMetrics = emptyMetrics })
			local gainOverComp = computeDelta(compMetrics, testMetrics)
			local gainScore = scoreMetricsDelta(gainOverComp, objective)
			if gainScore > 0.12 then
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

	for _, entry in pairs(bestById) do
		weights[#weights + 1] = entry
	end
	table.sort(weights, function(a, b2) return a.gainScore > b2.gainScore end)

	local top4Potential = 0
	for i = 1, math.min(#weights, 4) do
		top4Potential = top4Potential + weights[i].gainScore
	end
	local effectiveContrib = math.max(0, marginalCurrentContrib)
	local potentialScore = math.max(0, top4Potential - effectiveContrib * 0.5)
	if not currentItem then
		potentialScore = potentialScore + 25
	end

	return {
		slotName = slotName,
		slotKind = desc.slotKind,
		jewelCategory = desc.jewelCategory,
		nodeId = desc.nodeId,
		isClusterSubSocket = desc.isClusterSubSocket == true,
		parentSlot = desc.parentSlot,
		parentItemName = desc.parentItemName or "",
		socketEffectPct = desc.socketEffectPct or 100,
		equipped = currentItem ~= nil,
		isEmptySocket = currentItem == nil,
		isUnique = false,
		isWatchersEye = false,
		jewelLocked = false,
		hasUniqueMechanic = false,
		uniqueMechanicReason = "",
		itemName = currentItem and StripEscapes(currentItem.title or currentItem.name or "") or "",
		baseName = baseName,
		itemType = itemType,
		slotGap = slotGap,
		currentContribScore = tonumber(string.format("%.2f", currentContribScore)),
		potentialScore = tonumber(string.format("%.2f", potentialScore)),
		statWeights = weights,
	}
end

local function runComputeSlotWeights(b, params)
	local objective = params.objective or "balanced"
	local explicitSlots = type(params.slots) == "table" and #params.slots > 0
	local slotsToScan = explicitSlots and params.slots or {
		"Weapon 1", "Weapon 2", "Helmet", "Body Armour", "Gloves", "Boots", "Amulet", "Ring 1", "Ring 2", "Belt"
	}

	local calcFunc, calcBase = b.calcsTab:GetMiscCalculator(b)
	local baseMetrics = extractMetrics(calcBase, b, { isBaseline = true })
	local baseLightDM = baseMetrics.defenseMechanics
	local hasBaseExempt = baseLightDM and type(baseLightDM.exemptResists) == "table" and #baseLightDM.exemptResists > 0
	local useFullDPS = baseMetrics.activeDpsField == "FullDPS"
	local forbiddenEmptySlots = getForbiddenEmptySlots(b)
	local w1SlotObj = b.itemsTab and b.itemsTab.slots and b.itemsTab.slots["Weapon 1"]
	local w1Equipped = w1SlotObj and w1SlotObj.selItemId and w1SlotObj.selItemId > 0 and b.itemsTab.items[w1SlotObj.selItemId] or nil
	local results = {}
	local jewelDescriptors = collectOptimizableJewelDescriptors(b)
	local jewelDescByName = {}
	for _, jd in ipairs(jewelDescriptors) do
		jewelDescByName[jd.slotName] = jd
	end

	for _, slotName in ipairs(slotsToScan) do
		if isJewelSlotName(slotName) then
			local jd = jewelDescByName[slotName]
			if jd then
				results[#results + 1] = evaluateSingleJewelSlotWeight(
					b, jd, calcFunc, baseMetrics, baseLightDM, hasBaseExempt, useFullDPS, objective
				)
			end
		else
			local slot = b.itemsTab and b.itemsTab.slots and b.itemsTab.slots[slotName]
			local currentItem = slot and slot.selItemId and slot.selItemId > 0 and b.itemsTab.items[slot.selItemId] or nil
			local skipForbiddenSlot = (not currentItem and forbiddenEmptySlots[slotName] == true)
				or (slotName == "Weapon 2" and w1Equipped ~= nil and TWO_HANDED_NO_OFFHAND_TYPES[w1Equipped.type] == true)
			if not skipForbiddenSlot then
				local isUnique = currentItem ~= nil and (currentItem.rarity == "UNIQUE" or currentItem.rarity == "RELIC")
				local defaultBase = SLOT_BASE_TEMPLATE[slotName] or "Two-Stone Ring"
				if slotName == "Weapon 2" and not currentItem and w1Equipped and w1Equipped.type == "Bow" then
					defaultBase = "Broadhead Arrow Quiver"
				end
				local baseName = (currentItem and currentItem.baseName) or defaultBase
				local itemType = (currentItem and currentItem.type) or ""
				local eldritchImplicits = extractEldritchImplicits(currentItem, slotName)

				-- Stage 1: Empty-slot deficit analysis (slotGap)
				local emptyRaw = "Rarity: RARE\nAdvisor Probe\n" .. baseName .. "\nItem Level: 84\nImplicits: 0\n"
				local emptyItem = new("Item"):Item(emptyRaw)
				if itemType == "" and emptyItem and emptyItem.type then
					itemType = emptyItem.type
				end
				local emptyCtx = { defenseMechanics = baseLightDM }
				if itemMayAffectDefenseExemption(currentItem) then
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
				local compMetrics = (okComp and compOut) and extractMetrics(compOut, b, { defenseMechanics = emptyLightDM, baseMetrics = emptyMetrics }) or emptyMetrics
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
							local testMetrics = extractMetrics(testOut, b, { defenseMechanics = emptyLightDM, baseMetrics = emptyMetrics })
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
		end
	end

	-- Rank by real potentialScore (non-mechanic transitional uniques compete fairly; mechanic uniques get only a slight tie penalty)
	table.sort(results, function(a, b2)
		local pa = a.potentialScore - (a.hasUniqueMechanic and 2.0 or 0)
		local pb = b2.potentialScore - (b2.hasUniqueMechanic and 2.0 or 0)
		if math.abs(pa - pb) > 0.05 then return pa > pb end
		if a.hasUniqueMechanic ~= b2.hasUniqueMechanic then return not a.hasUniqueMechanic end
		return a.potentialScore > b2.potentialScore
	end)

	-- Also evaluate all regular jewel sockets & gear Abyssal Sockets when not restricted to a custom slot subset
	local jewelSlots = {}
	if params.includeJewels ~= false and not explicitSlots then
		for _, jd in ipairs(jewelDescriptors) do
			jewelSlots[#jewelSlots + 1] = evaluateSingleJewelSlotWeight(
				b, jd, calcFunc, baseMetrics, baseLightDM, hasBaseExempt, useFullDPS, objective
			)
		end
		table.sort(jewelSlots, function(a, b2)
			if a.jewelLocked ~= b2.jewelLocked then return not a.jewelLocked end
			if a.isEmptySocket ~= b2.isEmptySocket then return a.isEmptySocket end
			if math.abs(a.potentialScore - b2.potentialScore) > 0.05 then return a.potentialScore > b2.potentialScore end
			return tostring(a.slotName) < tostring(b2.slotName)
		end)
	end

	return { slots = results, jewelSlots = jewelSlots }
end

-- ---------------------------------------------------------------------------
-- Local Unique Screening (b.data.uniques)
-- ---------------------------------------------------------------------------
local function resolveUniqueCategoriesForSlot(b, slotName, currentItem)
	if not currentItem then
		local forbidden = getForbiddenEmptySlots(b)
		if forbidden[slotName] then return {}, nil end
	end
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
	local baseMetrics = extractMetrics(calcBase, b, { isBaseline = true })
	local baseLightDM = baseMetrics.defenseMechanics
	local currentSlotMayAffectDM = itemMayAffectDefenseExemption(currentItem)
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
								local coreBroken = isHardConstraintBroken(baseMetrics, after, configuredSpectres, { ignoreAttributes = true, ignoreResists = true, ignoreSustain = true })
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
	local baseAuxList = _minionSurv.collectProtectedAuxBaseline(b, 3)
	local auxDeadline = #baseAuxList > 0 and ((GetTime() or 0) + (tonumber(params.auxAuditBudgetMs) or 260)) or nil
	local trimmed = {}
	for i = 1, #candidates do
		if #trimmed >= limit then break end
		local cand = candidates[i]
		local auxBroken = false
		if #baseAuxList > 0 then
			if auxDeadline and (GetTime() or 0) <= auxDeadline and cand.rawText then
				local okIt, repItem = pcall(function()
					local it = new("Item"):Item(cand.rawText)
					if it and it.base then it:NormaliseQuality() end
					return it
				end)
				if okIt and repItem and repItem.base then
					local afterAux, timedOut = _minionSurv.evaluateAuxForOverride(b, baseAuxList, { repSlotName = slotName, repItem = repItem }, auxDeadline)
					if afterAux then
						auxBroken = _minionSurv.applyAuxAuditToRecord(cand, baseAuxList, afterAux, timedOut)
					elseif timedOut then
						cand.auxAuditStatus = "timed_out"
						cand.auxAuditTimedOut = true
					end
				end
			else
				cand.auxAuditStatus = "timed_out"
				cand.auxAuditTimedOut = true
			end
		end
		if not auxBroken then
			trimmed[#trimmed + 1] = cand
		end
	end
	return { slotName = slotName, candidates = trimmed }
end

-- ---------------------------------------------------------------------------
-- Watcher's Eye Local Optimizer (Active Permanent Auras + Single/Double Mods)
-- ---------------------------------------------------------------------------
local WATCHERS_EYE_AURAS = {
	"Purity of Elements",
	"Purity of Fire",
	"Purity of Ice",
	"Purity of Lightning",
	"Determination",
	"Malevolence",
	"Discipline",
	"Precision",
	"Vitality",
	"Zealotry",
	"Clarity",
	"Hatred",
	"Grace",
	"Wrath",
	"Anger",
	"Haste",
	"Pride",
}

local WATCHERS_EYE_AURA_SET = {}
for _, aName in ipairs(WATCHERS_EYE_AURAS) do
	WATCHERS_EYE_AURA_SET[aName:lower()] = aName
end

local function normalizeWatchersEyeAuraName(rawName)
	local clean = StripEscapes(tostring(rawName or "")):gsub("^%s+", ""):gsub("%s+$", "")
	if clean == "" then return nil end
	return WATCHERS_EYE_AURA_SET[clean:lower()]
end

local function detectActivePermanentWatchersEyeAuras(b)
	local activeSet = {}
	local vaalOnlyExcludedSet = {}
	local mainEnv = b and b.calcsTab and b.calcsTab.mainEnv or nil
	local player = mainEnv and mainEnv.player or nil
	local enemy = mainEnv and mainEnv.enemy or nil
	local playerConds = player and player.modDB and player.modDB.conditions or {}
	local enemyConds = enemy and enemy.modDB and enemy.modDB.conditions or {}

	-- Check if PoB disabled an aura (e.g. Sublime Vision / Supreme Ego)
	local function isAuraEffectivelyActiveInEnv(auraName)
		local key = auraName:gsub("%s+", "")
		if auraName == "Pride" then
			return enemyConds["AffectedByPride"] == true
				or playerConds["AffectedByPride"] == true
				or playerConds["UsingPride"] == true
		end
		return playerConds["AffectedBy" .. key] == true
	end

	-- 1. Scan enabled socket groups & gems, strictly excluding "Vaal-only" (enableGlobal2 == false)
	if b and b.skillsTab and type(b.skillsTab.socketGroupList) == "table" then
		for _, group in ipairs(b.skillsTab.socketGroupList) do
			if group and group.enabled ~= false and group.slotEnabled ~= false then
				local hasGemMatched = false
				for _, gem in ipairs(group.gemList or {}) do
					if gem and gem.enabled ~= false then
						local gData = gem.gemData
						local ge = (gData and gData.grantedEffect) or gem.grantedEffect
						local ge2 = gData and gData.secondaryGrantedEffect
						local gemName = gem.nameSpec or (gData and gData.name) or (ge and ge.name) or ""
						local isVaal = (gData and gData.vaalGem == true) or (gemName:match("^Vaal ") ~= nil)
						if isVaal then
							-- In PoB Data/Gems.lua: enableGlobal1 = Vaal skill, enableGlobal2 = permanent regular aura
							local secName = (ge2 and ge2.name) or gemName:gsub("^Vaal%s+", "")
							local auraCanonical = normalizeWatchersEyeAuraName(secName)
							if auraCanonical then
								hasGemMatched = true
								if gem.enableGlobal2 == true then
									activeSet[auraCanonical] = true
								else
									vaalOnlyExcludedSet[auraCanonical] = true
								end
							end
						else
							local candName = (ge and ge.name) or gemName
							local auraCanonical = normalizeWatchersEyeAuraName(candName)
							if auraCanonical and gem.enableGlobal1 ~= false then
								hasGemMatched = true
								activeSet[auraCanonical] = true
							end
						end
					end
				end
				-- Item-granted permanent aura skills (where gemList may be empty or synthesized into displaySkillList)
				if not hasGemMatched and type(group.displaySkillList) == "table" then
					for _, dSk in ipairs(group.displaySkillList) do
						local ge = dSk and dSk.activeEffect and dSk.activeEffect.grantedEffect
						local skName = ge and ge.name or ""
						if skName ~= "" and not skName:match("^Vaal ") then
							local auraCanonical = normalizeWatchersEyeAuraName(skName)
							if auraCanonical then
								activeSet[auraCanonical] = true
							end
						end
					end
				end
			end
		end
	end

	-- 2. Include ally / Spectre permanent auras (e.g. Perfect Guardian Turtle -> Determination)
	--    Only when condition is active in PoB env AND not solely a Vaal-only disabled gem.
	if next(playerConds) ~= nil or next(enemyConds) ~= nil then
		for _, auraName in ipairs(WATCHERS_EYE_AURAS) do
			if not activeSet[auraName] and isAuraEffectivelyActiveInEnv(auraName) then
				-- Verify it's not coming from a Vaal-only gem (Vaal Haste sets AffectedByVaalHaste, not AffectedByHaste)
				if not vaalOnlyExcludedSet[auraName] then
					activeSet[auraName] = true
				end
			end
		end
	end

	-- 3. Remove any aura that is blocked by Sublime Vision / Supreme Ego in PoB's actual mainEnv
	local envHasAnyCond = (next(playerConds) ~= nil) or (next(enemyConds) ~= nil)
	if envHasAnyCond then
		for auraName in pairs(activeSet) do
			if not isAuraEffectivelyActiveInEnv(auraName) then
				-- Double-check Pride: Pride applies to enemies, so if enemyDB has AffectedByPride or player has active Pride skill, keep it
				local keepPride = false
				if auraName == "Pride" and player and type(player.activeSkillList) == "table" then
					for _, sk in ipairs(player.activeSkillList) do
						local ge = sk and sk.activeEffect and sk.activeEffect.grantedEffect
						if ge and ge.name == "Pride" and sk.skillData and sk.skillData.enable ~= false then
							keepPride = true
							break
						end
					end
				end
				if not keepPride then
					activeSet[auraName] = nil
				end
			end
		end
	end

	-- Clear from vaalOnlyExcluded if the same aura is also permanently active via another source
	local excludedList = {}
	for auraName in pairs(vaalOnlyExcludedSet) do
		if not activeSet[auraName] then
			excludedList[#excludedList + 1] = auraName
		end
	end
	table.sort(excludedList)

	local activeList = {}
	for _, auraName in ipairs(WATCHERS_EYE_AURAS) do
		if activeSet[auraName] then
			activeList[#activeList + 1] = auraName
		end
	end
	return activeList, activeSet, excludedList
end

local function rollMidpointWatchersEyeLine(template)
	local out = tostring(template or ""):gsub("%(([%d%.]+)%-([%d%.]+)%)", function(aStr, bStr)
		local a = tonumber(aStr)
		local b = tonumber(bStr)
		if not a or not b then return aStr end
		local mid = (a + b) / 2
		local hasDecimal = (aStr:find("%.", 1, true) ~= nil) or (bStr:find("%.", 1, true) ~= nil)
		if hasDecimal then
			local formatted = string.format("%.2f", mid):gsub("0+$", ""):gsub("%.$", "")
			return formatted
		end
		return tostring(math.floor(mid + 0.5))
	end)
	return out
end

local function extractAuraFromWatchersEyeText(fullText)
	for _, auraName in ipairs(WATCHERS_EYE_AURAS) do
		if fullText:find("affected by " .. auraName, 1, true) or fullText:find("using " .. auraName, 1, true) then
			return auraName
		end
	end
	return nil
end

local function collectWatchersEyeModPool(b, activeAuraSet)
	local rawMods = b and b.data and b.data.itemMods and b.data.itemMods.WatchersEye
	if type(rawMods) ~= "table" then return {} end

	local byText = {}
	local order = {}
	for modId, modDef in pairs(rawMods) do
		if type(modId) == "string" and type(modDef) == "table"
			and not modId:match("^SublimeVision")
			and not modId:match("^SummonArbalist") then
			local parts = {}
			for _, line in ipairs(modDef) do
				if type(line) == "string" and line ~= "" then
					parts[#parts + 1] = line
				end
			end
			local fullText = table.concat(parts, " ")
			local aura = extractAuraFromWatchersEyeText(fullText)
			if aura and activeAuraSet[aura] then
				local group = tostring(modDef.group or modId)
				local isOldGroup = group:match("Old$") ~= nil
				local hashes = {}
				if type(modDef.tradeHashes) == "table" then
					for h in pairs(modDef.tradeHashes) do
						local hNum = tonumber(h)
						if hNum then hashes[#hashes + 1] = tostring(math.floor(hNum)) end
					end
					table.sort(hashes)
				end
				local entry = {
					modId = modId,
					group = group:gsub("Old$", ""),
					isOldGroup = isOldGroup,
					exactGroupMatch = (modId == group),
					aura = aura,
					template = fullText,
					rolledLine = rollMidpointWatchersEyeLine(fullText),
					tradeHash = hashes[1] or "",
					tradeHashes = hashes,
				}
				local prev = byText[fullText]
				if not prev then
					byText[fullText] = entry
					order[#order + 1] = fullText
				else
					-- Prefer non-Old group and canonical modId == group
					local preferNew = (prev.isOldGroup and not entry.isOldGroup)
						or (prev.isOldGroup == entry.isOldGroup and not prev.exactGroupMatch and entry.exactGroupMatch)
					if preferNew then
						byText[fullText] = entry
					end
				end
			end
		end
	end

	local pool = {}
	for _, key in ipairs(order) do
		pool[#pool + 1] = byText[key]
	end
	table.sort(pool, function(a, b2)
		if a.aura ~= b2.aura then return a.aura < b2.aura end
		return a.modId < b2.modId
	end)
	return pool
end

local function buildVirtualWatchersEyeRaw(modLines, opts)
	local implicitLines = {}
	if type(opts) == "table" and type(opts.implicitLines) == "table" then
		for _, il in ipairs(opts.implicitLines) do
			if type(il) == "string" and il ~= "" then
				for seg in il:gmatch("[^\r\n]+") do
					if seg ~= "" then implicitLines[#implicitLines + 1] = seg end
				end
			end
		end
	end
	local lines = {
		"Rarity: UNIQUE",
		"Watcher's Eye",
		"Prismatic Jewel",
		"Item Level: 86",
		"Limited to: 1",
		"Implicits: " .. tostring(#implicitLines),
	}
	for _, il in ipairs(implicitLines) do
		lines[#lines + 1] = il
	end
	lines[#lines + 1] = "5% increased maximum Energy Shield"
	lines[#lines + 1] = "5% increased maximum Life"
	lines[#lines + 1] = "5% increased maximum Mana"
	for _, ml in ipairs(modLines or {}) do
		if type(ml) == "string" and ml ~= "" then
			lines[#lines + 1] = ml
		end
	end
	return table.concat(lines, "\n") .. "\n"
end

local function selectWatchersEyeTargetSocket(b, calcFunc, baseMetrics, useFullDPS, objective)
	local _, configuredSpectres = isSpectreLimitProtected(b, baseMetrics)
	local emptySockets = {}
	local rareSockets = {}
	local existingWE = nil

	-- Scan ONLY allocated passive/cluster regular jewel sockets (NEVER Abyssal Sockets!)
	if b and b.spec and b.spec.allocNodes and b.itemsTab and b.itemsTab.slots then
		local nodeIds = {}
		for nodeId, node in pairs(b.spec.allocNodes) do
			if node and node.type == "Socket" then
				nodeIds[#nodeIds + 1] = nodeId
			end
		end
		table.sort(nodeIds, function(a, b2) return (tonumber(a) or 0) < (tonumber(b2) or 0) end)

		for _, nodeId in ipairs(nodeIds) do
			local node = b.spec.allocNodes[nodeId]
			local slotName = "Jewel " .. tostring(nodeId)
			local slot = b.itemsTab.slots[slotName]
			if slot then
				local itemId = (slot.selItemId and slot.selItemId > 0) and slot.selItemId
					or (b.spec.jewels and b.spec.jewels[nodeId] or 0)
				local item = (itemId and itemId > 0 and b.itemsTab.items) and b.itemsTab.items[itemId] or nil
				if item then
					if isWatchersEyeItem(item) then
						local implicitsRaw, implicitsDisplay = collectImplicitLinesFromItem(item)
						local enchants = {}
						for _, line in ipairs(item.enchantModLines or {}) do
							if (type(line) ~= "table") or isItemModLineActive(item, line) then
								local text = StripEscapes(type(line) == "table" and (line.line or "") or tostring(line or ""))
								if text ~= "" then enchants[#enchants + 1] = formatRolledModLineForDisplay(line, text) end
							end
						end
						existingWE = {
							slotName = slotName,
							nodeId = nodeId,
							name = StripEscapes(item.title or item.name or "Watcher's Eye"),
							baseName = StripEscapes(item.baseName or "Prismatic Jewel"),
							implicits = implicitsRaw,
							implicitsDisplay = implicitsDisplay,
							enchants = enchants,
							mods = collectModLinesFromItem(item),
						}
					elseif not isClusterJewelItem(item) and not (item.rarity == "UNIQUE" or item.rarity == "RELIC") then
						rareSockets[#rareSockets + 1] = {
							slotName = slotName,
							nodeId = nodeId,
							isClusterSubSocket = (node.expansionJewel ~= nil),
							item = item,
							name = StripEscapes(item.title or item.name or item.baseName or ""),
							baseName = StripEscapes(item.baseName or ""),
							mods = collectModLinesFromItem(item),
						}
					end
				else
					emptySockets[#emptySockets + 1] = {
						slotName = slotName,
						nodeId = nodeId,
						isClusterSubSocket = (node.expansionJewel ~= nil),
					}
				end
			end
		end
	end

	-- Priority 1: Already wearing Watcher's Eye -> MUST replace that exact slot (Limited to: 1)
	if existingWE then
		return {
			targetMode = "replace_existing_we",
			targetSlotName = existingWE.slotName,
			targetNodeId = existingWE.nodeId,
			virtualNode = nil,
			currentWatchersEye = existingWE,
			replacedJewel = existingWE,
			constraintSkippedRareCount = 0,
		}
	end

	-- Priority 2: Empty allocated regular/cluster-sub jewel socket
	if #emptySockets > 0 then
		return {
			targetMode = "empty_socket",
			targetSlotName = emptySockets[1].slotName,
			targetNodeId = emptySockets[1].nodeId,
			virtualNode = nil,
			currentWatchersEye = nil,
			replacedJewel = nil,
			constraintSkippedRareCount = 0,
		}
	end

	-- Priority 3: Allocated regular rare/magic/normal jewel with minimal removal loss & no hard-constraint break
	if #rareSockets > 0 then
		local blankWeItem = new("Item"):Item(buildVirtualWatchersEyeRaw({}))
		local baseAuxList = _minionSurv.collectProtectedAuxBaseline(b, 3)
		local auxDeadline = #baseAuxList > 0 and ((GetTime() or 0) + 180) or nil
		local bestSafe = nil
		local skippedByConstraint = 0
		for _, rs in ipairs(rareSockets) do
			local okCalc, out = pcall(calcFunc, { repSlotName = rs.slotName, repItem = blankWeItem }, useFullDPS)
			if okCalc and out then
				local afterBlank = extractMetrics(out, b)
				local broken = isHardConstraintBroken(baseMetrics, afterBlank, configuredSpectres)
				if not broken and #baseAuxList > 0 and auxDeadline and (GetTime() or 0) <= auxDeadline then
					local afterAux = _minionSurv.evaluateAuxForOverride(b, baseAuxList, { repSlotName = rs.slotName, repItem = blankWeItem }, auxDeadline)
					if afterAux then
						broken = _minionSurv.attachAuxAuditToCandidate(nil, afterBlank, nil, baseAuxList, afterAux)
					end
				end
				if not broken then
					local delta = computeDelta(baseMetrics, afterBlank)
					local netDeltaScore = scoreMetricsDelta(delta, objective)
					-- Higher netDeltaScore (i.e. least negative / smallest loss) is best to replace
					if not bestSafe or netDeltaScore > bestSafe.netDeltaScore then
						bestSafe = {
							rs = rs,
							netDeltaScore = netDeltaScore,
						}
					end
				else
					skippedByConstraint = skippedByConstraint + 1
				end
			end
		end
		if bestSafe then
			return {
				targetMode = "replace_rare",
				targetSlotName = bestSafe.rs.slotName,
				targetNodeId = bestSafe.rs.nodeId,
				virtualNode = nil,
				currentWatchersEye = nil,
				replacedJewel = {
					slotName = bestSafe.rs.slotName,
					nodeId = bestSafe.rs.nodeId,
					name = bestSafe.rs.name,
					baseName = bestSafe.rs.baseName,
					mods = bestSafe.rs.mods,
				},
				constraintSkippedRareCount = skippedByConstraint,
			}
		end
	end

	-- Priority 4: Virtual extra regular jewel socket (all allocated sockets occupied by core Uniques or constraint-locked)
	local virtualNode = nil
	local virtualSlotName = nil
	if b and b.spec and b.spec.nodes and b.itemsTab and b.itemsTab.slots then
		local allocNodes = b.spec.allocNodes or {}
		local candIds = {}
		for nodeId, node in pairs(b.spec.nodes) do
			if node and node.type == "Socket" and not node.expansionJewel and not allocNodes[nodeId] then
				local sName = "Jewel " .. tostring(nodeId)
				if b.itemsTab.slots[sName] then
					candIds[#candIds + 1] = nodeId
				end
			end
		end
		table.sort(candIds, function(a, b2) return (tonumber(a) or 0) < (tonumber(b2) or 0) end)
		if #candIds > 0 then
			local pickedId = candIds[1]
			virtualNode = b.spec.nodes[pickedId]
			virtualSlotName = "Jewel " .. tostring(pickedId)
		end
	end

	return {
		targetMode = "virtual_socket",
		targetSlotName = virtualSlotName,
		targetNodeId = virtualNode and virtualNode.id or nil,
		virtualNode = virtualNode,
		currentWatchersEye = nil,
		replacedJewel = nil,
		constraintSkippedRareCount = #rareSockets,
	}
end

local function runOptimizeWatchersEye(b, params)
	local startedMs = GetTime()
	local objective = params.objective or "balanced"
	local singleLimit = tonumber(params.singleLimit) or 10
	local doubleLimit = tonumber(params.doubleLimit) or 8
	local doublePoolSize = tonumber(params.doublePoolSize) or 8

	local activeAuras, activeAuraSet, excludedVaalOnly = detectActivePermanentWatchersEyeAuras(b)
	local calcFunc, calcBase = b.calcsTab:GetMiscCalculator(b)
	local baseMetrics = extractMetrics(calcBase, b, { isBaseline = true })
	local baseLightDM = baseMetrics.defenseMechanics
	local hasBaseExempt = baseLightDM and type(baseLightDM.exemptResists) == "table" and #baseLightDM.exemptResists > 0
	local useFullDPS = baseMetrics.activeDpsField == "FullDPS"

	local target = selectWatchersEyeTargetSocket(b, calcFunc, baseMetrics, useFullDPS, objective)
	if #activeAuras == 0 or not target.targetSlotName then
		return {
			activeAuras = activeAuras,
			excludedVaalOnlyAuras = excludedVaalOnly,
			targetMode = target.targetMode,
			targetSlotName = target.targetSlotName or "",
			targetNodeId = target.targetNodeId,
			currentWatchersEye = target.currentWatchersEye,
			replacedJewel = target.replacedJewel,
			constraintSkippedRareCount = target.constraintSkippedRareCount or 0,
			singleMods = {},
			doubleMods = {},
			evaluatedCount = 0,
			elapsedMs = math.max(0, GetTime() - startedMs),
		}
	end

	local modPool = collectWatchersEyeModPool(b, activeAuraSet)
	local evaluatedCount = 0
	local existingSlotObj = b.itemsTab and b.itemsTab.slots and b.itemsTab.slots[target.targetSlotName]
	local currentSlotItem = existingSlotObj and existingSlotObj.selItemId and existingSlotObj.selItemId > 0
		and b.itemsTab.items[existingSlotObj.selItemId] or nil
	local currentMayAffectDM = itemMayAffectDefenseExemption(currentSlotItem)

	local preservedImplicits = (target.targetMode == "replace_existing_we"
		and target.currentWatchersEye
		and type(target.currentWatchersEye.implicits) == "table"
		and #target.currentWatchersEye.implicits > 0)
		and target.currentWatchersEye.implicits
		or nil
	local virtualOpts = preservedImplicits and { implicitLines = preservedImplicits } or nil

	local function evalVirtualWe(modLines)
		local rawText = buildVirtualWatchersEyeRaw(modLines, virtualOpts)
		local okItem, newItem = pcall(function()
			local it = new("Item"):Item(rawText)
			if not it or not it.base then error("Failed to parse Watcher's Eye") end
			return it
		end)
		if not okItem or not newItem then return nil end
		local override = {
			repSlotName = target.targetSlotName,
			repItem = newItem,
		}
		if target.virtualNode then
			override.addNodes = { [target.virtualNode] = true }
		end
		evaluatedCount = evaluatedCount + 1
		local okCalc, out = pcall(calcFunc, override, useFullDPS)
		if not okCalc or not out then return nil end
		local candCtx = (currentMayAffectDM or itemMayAffectDefenseExemption(newItem))
			and { overrideForDefense = override }
			or { defenseMechanics = baseLightDM }
		local after = extractMetrics(out, b, candCtx)
		local delta = computeDelta(baseMetrics, after)
		local score = scoreMetricsDelta(delta, objective)
		return {
			rawText = rawText,
			before = baseMetrics,
			after = after,
			delta = delta,
			score = tonumber(string.format("%.2f", score)),
		}
	end

	-- Baseline blank Watcher's Eye (for measuring individual mod marginal value when replacing existing WE / rare jewel)
	local blankEval = evalVirtualWe({})
	local blankScore = blankEval and blankEval.score or 0

	-- 1. Evaluate all single mods for active permanent auras
	local singleAll = {}
	for _, entry in ipairs(modPool) do
		local ev = evalVirtualWe({ entry.rolledLine })
		if ev then
			local marginalGain = tonumber(string.format("%.2f", ev.score - blankScore))
			singleAll[#singleAll + 1] = {
				modId = entry.modId,
				group = entry.group,
				aura = entry.aura,
				template = entry.template,
				rolledLine = entry.rolledLine,
				tradeHash = entry.tradeHash,
				tradeHashes = entry.tradeHashes,
				marginalScore = marginalGain,
				score = ev.score,
				before = ev.before,
				after = ev.after,
				delta = ev.delta,
				rawText = ev.rawText,
			}
		end
	end

	table.sort(singleAll, function(a, b2)
		if math.abs(a.score - b2.score) > 0.01 then return a.score > b2.score end
		if math.abs(a.marginalScore - b2.marginalScore) > 0.01 then return a.marginalScore > b2.marginalScore end
		return a.modId < b2.modId
	end)

	local singleTop = {}
	for i = 1, math.min(#singleAll, singleLimit) do
		singleTop[#singleTop + 1] = singleAll[i]
	end

	-- 2. Evaluate double-mod combinations from top effective single mods (sorted by marginalScore first so
	--    even when replacing a strong existing WE, the best single mods form the strongest pairs)
	local pairCandidates = {}
	local sortedForPairs = {}
	for _, s in ipairs(singleAll) do sortedForPairs[#sortedForPairs + 1] = s end
	table.sort(sortedForPairs, function(a, b2)
		if math.abs(a.marginalScore - b2.marginalScore) > 0.01 then return a.marginalScore > b2.marginalScore end
		if math.abs(a.score - b2.score) > 0.01 then return a.score > b2.score end
		return a.modId < b2.modId
	end)

	local seenPairGroups = {}
	for _, s in ipairs(sortedForPairs) do
		if #pairCandidates >= doublePoolSize then break end
		if not seenPairGroups[s.group] and s.marginalScore > 0.05 then
			seenPairGroups[s.group] = true
			pairCandidates[#pairCandidates + 1] = s
		end
	end

	local doubleAll = {}
	for i = 1, #pairCandidates - 1 do
		for j = i + 1, #pairCandidates do
			local m1 = pairCandidates[i]
			local m2 = pairCandidates[j]
			if m1.modId ~= m2.modId and m1.group ~= m2.group then
				local ev = evalVirtualWe({ m1.rolledLine, m2.rolledLine })
				if ev then
					local hashes = {}
					if m1.tradeHash ~= "" then hashes[#hashes + 1] = m1.tradeHash end
					if m2.tradeHash ~= "" and m2.tradeHash ~= m1.tradeHash then hashes[#hashes + 1] = m2.tradeHash end
					local auras = { m1.aura }
					if m2.aura ~= m1.aura then auras[#auras + 1] = m2.aura end
					doubleAll[#doubleAll + 1] = {
						pairId = m1.modId .. "+" .. m2.modId,
						mods = {
							{
								modId = m1.modId,
								group = m1.group,
								aura = m1.aura,
								template = m1.template,
								rolledLine = m1.rolledLine,
								tradeHash = m1.tradeHash,
							},
							{
								modId = m2.modId,
								group = m2.group,
								aura = m2.aura,
								template = m2.template,
								rolledLine = m2.rolledLine,
								tradeHash = m2.tradeHash,
							},
						},
						auras = auras,
						tradeHashes = hashes,
						score = ev.score,
						before = ev.before,
						after = ev.after,
						delta = ev.delta,
						rawText = ev.rawText,
					}
				end
			end
		end
	end

	table.sort(doubleAll, function(a, b2)
		if math.abs(a.score - b2.score) > 0.01 then return a.score > b2.score end
		return a.pairId < b2.pairId
	end)

	local doubleTop = {}
	for i = 1, math.min(#doubleAll, doubleLimit) do
		doubleTop[#doubleTop + 1] = doubleAll[i]
	end

	-- Lightweight Top-K aux minion audit when replacing an existing jewel/WE
	if target.targetMode == "replace_rare" or target.targetMode == "replace_existing_we" then
		local baseAuxList = _minionSurv.collectProtectedAuxBaseline(b, 3)
		if #baseAuxList > 0 then
			local auxDeadline = (GetTime() or 0) + 220
			local function auditWeList(list)
				local kept = {}
				for _, entry in ipairs(list) do
					local auxBroken = false
					if (GetTime() or 0) <= auxDeadline and entry.rawText then
						local okIt, repItem = pcall(function() return new("Item"):Item(entry.rawText) end)
						if okIt and repItem and repItem.base then
							local ov = { repSlotName = target.targetSlotName, repItem = repItem }
							if target.virtualNode then ov.addNodes = { [target.virtualNode] = true } end
							local afterAux, timedOut = _minionSurv.evaluateAuxForOverride(b, baseAuxList, ov, auxDeadline)
							if afterAux then
								auxBroken = _minionSurv.applyAuxAuditToRecord(entry, baseAuxList, afterAux, timedOut)
							elseif timedOut then
								entry.auxAuditStatus = "timed_out"
								entry.auxAuditTimedOut = true
							end
						end
					elseif entry.rawText then
						entry.auxAuditStatus = "timed_out"
						entry.auxAuditTimedOut = true
					end
					if not auxBroken then
						kept[#kept + 1] = entry
					end
				end
				return kept
			end
			singleTop = auditWeList(singleTop)
			doubleTop = auditWeList(doubleTop)
		end
	end

	return {
		activeAuras = activeAuras,
		excludedVaalOnlyAuras = excludedVaalOnly,
		targetMode = target.targetMode,
		targetSlotName = target.targetSlotName,
		targetNodeId = target.targetNodeId,
		currentWatchersEye = target.currentWatchersEye,
		preservedImplicits = preservedImplicits or {},
		replacedJewel = target.replacedJewel,
		constraintSkippedRareCount = target.constraintSkippedRareCount or 0,
		singleMods = singleTop,
		doubleMods = doubleTop,
		evaluatedCount = evaluatedCount,
		elapsedMs = math.max(0, GetTime() - startedMs),
	}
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
				else
					local isUnique = (item.rarity == "UNIQUE" or item.rarity == "RELIC")
					local isCluster = (item.clusterJewel ~= nil) or ((item.baseName or ""):match("Cluster Jewel") ~= nil)
					local isTimeless = _timeless.isTimelessJewelItem(item)
					if not isUnique and not isCluster and not isTimeless and not fallbackOccupied then
						fallbackOccupied = sName
					end
				end
			end
		end
	end
	return fallbackOccupied
end

local function runEvaluateReferenceDiffBatch(b, params)
	local objective = params.objective or "balanced"
	local calcFunc, calcBase = b.calcsTab:GetMiscCalculator(b)
	local baseMetrics = extractMetrics(calcBase, b, { isBaseline = true })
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
				local afterState = nil
				if okCalc and out and (itemMayAffectDefenseExemption(curItem) or itemMayAffectDefenseExemption(newItem)) then
					afterState = evalOverrideMechanicState(b, override)
				end
				if toggledFlask then
					slot.active = origActive
				end
				if okCalc and out then
					local after = extractMetrics(out, b, afterState and { overrideState = afterState } or { defenseMechanics = baseLightDM })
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

	-- 2. Jewel / Cluster / Timeless diffs
	local jewelResults = {}
	local defaultJewelSlot = nil
	for idx, jCand in ipairs(params.jewelDiffs or {}) do
		local okItem, newItem = pcall(function()
			local it = new("Item"):Item(jCand.rawText)
			if not it or not it.base then error("Unrecognized jewel base") end
			it:NormaliseQuality()
			return it
		end)
		local isTimeless = okItem and newItem and _timeless.isTimelessJewelItem(newItem) or false
		local requireExactSocket = (jCand.requireExactSocket == true) or isTimeless

		local targetSlotName = jCand.slotName
		if (not targetSlotName or targetSlotName == "") and jCand.socketNodeId then
			targetSlotName = "Jewel " .. tostring(jCand.socketNodeId)
		end
		local requestedNodeId = tonumber(jCand.socketNodeId) or _timeless.parseJewelSlotNodeId(targetSlotName, nil)
		local socketAllocated = (requestedNodeId ~= nil)
			and (b.spec ~= nil and b.spec.allocNodes ~= nil and b.spec.allocNodes[requestedNodeId] ~= nil)

		if requireExactSocket then
			if not requestedNodeId or not socketAllocated then
				jewelResults[#jewelResults + 1] = {
					id = jCand.id or idx,
					slotName = targetSlotName or "",
					socketNodeId = requestedNodeId,
					ok = false,
					unallocatedSocket = true,
					error = "Timeless jewel socket not allocated",
				}
				targetSlotName = nil
			else
				targetSlotName = "Jewel " .. tostring(requestedNodeId)
			end
		else
			if requestedNodeId and not socketAllocated then
				targetSlotName = nil
			end
			if not targetSlotName or targetSlotName == "" then
				if defaultJewelSlot == nil then
					defaultJewelSlot = findDefaultJewelSlotName(b) or false
				end
				targetSlotName = defaultJewelSlot or nil
			end
		end

		if targetSlotName ~= nil or not requireExactSocket then
			local slot = targetSlotName and b.itemsTab and b.itemsTab.slots and b.itemsTab.slots[targetSlotName]
			if not slot then
				jewelResults[#jewelResults + 1] = { id = jCand.id or idx, slotName = targetSlotName or "", ok = false, error = "No available jewel socket" }
			elseif not okItem or not newItem then
				jewelResults[#jewelResults + 1] = { id = jCand.id or idx, slotName = targetSlotName, ok = false, error = tostring(newItem) }
			else
				local curJewel = slot.selItemId and slot.selItemId > 0 and b.itemsTab.items[slot.selItemId] or nil
				local override = { repSlotName = targetSlotName, repItem = newItem }
				local needsTreeRebuild = _timeless.parseJewelSlotNodeId(targetSlotName, slot) ~= nil
					and (_timeless.itemChangesPassiveTree(curJewel) or _timeless.itemChangesPassiveTree(newItem))
				local okSpec, specOrErr = true, nil
				if needsTreeRebuild then
					okSpec, specOrErr = pcall(_timeless.buildSpecForJewelComparison, b, targetSlotName, slot, newItem)
					if okSpec and specOrErr then
						override.spec = specOrErr
					end
				end
				if not okSpec then
					jewelResults[#jewelResults + 1] = { id = jCand.id or idx, slotName = targetSlotName, ok = false, error = tostring(specOrErr) }
				else
					local okCalc, out = pcall(calcFunc, override, useFullDPS)
					if okCalc and out then
						local needsDefEval = needsTreeRebuild
							or itemMayAffectDefenseExemption(curJewel)
							or itemMayAffectDefenseExemption(newItem)
						local jCtx = needsDefEval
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
				end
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
				local recipeCopy = {}
				if type(targetNode.recipe) == "table" then
					for _, oil in ipairs(targetNode.recipe) do
						recipeCopy[#recipeCopy + 1] = tostring(oil)
					end
				end
				anointResult = {
					ok = true,
					nodeName = params.anointNodeName,
					recipe = recipeCopy,
					oilCostTier = classifyOilCostTier(recipeCopy),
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

	-- Lightweight Top-K auxiliary minion survivability audit for reference diff slot/jewel candidates
	local baseAuxList = _minionSurv.collectProtectedAuxBaseline(b, 3)
	if #baseAuxList > 0 then
		local auxDeadline = (GetTime() or 0) + 260
		local slotOrder = {}
		for idx, r in ipairs(slotResults) do
			if r and r.ok and params.slotCandidates and params.slotCandidates[idx] then
				slotOrder[#slotOrder + 1] = { idx = idx, score = tonumber(r.score) or -999 }
			end
		end
		table.sort(slotOrder, function(a, b2) return a.score > b2.score end)
		for k = 1, math.min(#slotOrder, 6) do
			local idx = slotOrder[k].idx
			local r = slotResults[idx]
			if (GetTime() or 0) > auxDeadline then
				r.auxAuditStatus = "timed_out"
				r.auxAuditTimedOut = true
			else
				local cand = params.slotCandidates[idx]
				local okIt, repItem = pcall(function()
					local it = new("Item"):Item(cand.rawText)
					if it and it.base then it:NormaliseQuality() end
					return it
				end)
				if okIt and repItem and repItem.base then
					local afterAux, timedOut = _minionSurv.evaluateAuxForOverride(b, baseAuxList, { repSlotName = r.slotName, repItem = repItem }, auxDeadline)
					if afterAux then
						_minionSurv.applyAuxAuditToRecord(r, baseAuxList, afterAux, timedOut)
					elseif timedOut then
						r.auxAuditStatus = "timed_out"
						r.auxAuditTimedOut = true
					end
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

local function runEvaluateMultiPatchBundles(b, params)
	local startTime = GetTime() or 0
	local objective = params.objective or "balanced"
	local calcFunc, calcBase = b.calcsTab:GetMiscCalculator(b)
	local baseMetrics = extractMetrics(calcBase, b, { isBaseline = true })
	local baseLightDM = baseMetrics.defenseMechanics
	local hasBaseExempt = baseLightDM and type(baseLightDM.exemptResists) == "table" and #baseLightDM.exemptResists > 0
	local useFullDPS = baseMetrics.activeDpsField == "FullDPS"

	local maxExistingId = 0
	if b.itemsTab and type(b.itemsTab.items) == "table" then
		for id in pairs(b.itemsTab.items) do
			if type(id) == "number" and id > maxExistingId then
				maxExistingId = id
			end
		end
	end
	local tempIdCounter = math.max(maxExistingId + 10000, 900000)

	local results = {}
	local baseAuxList = _minionSurv.collectProtectedAuxBaseline(b, 3)
	local auxDeadline = #baseAuxList > 0 and ((GetTime() or 0) + 260) or nil
	local auxCheckedCount = 0
	for idx, bundle in ipairs(params.bundles or {}) do
		local bundleId = bundle.id or idx
		local patches = type(bundle.patches) == "table" and bundle.patches or {}
		if #patches == 0 then
			results[#results + 1] = { id = bundleId, ok = false, error = "Empty bundle patches" }
		else
			local savedSlots = {}
			local tempItemIds = {}
			local savedGroups = {}
			local addedGroupCount = 0
			local needsDefenseEval = false
			local needsSpecRebuild = false
			local bundleJewelNodeOverrides = {}

			local function saveSlotOnce(slotName, slot)
				if not savedSlots[slotName] then
					savedSlots[slotName] = {
						slot = slot,
						selItemId = slot.selItemId,
						active = slot.active,
					}
				end
			end

			local function saveGroupOnce(gIdx, group)
				if not savedGroups[gIdx] then
					local gemSnap = {}
					for i, g in ipairs(group.gemList or {}) do
						gemSnap[i] = {
							gem = g,
							level = g.level,
							quality = g.quality,
							enabled = g.enabled,
							enableGlobal1 = g.enableGlobal1,
							enableGlobal2 = g.enableGlobal2,
							gemData = g.gemData,
							gemId = g.gemId,
							nameSpec = g.nameSpec,
						}
					end
					savedGroups[gIdx] = {
						group = group,
						enabled = group.enabled,
						gemList = group.gemList,
						gemSnap = gemSnap,
					}
				end
			end

			local function registerTempItem(itemObj)
				tempIdCounter = tempIdCounter + 1
				local tid = tempIdCounter
				itemObj.id = tid
				b.itemsTab.items[tid] = itemObj
				tempItemIds[#tempItemIds + 1] = tid
				return tid
			end

			local function restoreBundleState()
				for _, st in pairs(savedSlots) do
					st.slot.selItemId = st.selItemId
					st.slot.active = st.active
				end
				if b.itemsTab and b.itemsTab.items then
					for _, tid in ipairs(tempItemIds) do
						b.itemsTab.items[tid] = nil
					end
				end
				for _, sg in pairs(savedGroups) do
					sg.group.enabled = sg.enabled
					sg.group.gemList = sg.gemList
					for _, gs in ipairs(sg.gemSnap) do
						gs.gem.level = gs.level
						gs.gem.quality = gs.quality
						gs.gem.enabled = gs.enabled
						gs.gem.enableGlobal1 = gs.enableGlobal1
						gs.gem.enableGlobal2 = gs.enableGlobal2
						gs.gem.gemData = gs.gemData
						gs.gem.gemId = gs.gemId
						gs.gem.nameSpec = gs.nameSpec
					end
					if b.skillsTab and b.skillsTab.ProcessSocketGroup then
						pcall(b.skillsTab.ProcessSocketGroup, b.skillsTab, sg.group)
					end
				end
				if addedGroupCount > 0 and b.skillsTab and b.skillsTab.socketGroupList then
					for _ = 1, addedGroupCount do
						table.remove(b.skillsTab.socketGroupList)
					end
				end
			end

			local okApply, applyErr = pcall(function()
				for _, patch in ipairs(patches) do
					local pType = patch.type
					if pType == "equipItem" or pType == "equipFlask" or pType == "equipJewel" or pType == "replaceJewel" then
						local slotName = patch.slotName
						if (not slotName or slotName == "") and patch.nodeId then
							slotName = "Jewel " .. tostring(patch.nodeId)
						end
						local slot = slotName and b.itemsTab and b.itemsTab.slots and b.itemsTab.slots[slotName]
						if not slot then error("Unknown slot: " .. tostring(slotName)) end
						saveSlotOnce(slotName, slot)
						local curItem = slot.selItemId and slot.selItemId > 0 and b.itemsTab.items[slot.selItemId] or nil
						if itemMayAffectDefenseExemption(curItem) then
							needsDefenseEval = true
						end
						local newItem = new("Item"):Item(patch.rawText)
						if not newItem or not newItem.base then
							error("Invalid item raw text for slot " .. tostring(slotName))
						end
						newItem:NormaliseQuality()
						if itemMayAffectDefenseExemption(newItem) then
							needsDefenseEval = true
						end
						local tid = registerTempItem(newItem)
						slot.selItemId = tid
						local jewelNodeId = _timeless.parseJewelSlotNodeId(slotName, slot)
						if jewelNodeId then
							bundleJewelNodeOverrides[jewelNodeId] = tid
							if _timeless.itemChangesPassiveTree(curItem) or _timeless.itemChangesPassiveTree(newItem) then
								needsSpecRebuild = true
								needsDefenseEval = true
							end
						end
						if pType == "equipFlask" and patch.activate ~= false then
							local isUtility = newItem.type == "Flask" and not (newItem.baseName or ""):match("Life Flask") and not (newItem.baseName or ""):match("Mana Flask")
							if isUtility or patch.activate == true then
								slot.active = true
							end
						end
					elseif pType == "setAnoint" then
						local slot = b.itemsTab and b.itemsTab.slots and b.itemsTab.slots["Amulet"]
						if not slot then error("Amulet slot not found") end
						saveSlotOnce("Amulet", slot)
						local curAmulet = slot.selItemId and slot.selItemId > 0 and b.itemsTab.items[slot.selItemId] or nil
						if not curAmulet then error("No Amulet equipped to anoint") end
						local newItem = new("Item"):Item(curAmulet.raw)
						local filtered = {}
						for _, line in ipairs(newItem.enchantModLines or {}) do
							if not StripEscapes(line.line or ""):match("^Allocates ") then
								filtered[#filtered + 1] = line
							end
						end
						filtered[#filtered + 1] = { crafted = true, line = "Allocates " .. tostring(patch.nodeName) }
						newItem.enchantModLines = filtered
						newItem:BuildAndParseRaw()
						local tid = registerTempItem(newItem)
						slot.selItemId = tid
					elseif pType == "upgradeGem" or pType == "replaceGem" then
						local gIdx = tonumber(patch.groupIndex) or b.mainSocketGroup
						local group = b.skillsTab and b.skillsTab.socketGroupList and b.skillsTab.socketGroupList[gIdx]
						if not group or not group.gemList then error("Skill group not found: " .. tostring(gIdx)) end
						local gem = group.gemList[tonumber(patch.gemIndex)]
						if not gem then error("Gem not found at index " .. tostring(patch.gemIndex)) end
						saveGroupOnce(gIdx, group)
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
						saveGroupOnce(gIdx, group)
						local newList = {}
						for _, g in ipairs(group.gemList) do
							local isSup = g.gemData and g.gemData.grantedEffect and g.gemData.grantedEffect.support == true
							if not isSup or g.enabled == false then
								newList[#newList + 1] = g
							end
						end
						for _, sup in ipairs(patch.supports or {}) do
							local gd = findGemDataByName(b, sup.name or sup.gemName)
							if gd and not isAwakenedGem(gd, sup.name or sup.gemName) then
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
					elseif pType == "addSkillGroup" then
						if not b.skillsTab or not b.skillsTab.socketGroupList then error("SkillsTab not initialized") end
						local newGroup = {
							enabled = true,
							includeInFullDPS = false,
							mainActiveSkill = 1,
							mainActiveSkillCalcs = 1,
							label = tostring(patch.label or ""),
							slot = nil,
							gemList = {},
						}
						for _, gSpec in ipairs(patch.gems or {}) do
							local gd = findGemDataByName(b, gSpec.name or gSpec.gemName)
							if gd and not isAwakenedGem(gd, gSpec.name or gSpec.gemName) then
								local maxNat = gd.naturalMaxLevel or 20
								newGroup.gemList[#newGroup.gemList + 1] = {
									nameSpec = gd.name,
									gemData = gd,
									gemId = gd.id,
									level = math.min(tonumber(gSpec.level) or maxNat, maxNat),
									quality = math.min(tonumber(gSpec.quality) or 20, 20),
									enabled = gSpec.enabled ~= false,
									enableGlobal1 = gSpec.enableGlobal1 ~= false,
									enableGlobal2 = gSpec.enableGlobal2 == true,
									count = 1,
								}
							end
						end
						if #newGroup.gemList == 0 then error("No valid gems in addSkillGroup") end
						b.skillsTab.socketGroupList[#b.skillsTab.socketGroupList + 1] = newGroup
						addedGroupCount = addedGroupCount + 1
						if b.skillsTab.ProcessSocketGroup then
							pcall(b.skillsTab.ProcessSocketGroup, b.skillsTab, newGroup)
						end
					else
						error("Unsupported bundle patch type: " .. tostring(pType))
					end
				end
			end)

			local outcome = nil
			if okApply then
				local bundleOverride = {}
				local okSpec, specOrErr = true, nil
				if needsSpecRebuild then
					okSpec, specOrErr = pcall(_timeless.buildSpecForJewelOverrides, b, bundleJewelNodeOverrides)
					if okSpec and specOrErr then
						bundleOverride.spec = specOrErr
					end
				end
				if not okSpec then
					outcome = { id = bundleId, ok = false, error = tostring(specOrErr) }
				else
					local okCalc, out = pcall(calcFunc, bundleOverride, useFullDPS)
					if okCalc and out then
						local afterState = nil
						if needsDefenseEval then
							afterState = evalOverrideMechanicState(b, bundleOverride)
						end
						local afterCtx = afterState
							and { overrideState = afterState, spec = bundleOverride.spec }
							or { defenseMechanics = baseLightDM, spec = bundleOverride.spec }
						local after = extractMetrics(out, b, afterCtx)
						local delta = computeDelta(baseMetrics, after)
						outcome = {
							id = bundleId,
							ok = true,
							before = baseMetrics,
							after = after,
							delta = delta,
							score = tonumber(string.format("%.2f", scoreMetricsDelta(delta, objective))),
						}
						if #baseAuxList > 0 and auxCheckedCount < 6 then
							auxCheckedCount = auxCheckedCount + 1
							if auxDeadline and (GetTime() or 0) <= auxDeadline then
								local afterAux, timedOut = _minionSurv.evaluateAuxForOverride(b, baseAuxList, bundleOverride, auxDeadline)
								if afterAux then
									_minionSurv.applyAuxAuditToRecord(outcome, baseAuxList, afterAux, timedOut)
								elseif timedOut then
									outcome.auxAuditStatus = "timed_out"
									outcome.auxAuditTimedOut = true
								end
							else
								outcome.auxAuditStatus = "timed_out"
								outcome.auxAuditTimedOut = true
							end
						end
					else
						outcome = { id = bundleId, ok = false, error = tostring(out) }
					end
				end
			else
				outcome = { id = bundleId, ok = false, error = tostring(applyErr) }
			end

			restoreBundleState()
			results[#results + 1] = outcome
		end
	end

	return {
		before = baseMetrics,
		results = results,
		evaluatedCount = #(params.bundles or {}),
		elapsedMs = math.max(0, math.floor((GetTime() or 0) - startTime)),
	}
end

-- ---------------------------------------------------------------------------
-- RPC Dispatch Loop (NDJSON over stdin/stdout)
-- ---------------------------------------------------------------------------
local handlers = {}

function handlers.ping()
	return {
		ok = true,
		bridgeVersion = "1.1.0",
		jit = jit and jit.version or _VERSION,
		pobVersion = launch and launch.versionNumber or "unknown",
		lutCacheConfigured = _timeless.lutCacheDir ~= "",
		lutCacheStats = {
			pobDirHits = _timeless.lutCacheStats.pobDirHits,
			cacheDirHits = _timeless.lutCacheStats.cacheDirHits,
			cacheWrites = _timeless.lutCacheStats.cacheWrites,
			memoryOnlyMisses = _timeless.lutCacheStats.memoryOnlyMisses,
		},
	}
end

function handlers.applyRulePatches(params)
	return applyAdvisorRulePatches(params)
end

function handlers.loadBuildXml(params)
	if not params or type(params.xml) ~= "string" or #params.xml < 20 then
		error("Invalid XML payload")
	end
	local b = loadXmlIntoPoB(params.xml, params.configOverrides, params.mainSocketGroup, params.skillOverrides, params.minionConfig, params.mainActiveSkill, params.fullDpsGroupIndices, params.mercenaryConfig, params.activateUtilityFlasks, params.mainSkillPart)
	if params.autoSelectMainSkill and not params.mainSocketGroup then
		local bestIdx, bestActiveIdx = findBestMainSocketGroup(b)
		local targetGroup = b.skillsTab and b.skillsTab.socketGroupList and b.skillsTab.socketGroupList[bestIdx]
		local changed = (bestIdx ~= b.mainSocketGroup)
		if targetGroup and bestActiveIdx and bestActiveIdx ~= targetGroup.mainActiveSkill then
			targetGroup.mainActiveSkill = bestActiveIdx
			targetGroup.mainActiveSkillCalcs = bestActiveIdx
			changed = true
		end
		if changed then
			b.mainSocketGroup = bestIdx
			flushBuild()
		end
		if params.mainSkillPart and tonumber(params.mainSkillPart) and tonumber(params.mainSkillPart) >= 1 then
			if applyMainSkillPartToBuild(b, params.mainSkillPart) then
				flushBuild()
			end
		end
	end
	return buildSnapshot(b)
end

function handlers.evaluatePatches(params)
	local xml = params.xml or currentBuildXml
	if not xml then error("No build loaded") end
	local b = loadXmlIntoPoB(xml, params.configOverrides, params.mainSocketGroup, params.skillOverrides, params.minionConfig, params.mainActiveSkill, params.fullDpsGroupIndices, params.mercenaryConfig, params.activateUtilityFlasks, params.mainSkillPart)
	local before = extractMetrics(b.calcsTab.mainOutput, b)
	local baseAuxList = _minionSurv.collectProtectedAuxBaseline(b, 3)

	local patches = params.patches or {}
	for _, patch in ipairs(patches) do
		applyPatchToLoadedBuild(b, patch)
	end
	flushBuild()
	local after = extractMetrics(b.calcsTab.mainOutput, b)
	local delta = computeDelta(before, after)
	if #baseAuxList > 0 then
		local afterAuxList = _minionSurv.collectProtectedAuxBaseline(b, 3)
		if #afterAuxList > 0 then
			_minionSurv.attachAuxAuditToCandidate(before, after, delta, baseAuxList, afterAuxList)
		end
	end
	local result = {
		before = before,
		after = after,
		delta = delta,
	}
	if params.includeXml then
		result.patchedXml = b:SaveDB("advisor")
	end
	return result
end

function handlers.evaluateCandidateItems(params)
	local b = nil
	if params.useCurrentBuild == true and currentBuildXml then
		b = getBuild()
	end
	if not b then
		local xml = params.xml or currentBuildXml
		if not xml then error("No build loaded") end
		b = loadXmlIntoPoB(xml, params.configOverrides, params.mainSocketGroup, params.skillOverrides, params.minionConfig, params.mainActiveSkill, params.fullDpsGroupIndices, params.mercenaryConfig, params.activateUtilityFlasks, params.mainSkillPart)
	end
	local calcFunc, calcBase = b.calcsTab:GetMiscCalculator(b)
	local baseMetrics = extractMetrics(calcBase, b, { isBaseline = true })
	local baseLightDM = baseMetrics.defenseMechanics
	local useFullDPS = baseMetrics.activeDpsField == "FullDPS"
	local defaultSlotName = params.slotName
	local defaultAddNodeId = tonumber(params.addNodeId)
	local exemptionCache = {}

	local function checkSlotChangesExemption(targetSlot)
		if not targetSlot or targetSlot == "" then return false end
		if exemptionCache[targetSlot] ~= nil then return exemptionCache[targetSlot] end
		local changes = false
		local slotObj = b.itemsTab and b.itemsTab.slots and b.itemsTab.slots[targetSlot]
		local currentItem = slotObj and slotObj.selItemId and slotObj.selItemId > 0 and b.itemsTab.items[slotObj.selItemId] or nil
		if itemMayAffectDefenseExemption(currentItem) then
			changes = true
		elseif baseLightDM and type(baseLightDM.exemptResists) == "table" and #baseLightDM.exemptResists > 0 then
			if currentItem and currentItem.baseName then
				local probeEmpty = new("Item"):Item("Rarity: RARE\nAdvisor Probe\n" .. currentItem.baseName .. "\nItem Level: 84\nImplicits: 0\n")
				if probeEmpty and probeEmpty.base then
					local probeOverride = { repSlotName = targetSlot, repItem = probeEmpty }
					if _timeless.parseJewelSlotNodeId(targetSlot, slotObj) and _timeless.itemChangesPassiveTree(currentItem) then
						local okSpec, specCopy = pcall(_timeless.buildSpecForJewelComparison, b, targetSlot, slotObj, probeEmpty)
						if okSpec and specCopy then
							probeOverride.spec = specCopy
						end
					end
					local emptyDM = evalDefenseMechanicsForOverride(b, probeOverride)
					if emptyDM and not exemptListEqual(baseLightDM.exemptResists, emptyDM.exemptResists) then
						changes = true
					end
				end
			end
		end
		exemptionCache[targetSlot] = changes
		return changes
	end

	local results = {}
	local overrideByResultIdx = {}

	for _, cand in ipairs(params.candidates or {}) do
		local targetSlot = cand.slotName or defaultSlotName
		local addNodeId = tonumber(cand.addNodeId) or defaultAddNodeId
		local okItem, newItem = pcall(function()
			local it = new("Item"):Item(cand.rawText)
			if not it or not it.base then error("Unrecognized item base") end
			it:NormaliseQuality()
			return it
		end)
		if okItem and newItem and targetSlot and targetSlot ~= "" then
			local slotObj = b.itemsTab and b.itemsTab.slots and b.itemsTab.slots[targetSlot] or nil
			local curItem = slotObj and slotObj.selItemId and slotObj.selItemId > 0 and b.itemsTab.items[slotObj.selItemId] or nil
			local override = { repSlotName = targetSlot, repItem = newItem }
			local needsTreeRebuild = slotObj ~= nil and _timeless.parseJewelSlotNodeId(targetSlot, slotObj) ~= nil
				and (_timeless.itemChangesPassiveTree(curItem) or _timeless.itemChangesPassiveTree(newItem))
			local okSpec, specOrErr = true, nil
			if needsTreeRebuild then
				okSpec, specOrErr = pcall(_timeless.buildSpecForJewelComparison, b, targetSlot, slotObj, newItem)
				if okSpec and specOrErr then
					override.spec = specOrErr
				end
			end
			if not okSpec then
				results[#results + 1] = { id = cand.id, slotName = targetSlot, ok = false, error = tostring(specOrErr) }
			else
				local activeSpec = override.spec or b.spec
				if addNodeId and activeSpec and activeSpec.nodes and activeSpec.nodes[addNodeId] then
					local vNode = activeSpec.nodes[addNodeId]
					if not (activeSpec.allocNodes and activeSpec.allocNodes[addNodeId]) then
						override.addNodes = { [vNode] = true }
					end
				end
				local okCalc, out = pcall(calcFunc, override, useFullDPS)
				if okCalc and out then
					local candCtx = (needsTreeRebuild or checkSlotChangesExemption(targetSlot) or itemMayAffectDefenseExemption(newItem))
						and { overrideForDefense = override }
						or { defenseMechanics = baseLightDM }
					local after = extractMetrics(out, b, candCtx)
					local delta = computeDelta(baseMetrics, after)
					local resIdx = #results + 1
					results[resIdx] = {
						id = cand.id,
						slotName = targetSlot,
						ok = true,
						before = baseMetrics,
						after = after,
						delta = delta,
					}
					overrideByResultIdx[resIdx] = override
				else
					results[#results + 1] = { id = cand.id, slotName = targetSlot, ok = false, error = tostring(out) }
				end
			end
		else
			results[#results + 1] = { id = cand.id, slotName = targetSlot, ok = false, error = tostring(newItem or "Missing slotName") }
		end
	end

	-- Top-K auxiliary minion survivability audit for candidate items:
	-- 1) Filter out candidates that ALREADY violate player/main-minion hard constraints first so illegal items
	--    never consume Top-K slots;
	-- 2) Budgeted full audit (default 450ms for Top-10) with explicit status marking (never silently skipped);
	-- 3) Shallow-copy before metrics per audited candidate to prevent mutating shared baseMetrics (P2-3).
	local baseAuxList = _minionSurv.collectProtectedAuxBaseline(b, 3)
	local auxAuditSummary = nil
	if #baseAuxList > 0 then
		local auxStartMs = GetTime() or 0
		local auxObjective = params.objective or "balanced"
		local _, configuredSpectres = isSpectreLimitProtected(b, baseMetrics)
		local eligibleRanked = {}
		local hardBrokenFallback = {}
		for idx, r in ipairs(results) do
			if r and r.ok and overrideByResultIdx[idx] then
				local sc = scoreMetricsDelta(r.delta, auxObjective)
				local broken = isHardConstraintBroken(baseMetrics, r.after, configuredSpectres)
				if not broken then
					eligibleRanked[#eligibleRanked + 1] = { idx = idx, sc = sc }
				else
					r.auxAuditStatus = "skipped_hard_broken"
					r.auxAuditTimedOut = false
					hardBrokenFallback[#hardBrokenFallback + 1] = { idx = idx, sc = sc }
				end
			end
		end
		table.sort(eligibleRanked, function(a, b2) return a.sc > b2.sc end)
		-- If all candidates already broke some player constraint (e.g. raw trade batch before bench craft),
		-- still audit top items from fallback so UI/intercepted reasons include aux minion violations!
		local auditQueue = #eligibleRanked > 0 and eligibleRanked or hardBrokenFallback
		if auditQueue == hardBrokenFallback then
			table.sort(auditQueue, function(a, b2) return a.sc > b2.sc end)
		end
		local budgetMs = tonumber(params.auxAuditBudgetMs) or 600
		local auxDeadline = auxStartMs + budgetMs
		local maxAuxAudit = math.min(#auditQueue, tonumber(params.auxAuditTopK) or 10)
		local auditedCount = 0
		local timedOutCount = 0
		for k = 1, #auditQueue do
			local idx = auditQueue[k].idx
			local r = results[idx]
			if k > maxAuxAudit then
				r.auxAuditStatus = "skipped_below_topk"
				r.auxAuditTimedOut = false
			elseif (GetTime() or 0) > auxDeadline then
				r.auxAuditStatus = "timed_out"
				r.auxAuditTimedOut = true
				timedOutCount = timedOutCount + 1
			else
				local afterAux, timedOut = _minionSurv.evaluateAuxForOverride(b, baseAuxList, overrideByResultIdx[idx], auxDeadline)
				if afterAux and #afterAux > 0 then
					_minionSurv.applyAuxAuditToRecord(r, baseAuxList, afterAux, timedOut)
					if timedOut then
						timedOutCount = timedOutCount + 1
					else
						auditedCount = auditedCount + 1
					end
				else
					r.auxAuditStatus = timedOut and "timed_out" or "completed"
					r.auxAuditTimedOut = timedOut == true
					if timedOut then timedOutCount = timedOutCount + 1 else auditedCount = auditedCount + 1 end
				end
			end
		end
		auxAuditSummary = {
			totalEligible = #eligibleRanked,
			targetTopK = maxAuxAudit,
			auditedCount = auditedCount,
			timedOutCount = timedOutCount,
			budgetMs = budgetMs,
			elapsedMs = math.max(0, (GetTime() or 0) - auxStartMs),
		}
	end

	return { before = baseMetrics, results = results, auxAuditSummary = auxAuditSummary }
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
		b = loadXmlIntoPoB(params.xml, params.configOverrides, params.mainSocketGroup, params.skillOverrides, params.minionConfig, params.mainActiveSkill, params.fullDpsGroupIndices, params.mercenaryConfig, params.activateUtilityFlasks, params.mainSkillPart)
	elseif not b or not currentBuildXml then
		error("No build loaded")
	end
	return runScreenSlotUniques(b, params)
end

function handlers.optimizeWatchersEye(params)
	params = params or {}
	local b = getBuild()
	if type(params.xml) == "string" and #params.xml >= 20 then
		b = loadXmlIntoPoB(params.xml, params.configOverrides, params.mainSocketGroup, params.skillOverrides, params.minionConfig, params.mainActiveSkill, params.fullDpsGroupIndices, params.mercenaryConfig, params.activateUtilityFlasks, params.mainSkillPart)
	elseif not b or not currentBuildXml then
		error("No build loaded")
	end
	return runOptimizeWatchersEye(b, params)
end

function handlers.evaluateReferenceDiffBatch(params)
	params = params or {}
	local b = getBuild()
	if type(params.xml) == "string" and #params.xml >= 20 then
		b = loadXmlIntoPoB(params.xml, params.configOverrides, params.mainSocketGroup, params.skillOverrides, params.minionConfig, params.mainActiveSkill, params.fullDpsGroupIndices, params.mercenaryConfig, params.activateUtilityFlasks, params.mainSkillPart)
	elseif not b or not currentBuildXml then
		error("No build loaded")
	end
	return runEvaluateReferenceDiffBatch(b, params)
end

function handlers.evaluateMultiPatchBundles(params)
	params = params or {}
	local b = nil
	if params.useCurrentBuild == true and currentBuildXml then
		b = getBuild()
	end
	if not b then
		local xml = params.xml or currentBuildXml
		if not xml then error("No build loaded") end
		b = loadXmlIntoPoB(xml, params.configOverrides, params.mainSocketGroup, params.skillOverrides, params.minionConfig, params.mainActiveSkill, params.fullDpsGroupIndices, params.mercenaryConfig, params.activateUtilityFlasks, params.mainSkillPart)
	end
	return runEvaluateMultiPatchBundles(b, params)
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
