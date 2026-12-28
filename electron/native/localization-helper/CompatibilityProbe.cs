using System.Buffers.Binary;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using LibBundle3;
using BundleIndex = LibBundle3.Index;

namespace LocalizationHelper;

/// <summary>
/// Strictly read-only compatibility probe for international PoE1 installations (Steam, Epic and Standalone).
/// Never writes any file or touches running game process memory.
/// </summary>
internal static class CompatibilityProbe {
    private const int MaxExecutableBytes = 268_435_456;
    private const int MaxProfileBytes = 256 * 1024;
    private const int MaxMismatchedTables = 20;
    private static readonly Regex SafeTableNameRegex = new(@"^[A-Za-z0-9_.-]{1,64}$", RegexOptions.CultureInvariant);
    private static readonly Regex SafeBuildIdRegex = new(@"^[0-9]{4,20}$", RegexOptions.CultureInvariant);
    private static readonly Regex SafeHashRegex = new(@"^[a-f0-9]{64}$", RegexOptions.CultureInvariant);
    private static readonly Regex SafeVersionRegex = new(@"^[0-9][a-zA-Z0-9._-]{0,39}$", RegexOptions.CultureInvariant);

    internal static int RunCli(string[] args) {
        Console.InputEncoding = new UTF8Encoding(false);
        Console.OutputEncoding = new UTF8Encoding(false);
        try {
            var request = ParseCliArgs(args);
            var data = Probe(request);
            Console.WriteLine(JsonSerializer.Serialize(new { protocolVersion = 1, type = "result", success = true, data }, Program.Json));
            return 0;
        } catch (Exception error) {
            var classified = Program.ClassifyError(error, "probe-compatibility");
            Console.Error.WriteLine($"[{classified.Phase}] {classified.ErrorType} reasonCode={classified.ReasonCode} hresult=0x{error.HResult:x8}");
            Console.WriteLine(JsonSerializer.Serialize(new {
                protocolVersion = 1,
                type = "result",
                success = false,
                error = new {
                    code = classified.Code,
                    message = classified.Message,
                    reasonCode = classified.ReasonCode,
                    phase = classified.Phase,
                    errorType = classified.ErrorType
                }
            }, Program.Json));
            return 1;
        }
    }

    private static JsonObject ParseCliArgs(string[] args) {
        string? game = null, clientKind = null, marketProfile = null, storageRoot = null, legacyGame = null;
        for (int i = 0; i < args.Length; i++) {
            string flag = args[i];
            string RequireValue() => i + 1 < args.Length ? args[++i] : throw new UserError($"缺少参数 {flag} 的值");
            switch (flag) {
                case "--game":
                case "--game-directory":
                    game = RequireValue();
                    break;
                case "--client-kind":
                    clientKind = RequireValue();
                    break;
                case "--market-profile":
                    marketProfile = RequireValue();
                    break;
                case "--storage-root":
                    storageRoot = RequireValue();
                    break;
                case "--legacy-game-directory":
                    legacyGame = RequireValue();
                    break;
                default:
                    throw new UserError($"不支持的参数 {flag}");
            }
        }
        if (string.IsNullOrWhiteSpace(game)) {
            throw new UserError("缺少 --game 游戏目录参数");
        }
        var request = new JsonObject {
            ["protocolVersion"] = 1,
            ["operation"] = "probe-compatibility",
            ["gameDirectory"] = game
        };
        if (!string.IsNullOrWhiteSpace(clientKind)) request["clientKind"] = clientKind;
        if (!string.IsNullOrWhiteSpace(marketProfile)) request["marketProfilePath"] = marketProfile;
        if (!string.IsNullOrWhiteSpace(storageRoot)) request["storageRoot"] = storageRoot;
        if (!string.IsNullOrWhiteSpace(legacyGame)) request["legacyGameDirectory"] = legacyGame;
        return request;
    }

    internal static object Probe(JsonObject request) {
        string rawGame = request["gameDirectory"]?.GetValue<string>() ?? throw new UserError("缺少游戏安装目录");
        if (!Path.IsPathFullyQualified(rawGame)) throw new UserError("游戏安装目录必须是绝对路径");
        string game = Path.TrimEndingDirectorySeparator(Path.GetFullPath(rawGame));
        if (!Directory.Exists(game)) throw new UserError("游戏安装目录不存在");
        if (Program.IsTencentCnDirectory(game)) throw new UserError("所选目录为国服客户端，游戏汉化仅支持国际服客户端");

        string detectedKind = Program.DetectClientKind(game);
        string? requestedKind = request["clientKind"]?.GetValue<string>();
        string clientKind = requestedKind is "steam" or "standalone" or "epic" ? requestedKind : detectedKind;
        if (clientKind is not ("steam" or "standalone" or "epic")) {
            throw new UserError("不支持的国际服客户端类型");
        }

        string? storageRoot = request["storageRoot"]?.GetValue<string>();
        string? legacyGame = request["legacyGameDirectory"]?.GetValue<string>();
        string? marketProfilePath = request["marketProfilePath"]?.GetValue<string>();

        string? buildId = clientKind == "steam" ? TryReadSteamBuildId(game) : null;
        var (rawVersion, versionSource, logMtimeMs) = Program.GameVersionDetails(game);
        string? detectedGameVersion = rawVersion != "unverified" && SafeVersionRegex.IsMatch(rawVersion) ? rawVersion : null;

        // Executable hash & optional Steam market PE compatibility probe (strictly read-only).
        string? executablePath = ResolveExecutablePath(game, clientKind);
        byte[]? exeBytes = executablePath != null ? TryReadFileShared(executablePath, MaxExecutableBytes) : null;
        string? executableSha256 = exeBytes != null ? Program.Hash(exeBytes) : null;

        string marketStatus = clientKind == "steam" ? "not_checked" : "not_applicable";
        string? marketFailureCode = null;
        string? marketBaselineBuildId = null;
        bool? marketValidatedInGame = null;
        if (clientKind == "steam") {
            string? resolvedProfilePath = ResolveMarketProfilePath(marketProfilePath);
            if (resolvedProfilePath != null) {
                var profile = TryLoadJsonObjectShared(resolvedProfilePath, MaxProfileBytes);
                if (profile != null) {
                    string? profileBuildId = profile["buildId"]?.GetValue<string>();
                    if (!string.IsNullOrEmpty(profileBuildId) && SafeBuildIdRegex.IsMatch(profileBuildId)) {
                        marketBaselineBuildId = profileBuildId;
                    }
                    if (exeBytes != null) {
                        var (status, failureCode, resolved) = MarketCompatibility.Probe(exeBytes, profile);
                        marketStatus = status;
                        marketFailureCode = failureCode;
                        marketValidatedInGame = resolved?["validatedInGame"]?.GetValue<bool>();
                    }
                }
            }
        }

        // Read-only index hash + schema validation.
        string? currentIndexHash = null;
        string? officialIndexHash = null;
        bool? hasManagedPatch = null;
        string schemaStatus = "check_deferred";
        var mismatchedTables = new List<string>();
        int checkedTables = 0;

        try {
            byte[] rawIndex = Program.UsesGgpkLayout(game)
                ? GgpkArchive.ReadIndexBytes(Path.Combine(game, "Content.ggpk"))
                : NativeBundleValidation.ReadIndex(Path.Combine(game, "Bundles2", "_.index.bin"));
            currentIndexHash = Program.Hash(rawIndex);
            bool managed = ManagedPatchIndex.HasManagedReferences(rawIndex);
            hasManagedPatch = managed;
            officialIndexHash = ResolveOfficialIndexHash(game, storageRoot, legacyGame, currentIndexHash, managed);

            var schemaResult = ProbeSchemas(game, clientKind, rawIndex);
            schemaStatus = schemaResult.Status;
            mismatchedTables = schemaResult.MismatchedTables;
            checkedTables = schemaResult.CheckedTables;
        } catch (Exception error) when (
            error is IOException
            or UnauthorizedAccessException
            or UserError
            or InvalidDataException
            or JsonException
            or DllNotFoundException
            or IndexOutOfRangeException
            or ArgumentOutOfRangeException
            or OverflowException
            or FormatException) {
            // Archive/index corruption, file lock, reparse link, schema.json corruption, or codec/decode errors
            // must degrade safely to check_deferred so we never falsely emit schema_mismatch or drop market results.
            schemaStatus = "check_deferred";
            mismatchedTables = [];
        }

        return new {
            clientKind,
            detectedGameVersion,
            detectedGameVersionSource = detectedGameVersion != null ? versionSource : null,
            detectedGameVersionLogMtimeMs = detectedGameVersion != null ? logMtimeMs : null,
            buildId,
            executableSha256,
            currentIndexHash,
            officialIndexHash,
            hasManagedPatch,
            localizationSchemaStatus = schemaStatus,
            mismatchedTables,
            checkedTables,
            marketCompatibilityStatus = marketStatus,
            marketFailureCode = marketStatus == "incompatible" ? marketFailureCode : null,
            marketBaselineBuildId,
            marketValidatedInGame
        };
    }

    private static string? ResolveExecutablePath(string game, string clientKind) {
        string[] candidates = clientKind == "standalone"
            ? ["PathOfExile_x64.exe", "PathOfExile.exe"]
            : clientKind == "epic"
                ? ["PathOfExile_x64EGS.exe", "PathOfExileEGS.exe"]
                : ["PathOfExileSteam.exe", "PathOfExile_x64Steam.exe"];
        foreach (string name in candidates) {
            string candidate = Path.Combine(game, name);
            if (File.Exists(candidate)) return candidate;
        }
        return null;
    }

    private static string? ResolveMarketProfilePath(string? requestedPath) {
        if (!string.IsNullOrWhiteSpace(requestedPath)) {
            string full = Path.GetFullPath(requestedPath);
            return File.Exists(full) ? full : null;
        }
        string bundled = Path.Combine(AppContext.BaseDirectory, "market-compatibility.json");
        return File.Exists(bundled) ? bundled : null;
    }

    private static byte[]? TryReadFileShared(string filePath, int maxBytes) {
        try {
            using var stream = new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            if (stream.Length <= 0 || stream.Length > maxBytes) return null;
            byte[] buffer = new byte[checked((int)stream.Length)];
            int total = 0;
            while (total < buffer.Length) {
                int read = stream.Read(buffer, total, buffer.Length - total);
                if (read <= 0) break;
                total += read;
            }
            return total == buffer.Length ? buffer : null;
        } catch {
            return null;
        }
    }

    private static JsonObject? TryLoadJsonObjectShared(string filePath, int maxBytes) {
        byte[]? bytes = TryReadFileShared(filePath, maxBytes);
        if (bytes == null) return null;
        try {
            return JsonNode.Parse(bytes)?.AsObject();
        } catch {
            return null;
        }
    }

    private static string? TryReadSteamBuildId(string game) {
        try {
            string? parentName = Directory.GetParent(game)?.Name;
            string? steamapps = Directory.GetParent(game)?.Parent?.FullName;
            if (!string.Equals(parentName, "common", StringComparison.OrdinalIgnoreCase)
                || steamapps == null
                || !string.Equals(Path.GetFileName(steamapps), "steamapps", StringComparison.OrdinalIgnoreCase)) {
                return null;
            }
            string manifest = Path.Combine(steamapps, "appmanifest_238960.acf");
            byte[]? bytes = TryReadFileShared(manifest, 1024 * 1024);
            if (bytes == null) return null;
            string text = Encoding.UTF8.GetString(bytes);
            var match = Regex.Match(text, "\"buildid\"\\s+\"([^\"]*)\"", RegexOptions.CultureInvariant);
            string build = match.Success ? match.Groups[1].Value : "";
            return SafeBuildIdRegex.IsMatch(build) ? build : null;
        } catch {
            return null;
        }
    }

    private static string? ResolveOfficialIndexHash(string game, string? storageRoot, string? legacyGame, string currentIndexHash, bool hasManagedPatch) {
        if (!hasManagedPatch) return currentIndexHash;
        if (string.IsNullOrWhiteSpace(storageRoot) || !Path.IsPathFullyQualified(storageRoot)) return null;
        try {
            string scoped = GameTransaction.ResolveStorage(game, storageRoot, legacyGame, verifyLegacyIndex: false);
            var active = TryLoadJsonObjectShared(Path.Combine(scoped, "transaction-active.json"), 1024 * 1024);
            var baseline = TryLoadJsonObjectShared(Path.Combine(scoped, "baseline.json"), 1024 * 1024);
            string? activeOutput = active?["outputHash"]?.GetValue<string>();
            string? baselineHash = baseline?["indexHash"]?.GetValue<string>();
            if (activeOutput == currentIndexHash && !string.IsNullOrEmpty(baselineHash) && SafeHashRegex.IsMatch(baselineHash)) {
                return baselineHash;
            }
        } catch {
            // Optional metadata lookup failure never blocks probe.
        }
        return null;
    }

    internal sealed record SchemaProbeResult(string Status, List<string> MismatchedTables, int CheckedTables);

    private static SchemaProbeResult ProbeSchemas(string game, string clientKind, byte[] rawIndex) {
        string schemaPath = Path.Combine(AppContext.BaseDirectory, "schema.json");
        var schemaRoot = TryLoadJsonObjectShared(schemaPath, 16 * 1024 * 1024);
        if (schemaRoot?["tables"] is not JsonArray tables) {
            return new SchemaProbeResult("check_deferred", [], 0);
        }
        ResourceEngine.EnableDisplayTextFields(tables);

        var targetSchemas = new List<(string Name, string LowerName, JsonObject Schema)>();
        JsonObject? clientStringsSchema = null;
        foreach (var node in tables) {
            var schema = node?.AsObject();
            string? name = schema?["name"]?.GetValue<string>();
            if (string.IsNullOrEmpty(name)) continue;
            if (string.Equals(name, "ClientStrings", StringComparison.Ordinal)) {
                clientStringsSchema = schema;
            }
            var columns = schema!["columns"] as JsonArray;
            if (columns == null) continue;
            bool hasLocalizedScalarString = columns.Any(c =>
                c?["localized"]?.GetValue<bool>() == true
                && c?["type"]?.GetValue<string>() == "string"
                && c?["array"]?.GetValue<bool>() != true
                && c?["interval"]?.GetValue<bool>() != true
                && c?["file"] == null
                && c?["files"] == null);
            if (hasLocalizedScalarString) {
                targetSchemas.Add((name, name.ToLowerInvariant(), schema));
            }
        }

        using var index = Program.UsesGgpkLayout(game)
            ? new BundleIndex(new MemoryStream(rawIndex), false, false, new GgpkReadOnlyBundleFactory(Path.Combine(game, "Content.ggpk")))
            : new BundleIndex(new MemoryStream(rawIndex), false, false, new ReadOnlyFactory(Path.Combine(game, "Bundles2")));

        var mismatched = new List<string>();
        var mismatchedSet = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        void RecordMismatch(string tableName) {
            if (!SafeTableNameRegex.IsMatch(tableName)) return;
            if (mismatchedSet.Add(tableName) && mismatched.Count < MaxMismatchedTables) {
                mismatched.Add(tableName);
            }
        }

        var filesToExtract = new List<LibBundle3.Records.FileRecord>();
        var fileMap = new Dictionary<ulong, (string Name, JsonObject Schema, int CodeUnitSize, bool IsClientStrings)>();

        if (clientStringsSchema != null) {
            foreach (var (ext, unit) in new[] { ("datc64", 2), ("datcl64", 4) }) {
                if (index.TryGetFile($"data/clientstrings.{ext}", out var csFile) && csFile != null) {
                    if (fileMap.TryAdd(csFile.PathHash, ("ClientStrings", clientStringsSchema, unit, true))) {
                        filesToExtract.Add(csFile);
                    }
                }
            }
        }

        foreach (var (name, lowerName, schema) in targetSchemas) {
            if (string.Equals(name, "ClientStrings", StringComparison.OrdinalIgnoreCase)) continue;
            if (index.TryGetFile($"data/{lowerName}.datc64", out var file) && file != null) {
                if (fileMap.TryAdd(file.PathHash, (name, schema, 2, false))) {
                    filesToExtract.Add(file);
                }
            }
        }

        if (filesToExtract.Count == 0) {
            return new SchemaProbeResult("check_deferred", [], 0);
        }

        int checkedCount = 0;
        int extractFailures = 0;
        bool sawClientStrings = false;
        BundleIndex.Extract(filesToExtract, (file, maybeBytes) => {
            if (!fileMap.TryGetValue(file.PathHash, out var meta)) return false;
            if (maybeBytes == null) {
                extractFailures++;
                return false;
            }
            checkedCount++;
            byte[] data = maybeBytes.Value.ToArray();
            if (meta.IsClientStrings) {
                sawClientStrings = true;
                try {
                    var table = new DatTable(data, meta.Schema, meta.CodeUnitSize);
                    if (table.IdField != "Id") {
                        RecordMismatch("ClientStrings");
                    }
                } catch (Exception error) when (error is InvalidDataException or DecoderFallbackException) {
                    RecordMismatch("ClientStrings");
                }
                return false;
            }
            if (!ValidateDatTableStructure(data, meta.Schema, meta.CodeUnitSize)) {
                RecordMismatch(meta.Name);
            }
            return false;
        });

        if (mismatched.Count > 0) {
            return new SchemaProbeResult("schema_mismatch", mismatched, checkedCount);
        }
        if (checkedCount == 0 || !sawClientStrings || extractFailures > 0) {
            return new SchemaProbeResult("check_deferred", [], checkedCount);
        }

        return new SchemaProbeResult("compatible", [], checkedCount);
    }

    internal static bool ValidateDatTableStructure(byte[] bytes, JsonObject schema, int codeUnitSize) {
        if (bytes.Length < 12) return false;
        uint rowCountU32 = BinaryPrimitives.ReadUInt32LittleEndian(bytes);
        if (rowCountU32 > 10_000_000) return false;
        int rowCount = (int)rowCountU32;
        if (schema["columns"] is not JsonArray definitions) return false;

        int offset = 0;
        var localizedStringOffsets = new List<int>();
        foreach (var node in definitions) {
            if (node is not JsonObject column) return false;
            string? type = column["type"]?.GetValue<string>();
            if (string.IsNullOrEmpty(type)) return false;
            bool isArray = column["array"]?.GetValue<bool>() == true || type == "array";
            int size = isArray ? 16 : type switch {
                "bool" => 1,
                "i16" or "u16" => 2,
                "i32" or "u32" or "f32" or "enumrow" => 4,
                "string" or "row" => 8,
                "foreignrow" => 16,
                _ => -1
            };
            if (size <= 0) return false;
            bool isInterval = column["interval"]?.GetValue<bool>() == true;
            if (isInterval) size = checked(size * 2);
            if (!isArray && !isInterval && type == "string" && size == 8 && column["localized"]?.GetValue<bool>() == true) {
                localizedStringOffsets.Add(offset);
            }
            offset = checked(offset + size);
        }
        int rowSize = offset;
        if (rowSize <= 0) return false;
        long poolLong = 4L + (long)rowCount * rowSize;
        if (poolLong > bytes.Length - 8) return false;
        int poolOffset = (int)poolLong;
        ReadOnlySpan<byte> marker = [0xbb, 0xbb, 0xbb, 0xbb, 0xbb, 0xbb, 0xbb, 0xbb];
        if (!bytes.AsSpan(poolOffset, 8).SequenceEqual(marker)) return false;

        // Validate localized string pointers stay within the string pool and are properly null-terminated.
        if (rowCount > 0 && localizedStringOffsets.Count > 0) {
            int poolLength = bytes.Length - poolOffset;
            int step = rowCount <= 2048 ? 1 : Math.Max(1, rowCount / 512);
            for (int row = 0; row < rowCount; row += step) {
                if (!ValidateRowStringPointers(bytes, row, rowSize, poolOffset, poolLength, codeUnitSize, localizedStringOffsets)) {
                    return false;
                }
            }
            if (step > 1 && !ValidateRowStringPointers(bytes, rowCount - 1, rowSize, poolOffset, poolLength, codeUnitSize, localizedStringOffsets)) {
                return false;
            }
        }
        return true;
    }

    private static bool ValidateRowStringPointers(
        byte[] bytes, int row, int rowSize, int poolOffset, int poolLength, int codeUnitSize, List<int> stringOffsets) {
        int rowBase = 4 + row * rowSize;
        foreach (int colOffset in stringOffsets) {
            ulong pointer = BinaryPrimitives.ReadUInt64LittleEndian(bytes.AsSpan(rowBase + colOffset, 8));
            if (pointer < 8 || pointer > (ulong)(poolLength - codeUnitSize)) return false;
            int start = checked(poolOffset + (int)pointer);
            int maxScan = Math.Min(bytes.Length - codeUnitSize, start + 65536 * codeUnitSize);
            bool terminated = false;
            for (int pos = start; pos <= maxScan; pos += codeUnitSize) {
                bool isZero = true;
                for (int b = 0; b < codeUnitSize; b++) {
                    if (bytes[pos + b] != 0) { isZero = false; break; }
                }
                if (isZero) { terminated = true; break; }
            }
            if (!terminated) return false;
        }
        return true;
    }

    internal static int SelfTest(string tempRoot) {
        int cases = 0;
        static void Require(bool condition, string message) {
            if (!condition) throw new InvalidDataException($"CompatibilityProbe self-test failed: {message}");
        }

        // 1. ValidateDatTableStructure accepts valid DAT64 table and rejects corrupted row size / marker / bad pointer.
        var simpleSchema = JsonNode.Parse("""
        {
          "name": "TestStrings",
          "columns": [
            { "name": "Id", "type": "string", "array": false, "localized": false, "unique": true },
            { "name": "Text", "type": "string", "array": false, "localized": true, "unique": false }
          ]
        }
        """)!.AsObject();
        byte[] validDat = BuildSimpleDat64([("GameName", "Path of Exile")]);
        Require(ValidateDatTableStructure(validDat, simpleSchema, 2), "valid DAT64 rejected"); cases++;

        byte[] badMarker = (byte[])validDat.Clone();
        badMarker[4 + 16] = 0xaa;
        Require(!ValidateDatTableStructure(badMarker, simpleSchema, 2), "corrupted 0xBB marker accepted"); cases++;

        byte[] badRowSize = (byte[])validDat.Clone();
        BinaryPrimitives.WriteUInt32LittleEndian(badRowSize, 999);
        Require(!ValidateDatTableStructure(badRowSize, simpleSchema, 2), "oversized row count accepted"); cases++;

        byte[] badPointer = (byte[])validDat.Clone();
        BinaryPrimitives.WriteUInt64LittleEndian(badPointer.AsSpan(4 + 8, 8), 999_999);
        Require(!ValidateDatTableStructure(badPointer, simpleSchema, 2), "out-of-range string pointer accepted"); cases++;

        // 2. MarketCompatibility.Probe returns structured failure codes.
        var (exeBytes, profile) = MarketCompatibility.CreateTestFixture();
        var okProbe = MarketCompatibility.Probe(exeBytes, profile);
        Require(okProbe.Status == "compatible" && okProbe.FailureCode == null, "matching market fixture failed"); cases++;

        byte[] mutatedSearchBuilder = exeBytes.ToArray();
        mutatedSearchBuilder[0x400 + 0x100 + 70] ^= 1;
        var fnProbe = MarketCompatibility.Probe(mutatedSearchBuilder, profile);
        Require(fnProbe.Status == "incompatible" && fnProbe.FailureCode == "function_mismatch:searchBuilder", $"unexpected fn failure code: {fnProbe.FailureCode}"); cases++;

        byte[] mutatedSiteKey = exeBytes.ToArray();
        mutatedSiteKey[0x1a00] ^= 1;
        var siteProbe = MarketCompatibility.Probe(mutatedSiteKey, profile);
        Require(siteProbe.Status == "incompatible" && siteProbe.FailureCode == "site_mismatch:itemsReader", $"unexpected site failure code: {siteProbe.FailureCode}"); cases++;

        byte[] truncatedPe = exeBytes[..0x100];
        var peProbe = MarketCompatibility.Probe(truncatedPe, profile);
        Require(peProbe.Status == "incompatible" && peProbe.FailureCode == "pe_layout_invalid", $"unexpected PE failure code: {peProbe.FailureCode}"); cases++;

        // 3. CLI argument parser validation.
        var cliReq = ParseCliArgs(["--game", Path.Combine(tempRoot, "fake-game"), "--client-kind", "steam", "--market-profile", Path.Combine(tempRoot, "profile.json")]);
        Require(cliReq["operation"]?.GetValue<string>() == "probe-compatibility" && cliReq["clientKind"]?.GetValue<string>() == "steam", "CLI parse failed"); cases++;

        // 4. Corrupted Bundles2/_.index.bin must degrade to check_deferred (never schema_mismatch) and preserve marketCompatibilityStatus.
        string corruptRoot = Path.Combine(Path.GetFullPath(tempRoot), "probe-corrupt-" + Guid.NewGuid().ToString("N"));
        try {
            string steamapps = Path.Combine(corruptRoot, "steamapps");
            string fakeGame = Path.Combine(steamapps, "common", "Path of Exile");
            Directory.CreateDirectory(Path.Combine(fakeGame, "Bundles2"));
            File.WriteAllText(Path.Combine(steamapps, "appmanifest_238960.acf"), "\"AppState\" { \"appid\" \"238960\" \"installdir\" \"Path of Exile\" \"buildid\" \"27400000\" \"StateFlags\" \"4\" }");
            File.WriteAllBytes(Path.Combine(fakeGame, "Bundles2", "_.index.bin"), [1, 2, 3, 4, 5]);
            File.WriteAllBytes(Path.Combine(fakeGame, "PathOfExileSteam.exe"), exeBytes);
            string profilePath = Path.Combine(corruptRoot, "market-compatibility.json");
            File.WriteAllText(profilePath, profile.ToJsonString());
            var probeNode = JsonSerializer.SerializeToNode(Probe(new JsonObject {
                ["protocolVersion"] = 1,
                ["operation"] = "probe-compatibility",
                ["gameDirectory"] = fakeGame,
                ["clientKind"] = "steam",
                ["marketProfilePath"] = profilePath
            }), Program.Json)!.AsObject();
            Require(probeNode["localizationSchemaStatus"]?.GetValue<string>() == "check_deferred", "corrupt index must yield check_deferred");
            Require((probeNode["mismatchedTables"] as JsonArray)?.Count == 0, "corrupt index must have empty mismatchedTables");
            Require(probeNode["marketCompatibilityStatus"]?.GetValue<string>() == "compatible", "corrupt index must preserve marketCompatibilityStatus");
            cases++;
        } finally {
            if (Directory.Exists(corruptRoot)) {
                try { Directory.Delete(corruptRoot, true); } catch { }
            }
        }

        // 5. Epic loose Bundles2 installation: detected as epic, resolves EGS executable, non-Steam market status is not_applicable.
        string epicRoot = Path.Combine(Path.GetFullPath(tempRoot), "probe-epic-" + Guid.NewGuid().ToString("N"));
        try {
            string epicGame = Path.Combine(epicRoot, "Epic Games", "PathOfExile");
            Directory.CreateDirectory(Path.Combine(epicGame, "Bundles2"));
            File.WriteAllBytes(Path.Combine(epicGame, "PathOfExile_x64EGS.exe"), exeBytes);
            File.WriteAllBytes(Path.Combine(epicGame, "Bundles2", "_.index.bin"), [1, 2, 3, 4, 5]);
            Require(Program.DetectClientKind(epicGame) == "epic", "Epic loose Bundles2 directory was not detected as epic");
            var epicProbeNode = JsonSerializer.SerializeToNode(Probe(new JsonObject {
                ["protocolVersion"] = 1,
                ["operation"] = "probe-compatibility",
                ["gameDirectory"] = epicGame,
                ["clientKind"] = "epic"
            }), Program.Json)!.AsObject();
            Require(epicProbeNode["clientKind"]?.GetValue<string>() == "epic", "Epic probe did not return clientKind epic");
            Require(epicProbeNode["marketCompatibilityStatus"]?.GetValue<string>() == "not_applicable", "Epic probe market status must be not_applicable");
            Require(epicProbeNode["executableSha256"]?.GetValue<string>() == Program.Hash(exeBytes), "Epic probe did not hash EGS executable");
            Require(epicProbeNode["localizationSchemaStatus"]?.GetValue<string>() == "check_deferred", "Epic corrupt index must degrade to check_deferred");
            cases++;
        } finally {
            if (Directory.Exists(epicRoot)) {
                try { Directory.Delete(epicRoot, true); } catch { }
            }
        }

        return cases;
    }

    private static byte[] BuildSimpleDat64((string Id, string Text)[] rows) {
        using var pool = new MemoryStream();
        pool.Write([0xbb, 0xbb, 0xbb, 0xbb, 0xbb, 0xbb, 0xbb, 0xbb]);
        using var table = new MemoryStream();
        byte[] countBytes = new byte[4];
        BinaryPrimitives.WriteUInt32LittleEndian(countBytes, (uint)rows.Length);
        table.Write(countBytes);
        byte[] ptrBuf = new byte[8];
        foreach (var (id, text) in rows) {
            ulong idPtr = (ulong)pool.Length;
            pool.Write(Encoding.Unicode.GetBytes(id));
            pool.Write([0, 0]);
            ulong textPtr = (ulong)pool.Length;
            pool.Write(Encoding.Unicode.GetBytes(text));
            pool.Write([0, 0]);
            BinaryPrimitives.WriteUInt64LittleEndian(ptrBuf, idPtr);
            table.Write(ptrBuf);
            BinaryPrimitives.WriteUInt64LittleEndian(ptrBuf, textPtr);
            table.Write(ptrBuf);
        }
        table.Write(pool.ToArray());
        return table.ToArray();
    }
}
