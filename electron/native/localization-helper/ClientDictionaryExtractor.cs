using System.Buffers.Binary;
using System.Diagnostics;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using LibBundle3;

namespace LocalizationHelper;

/// <summary>
/// Pure read-only client dictionary extractor for Steam loose Bundles2 and standalone Content.ggpk.
/// Never writes any byte into the game directory and uses FileShare.ReadWrite | FileShare.Delete so
/// extraction remains safe even while the game client is running.
/// </summary>
internal static class ClientDictionaryExtractor {
    private const int MaxIndexBytes = 512 * 1024 * 1024;
    private const int MaxPathBytes = 4096;
    private const int MaxCsdFileBytes = 64 * 1024 * 1024;
    private const int MaxDatFileBytes = 128 * 1024 * 1024;
    private const int ExtractorVersion = 2;

    private static readonly Dictionary<string, string> FallbackLanguageTagSlotMap = new(StringComparer.OrdinalIgnoreCase) {
        ["en"] = "English",
        ["fr"] = "French",
        ["de"] = "German",
        ["es"] = "Spanish",
        ["ru"] = "Russian",
        ["th"] = "Thai",
        ["pt"] = "Portuguese",
        ["ko"] = "Korean",
        ["ja"] = "Japanese",
        ["zh-tw"] = "Traditional Chinese",
        ["zh_tw"] = "Traditional Chinese",
        ["zh-cn"] = "Simplified Chinese",
        ["zh_cn"] = "Simplified Chinese"
    };

    private static readonly UTF8Encoding Utf8Strict = new(false, true);
    private static readonly byte[] StatDescriptionsPrefixAscii = Encoding.ASCII.GetBytes("metadata/statdescriptions/");

    // Core localization tables aligned with ready.json for price-check, crafting, map rolling,
    // stash/bag, Faustus, Sanctum, and regex generation.
    internal static readonly string[] CoreDatTables = [
        "BaseItemTypes",
        "Words",
        "ItemClasses",
        "ClientStrings",
        "ClientStrings2",
        "Mods",
        "ActiveSkills",
        "GrantedEffects",
        "GemEffects",
        "AlternateQualityTypes",
        "HeistJobs",
        "NPCs",
        "ExpeditionFactions",
        "WorldAreas",
        "MonsterVarieties",
        "ReminderText",
        "DeepwaterRooms",
        "PassiveSkills",
        "AtlasExiles",
        "ElderGuardians",
        "MinionDoublingStatTypes",
        "SanctumDefenceIcons",
        "SanctumFloors",
        "SanctumPersistentEffects",
        "SanctumPersistentEffectCategories",
        "SanctumRoomTypes"
    ];

    private static readonly string[] ClientStringsCjkProbeKeys = [
        "GameName",
        "ItemPopupCorrupted",
        "ItemPopupUnidentified",
        "ItemDisplayStringRarity",
        "ItemDisplayStringItemClass",
        "ItemDisplayStringItemLevel",
        "ItemDisplayStringQuality"
    ];

    private sealed record BundleEntry(string Path, int UncompressedSize);
    private readonly record struct MatchedFile(string LogicalPath, int BundleIndex, int Offset, int Size);
    private readonly record struct DirectoryEntry(ulong Hash, int Offset, int Size, int RecursiveSize);

    internal static int RunCli(string[] args) {
        Console.InputEncoding = new UTF8Encoding(false);
        Console.OutputEncoding = new UTF8Encoding(false);
        string? gameDirectory = null;
        string? configPath = null;
        string? outputPath = null;
        for (int i = 0; i < args.Length; i++) {
            string arg = args[i];
            if ((arg == "--game" || arg == "--game-directory") && i + 1 < args.Length) {
                gameDirectory = args[++i];
            } else if ((arg == "--config" || arg == "--config-path") && i + 1 < args.Length) {
                configPath = args[++i];
            } else if ((arg == "--output" || arg == "-o") && i + 1 < args.Length) {
                outputPath = args[++i];
            }
        }
        try {
            if (string.IsNullOrWhiteSpace(gameDirectory)) {
                throw new UserError("缺少 --game 游戏安装目录参数", "missing_game_directory");
            }
            var request = new JsonObject {
                ["gameDirectory"] = gameDirectory
            };
            if (!string.IsNullOrWhiteSpace(configPath)) request["configPath"] = configPath;
            if (!string.IsNullOrWhiteSpace(outputPath)) request["outputPath"] = outputPath;
            object data = Extract(request);
            Console.WriteLine(JsonSerializer.Serialize(new { protocolVersion = 1, type = "result", success = true, data }, Program.Json));
            return 0;
        } catch (Exception error) {
            var classified = Program.ClassifyError(error, "extract-client-dictionary");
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

    internal static object Extract(JsonObject request) {
        var totalSw = Stopwatch.StartNew();
        string rawGame = request["gameDirectory"]?.GetValue<string>()
            ?? throw new UserError("缺少游戏安装目录参数", "missing_game_directory");
        string game = Path.TrimEndingDirectorySeparator(Path.GetFullPath(rawGame));
        PathSafety.RequireOrdinaryPath(game);

        string clientType = Program.DetectClientKind(game);
        if (clientType == "wegame_cn") {
            throw new UserError("所选目录为国服客户端，跳过国际服客户端词典提取", "cn_client_unsupported");
        }

        string configPath = request["configPath"]?.GetValue<string>() ?? GameTransaction.DefaultConfigPath();
        string configLanguage = GameTransaction.InspectConfigLanguage(configPath);
        string? outputPath = request["outputPath"]?.GetValue<string>();
        if (!string.IsNullOrWhiteSpace(outputPath)) {
            outputPath = ValidateSafeOutputPath(outputPath, game);
        } else {
            outputPath = null;
        }

        bool useGgpk = clientType == "standalone"
            || (!File.Exists(Path.Combine(game, "Bundles2", "_.index.bin")) && File.Exists(Path.Combine(game, "Content.ggpk")));
        string bundlesDir = Path.Combine(game, "Bundles2");
        string ggpkPath = Path.Combine(game, "Content.ggpk");

        // 1. Pure read-only shared index load & decompress.
        var indexReadSw = Stopwatch.StartNew();
        byte[] rawIndexBytes;
        if (useGgpk) {
            rawIndexBytes = GgpkArchive.ReadIndexBytes(ggpkPath, validateBundleIndex: false);
        } else {
            string indexPath = Path.Combine(bundlesDir, "_.index.bin");
            using var stream = NativeBundleValidation.OpenRead(indexPath);
            if (stream.Length > MaxIndexBytes) throw new InvalidDataException("Compressed index exceeds supported size");
            rawIndexBytes = new byte[checked((int)stream.Length)];
            stream.ReadExactly(rawIndexBytes);
        }
        string indexHash = Program.Hash(rawIndexBytes);

        byte[] indexBody;
        using (var ms = new MemoryStream(rawIndexBytes, false)) {
            NativeBundleValidation.ValidateEnvelope(ms, MaxIndexBytes);
            ms.Position = 0;
            using var indexBundle = new Bundle(ms, true);
            indexBody = indexBundle.ReadWithoutCache();
        }
        rawIndexBytes = [];
        long indexReadMs = indexReadSw.ElapsedMilliseconds;

        // 2. Parse bundle table & locate file/directory sections linearly (zero FileRecord graph).
        var indexScanSw = Stopwatch.StartNew();
        var layout = ParseIndexLayout(indexBody);

        // 3. Three-signal probe: production_Config.ini + data/languages.dat + data/clientstrings.datc64.
        const string languagesDatPath = "data/languages.dat";
        const string englishClientStringsPath = "data/clientstrings.datc64";
        var probeTargets = new Dictionary<ulong, string> {
            [PatchInspector.HashPath(languagesDatPath)] = languagesDatPath,
            [PatchInspector.HashPath(englishClientStringsPath)] = englishClientStringsPath
        };
        var probeMatches = MatchFilesLinear(indexBody, layout, probeTargets);
        var probeBytes = ReadMatchedFiles(probeMatches, layout.Bundles, useGgpk, ggpkPath, bundlesDir);

        Dictionary<string, string> languagesSlotMap = probeBytes.TryGetValue(languagesDatPath, out var langBytes)
            ? ResourceEngine.ParseLanguagesDatSlotMap(langBytes)
            : new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

        var (primarySchemas, fallbackSchemas) = LoadSchemas();
        bool englishSlotHasCjk = false;
        if (probeBytes.TryGetValue(englishClientStringsPath, out var enCsBytes)) {
            englishSlotHasCjk = ProbeClientStringsHasCjk(enCsBytes, primarySchemas, fallbackSchemas);
        }

        bool activeSlotHasCjk = false;
        string? candidateOtherSlot = ResolveCandidateNonEnglishSlot(configLanguage, languagesSlotMap);
        if (candidateOtherSlot != null) {
            string slotClientStringsPath = ResolveDatPrefix(candidateOtherSlot) + "clientstrings.datc64";
            var slotProbeTargets = new Dictionary<ulong, string> {
                [PatchInspector.HashPath(slotClientStringsPath)] = slotClientStringsPath
            };
            var slotProbeMatches = MatchFilesLinear(indexBody, layout, slotProbeTargets);
            var slotProbeBytes = ReadMatchedFiles(slotProbeMatches, layout.Bundles, useGgpk, ggpkPath, bundlesDir);
            foreach (var pair in slotProbeBytes) {
                probeBytes[pair.Key] = pair.Value;
            }
            if (probeBytes.TryGetValue(slotClientStringsPath, out var slotCsBytes)) {
                bool rejectJapaneseKana = string.Equals(candidateOtherSlot, "Japanese", StringComparison.OrdinalIgnoreCase);
                activeSlotHasCjk = ProbeClientStringsHasCjk(
                    slotCsBytes,
                    primarySchemas,
                    fallbackSchemas,
                    rejectJapaneseKana);
            }
        }

        var (detectedSlot, isEnglishOriginal, languagesDatSlot) = ResolveActiveSlot(
            configLanguage,
            languagesSlotMap,
            englishSlotHasCjk,
            activeSlotHasCjk);

        if (isEnglishOriginal) {
            long indexScanOnlyMs = indexScanSw.ElapsedMilliseconds;
            var englishResult = BuildPayload(
                clientType,
                indexHash,
                configLanguage,
                languagesDatSlot,
                englishSlotHasCjk,
                detectedSlot,
                isEnglishOriginal: true,
                datEntries: new JsonArray(),
                csdEntries: new JsonArray(),
                skippedTables: new JsonArray(),
                skippedCsdBlocks: 0,
                timing: new {
                    total = totalSw.ElapsedMilliseconds,
                    indexRead = indexReadMs,
                    indexScan = indexScanOnlyMs,
                    bundleRead = 0L,
                    datParse = 0L,
                    csdParse = 0L
                });
            return FinalizeResult(englishResult, outputPath);
        }

        // 4. Discover all metadata/statdescriptions/*.csd (and *.txt) paths + core DAT tables for active slot.
        string datPrefix = ResolveDatPrefix(detectedSlot);

        var extractTargets = new Dictionary<ulong, string>();
        var coreDatPathToTable = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (string tableName in CoreDatTables) {
            string lower = tableName.ToLowerInvariant();
            string logicalPath = datPrefix + lower + ".datc64";
            coreDatPathToTable[logicalPath] = tableName;
            if (!probeBytes.ContainsKey(logicalPath)) {
                extractTargets[PatchInspector.HashPath(logicalPath)] = logicalPath;
            }
        }

        var csdPaths = DiscoverStatDescriptionPaths(indexBody, layout);
        foreach (string csdPath in csdPaths) {
            extractTargets[PatchInspector.HashPath(csdPath)] = csdPath;
        }

        var extractMatches = MatchFilesLinear(indexBody, layout, extractTargets);
        indexBody = [];
        long indexScanMs = indexScanSw.ElapsedMilliseconds;

        // 5. Read all matched bundles in shared read-only mode grouped by bundle index.
        var bundleReadSw = Stopwatch.StartNew();
        var extractedFiles = ReadMatchedFiles(extractMatches, layout.Bundles, useGgpk, ggpkPath, bundlesDir);
        foreach (var pair in probeBytes) {
            if (!extractedFiles.ContainsKey(pair.Key)) {
                extractedFiles[pair.Key] = pair.Value;
            }
        }
        long bundleReadMs = bundleReadSw.ElapsedMilliseconds;

        // 6. Parse core DAT tables with per-table schema drift isolation.
        var datParseSw = Stopwatch.StartNew();
        var datEntries = new JsonArray();
        var skippedTables = new JsonArray();
        foreach (string tableName in CoreDatTables) {
            string lower = tableName.ToLowerInvariant();
            string logicalPath = datPrefix + lower + ".datc64";
            if (!extractedFiles.TryGetValue(logicalPath, out var bytes)) {
                skippedTables.Add(new JsonObject { ["table"] = lower, ["reason"] = "missing_file" });
                continue;
            }
            if (bytes.Length > MaxDatFileBytes) {
                skippedTables.Add(new JsonObject { ["table"] = lower, ["reason"] = "file_too_large" });
                continue;
            }
            var table = TryParseDatTable(bytes, tableName, primarySchemas, fallbackSchemas, out string? errorReason);
            if (table == null) {
                skippedTables.Add(new JsonObject { ["table"] = lower, ["reason"] = errorReason ?? "schema_mismatch" });
                continue;
            }
            if (table.LocalizedFields.Count == 0) continue;
            foreach (var rowPair in table.RowsById) {
                string id = rowPair.Key;
                int rowIndex = rowPair.Value;
                foreach (string field in table.LocalizedFields) {
                    string? text;
                    try {
                        text = table.ReadTextByRow(rowIndex, field);
                    } catch (Exception ex) when (ex is InvalidDataException or DecoderFallbackException) {
                        continue;
                    }
                    if (string.IsNullOrWhiteSpace(text) || text.Length > 65536 || text.IndexOf('\0') >= 0) continue;
                    datEntries.Add(new JsonObject {
                        ["table"] = lower,
                        ["id"] = id,
                        ["field"] = field,
                        ["text"] = text
                    });
                }
            }
        }
        long datParseMs = datParseSw.ElapsedMilliseconds;

        // 7. Parse all stat descriptions with per-file and per-block fault isolation.
        var csdParseSw = Stopwatch.StartNew();
        var csdEntries = new JsonArray();
        int skippedCsdBlocks = 0;
        foreach (string csdPath in csdPaths) {
            if (!extractedFiles.TryGetValue(csdPath, out var csdBytes)) continue;
            if (csdBytes.Length > MaxCsdFileBytes) {
                skippedTables.Add(new JsonObject { ["table"] = csdPath, ["reason"] = "file_too_large" });
                continue;
            }
            try {
                byte[] normalizedBytes = NormalizeCsdBytes(csdBytes);
                var statDesc = new StatDescriptions(normalizedBytes);
                skippedCsdBlocks += statDesc.SkippedDescriptionCount;
                var fileEntries = statDesc.ExtractClientEntries(csdPath, detectedSlot);
                foreach (var entry in fileEntries) {
                    csdEntries.Add(entry!.DeepClone());
                }
            } catch (Exception ex) when (ex is InvalidDataException or DecoderFallbackException) {
                skippedTables.Add(new JsonObject { ["table"] = csdPath, ["reason"] = ex.Message });
            }
        }
        long csdParseMs = csdParseSw.ElapsedMilliseconds;

        var payload = BuildPayload(
            clientType,
            indexHash,
            configLanguage,
            languagesDatSlot,
            englishSlotHasCjk,
            detectedSlot,
            isEnglishOriginal: false,
            datEntries,
            csdEntries,
            skippedTables,
            skippedCsdBlocks,
            timing: new {
                total = totalSw.ElapsedMilliseconds,
                indexRead = indexReadMs,
                indexScan = indexScanMs,
                bundleRead = bundleReadMs,
                datParse = datParseMs,
                csdParse = csdParseMs
            });
        return FinalizeResult(payload, outputPath);
    }

    private static string ValidateSafeOutputPath(string rawOutputPath, string gameDirectory) {
        string fullOutput = Path.GetFullPath(rawOutputPath);
        string fullGame = Path.TrimEndingDirectorySeparator(Path.GetFullPath(gameDirectory));
        string gamePrefix = fullGame + Path.DirectorySeparatorChar;
        if (string.Equals(fullOutput, fullGame, StringComparison.OrdinalIgnoreCase)
            || fullOutput.StartsWith(gamePrefix, StringComparison.OrdinalIgnoreCase)) {
            throw new UserError("输出缓存路径不得位于游戏安装目录内", "output_inside_game_directory");
        }
        string? parent = Path.GetDirectoryName(fullOutput);
        if (string.IsNullOrEmpty(parent)) {
            throw new UserError("输出缓存路径无效", "invalid_output_path");
        }
        Directory.CreateDirectory(parent);
        PathSafety.RequireOrdinaryPath(parent);
        return fullOutput;
    }

    private static JsonObject BuildPayload(
        string clientType,
        string indexHash,
        string configLanguage,
        string? languagesDatSlot,
        bool englishSlotHasCjk,
        string detectedSlot,
        bool isEnglishOriginal,
        JsonArray datEntries,
        JsonArray csdEntries,
        JsonArray skippedTables,
        int skippedCsdBlocks,
        object timing) {
        return new JsonObject {
            ["protocolVersion"] = 1,
            ["extractorVersion"] = ExtractorVersion,
            ["clientType"] = clientType,
            ["indexHash"] = indexHash,
            ["configLanguage"] = configLanguage,
            ["languagesDatSlot"] = languagesDatSlot,
            ["englishSlotHasCjk"] = englishSlotHasCjk,
            ["detectedSlot"] = detectedSlot,
            ["isEnglishOriginal"] = isEnglishOriginal,
            ["datEntries"] = datEntries,
            ["csdEntries"] = csdEntries,
            ["skippedTables"] = skippedTables,
            ["skippedCsdBlocks"] = skippedCsdBlocks,
            ["timingMs"] = JsonSerializer.SerializeToNode(timing, Program.Json)
        };
    }

    private static object FinalizeResult(JsonObject payload, string? outputPath) {
        if (outputPath == null) return payload;
        string tempPath = outputPath + ".tmp-" + Guid.NewGuid().ToString("N");
        try {
            File.WriteAllText(tempPath, payload.ToJsonString(Program.Json), new UTF8Encoding(false));
            File.Move(tempPath, outputPath, overwrite: true);
        } finally {
            if (File.Exists(tempPath)) {
                try { File.Delete(tempPath); } catch { }
            }
        }
        return new {
            protocolVersion = 1,
            extractorVersion = ExtractorVersion,
            clientType = payload["clientType"]?.GetValue<string>(),
            indexHash = payload["indexHash"]?.GetValue<string>(),
            configLanguage = payload["configLanguage"]?.GetValue<string>(),
            languagesDatSlot = payload["languagesDatSlot"]?.GetValue<string>(),
            englishSlotHasCjk = payload["englishSlotHasCjk"]?.GetValue<bool>() ?? false,
            detectedSlot = payload["detectedSlot"]?.GetValue<string>(),
            isEnglishOriginal = payload["isEnglishOriginal"]?.GetValue<bool>() ?? false,
            outputPath,
            datCount = payload["datEntries"]?.AsArray().Count ?? 0,
            csdCount = payload["csdEntries"]?.AsArray().Count ?? 0,
            skippedTables = payload["skippedTables"]?.DeepClone(),
            skippedCsdBlocks = payload["skippedCsdBlocks"]?.GetValue<int>() ?? 0,
            timingMs = payload["timingMs"]?.DeepClone()
        };
    }

    private static bool IsValidSlotName(string? slot) {
        if (string.IsNullOrWhiteSpace(slot)) return false;
        string trimmed = slot.Trim();
        if (trimmed.Length == 0 || trimmed.Length > 64) return false;
        foreach (char c in trimmed) {
            bool ok = (c >= 'A' && c <= 'Z')
                || (c >= 'a' && c <= 'z')
                || (c >= '0' && c <= '9')
                || c == ' '
                || c == '-'
                || c == '_';
            if (!ok) return false;
        }
        return true;
    }

    internal static string ResolveDatPrefix(string detectedSlot) {
        if (string.IsNullOrWhiteSpace(detectedSlot)
            || string.Equals(detectedSlot, "English", StringComparison.OrdinalIgnoreCase)) {
            return "data/";
        }
        return $"data/{detectedSlot.Trim().ToLowerInvariant()}/";
    }

    private static string NormalizeEffectiveTag(string configLanguage) {
        return string.IsNullOrWhiteSpace(configLanguage)
            || string.Equals(configLanguage, "missing", StringComparison.OrdinalIgnoreCase)
            || string.Equals(configLanguage, "duplicate", StringComparison.OrdinalIgnoreCase)
            ? "en"
            : configLanguage.Trim();
    }

    internal static string? ResolveCandidateNonEnglishSlot(
        string configLanguage,
        Dictionary<string, string> languagesSlotMap) {
        string effectiveTag = NormalizeEffectiveTag(configLanguage);
        if (!languagesSlotMap.TryGetValue(effectiveTag, out string? candidateSlot) || string.IsNullOrWhiteSpace(candidateSlot)) {
            FallbackLanguageTagSlotMap.TryGetValue(effectiveTag, out candidateSlot);
        }
        if (!IsValidSlotName(candidateSlot)) return null;
        string normalized = candidateSlot!.Trim();
        if (string.Equals(normalized, "English", StringComparison.OrdinalIgnoreCase)
            || string.Equals(normalized, "Traditional Chinese", StringComparison.OrdinalIgnoreCase)
            || string.Equals(normalized, "Simplified Chinese", StringComparison.OrdinalIgnoreCase)) {
            return null;
        }
        return normalized;
    }

    internal static (string DetectedSlot, bool IsEnglishOriginal, string? LanguagesDatSlot) ResolveActiveSlot(
        string configLanguage,
        Dictionary<string, string> languagesSlotMap,
        bool englishSlotHasCjk,
        bool activeSlotHasCjk = false) {
        string effectiveTag = NormalizeEffectiveTag(configLanguage);

        languagesSlotMap.TryGetValue(effectiveTag, out string? mappedSlot);

        if (string.Equals(mappedSlot, "Traditional Chinese", StringComparison.OrdinalIgnoreCase)) {
            return ("Traditional Chinese", false, mappedSlot);
        }
        if (string.Equals(mappedSlot, "Simplified Chinese", StringComparison.OrdinalIgnoreCase)) {
            return ("Simplified Chinese", false, mappedSlot);
        }
        if (string.Equals(effectiveTag, "zh-TW", StringComparison.OrdinalIgnoreCase)
            || string.Equals(effectiveTag, "zh_tw", StringComparison.OrdinalIgnoreCase)) {
            return ("Traditional Chinese", false, mappedSlot);
        }
        if (string.Equals(effectiveTag, "zh-CN", StringComparison.OrdinalIgnoreCase)
            || string.Equals(effectiveTag, "zh_cn", StringComparison.OrdinalIgnoreCase)) {
            return ("Simplified Chinese", false, mappedSlot);
        }
        string? candidateOtherSlot = ResolveCandidateNonEnglishSlot(configLanguage, languagesSlotMap);
        if (candidateOtherSlot != null) {
            if (activeSlotHasCjk) {
                return (candidateOtherSlot, false, mappedSlot);
            }
            return ("English", true, mappedSlot);
        }
        if (englishSlotHasCjk) {
            return ("English", false, mappedSlot);
        }
        return ("English", true, mappedSlot);
    }

    private static bool ContainsCjk(string? value) {
        if (string.IsNullOrEmpty(value)) return false;
        foreach (char c in value) {
            if (c >= '\u3400' && c <= '\u9FFF') return true;
        }
        return false;
    }

    private static bool ContainsJapaneseKana(string? value) {
        if (string.IsNullOrEmpty(value)) return false;
        foreach (char c in value) {
            if (c >= '\u3040' && c <= '\u30FF') return true;
        }
        return false;
    }

    private static byte[] NormalizeCsdBytes(byte[] bytes) {
        if (bytes.Length >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF) {
            string utf8Text = new UTF8Encoding(false, true).GetString(bytes, 3, bytes.Length - 3);
            byte[] utf16 = Encoding.Unicode.GetBytes(utf8Text);
            return [0xFF, 0xFE, .. utf16];
        }
        return bytes;
    }

    private static bool ProbeClientStringsHasCjk(
        byte[] bytes,
        Dictionary<string, JsonObject> primarySchemas,
        Dictionary<string, JsonObject> fallbackSchemas,
        bool rejectJapaneseKana = false) {
        var table = TryParseDatTable(bytes, "ClientStrings", primarySchemas, fallbackSchemas, out _);
        if (table == null) return false;
        bool hasCjk = false;
        foreach (string key in ClientStringsCjkProbeKeys) {
            if (!table.RowsById.ContainsKey(key)) continue;
            try {
                string val = table.ReadText(key, "Text");
                if (rejectJapaneseKana && ContainsJapaneseKana(val)) return false;
                if (ContainsCjk(val)) {
                    if (!rejectJapaneseKana) return true;
                    hasCjk = true;
                }
            } catch (Exception ex) when (ex is InvalidDataException or DecoderFallbackException) {
                // Ignore broken probe row
            }
        }
        return hasCjk;
    }

    private static (Dictionary<string, JsonObject> Primary, Dictionary<string, JsonObject> Fallback) LoadSchemas() {
        var primary = LoadSchemaMap(Path.Combine(AppContext.BaseDirectory, "schema.json"));
        var fallback = LoadSchemaMap(Path.Combine(AppContext.BaseDirectory, "source-schema-cn.json"));
        return (primary, fallback);
    }

    private static Dictionary<string, JsonObject> LoadSchemaMap(string filePath) {
        var map = new Dictionary<string, JsonObject>(StringComparer.OrdinalIgnoreCase);
        if (!File.Exists(filePath)) return map;
        try {
            var root = JsonNode.Parse(File.ReadAllText(filePath));
            var tables = root?["tables"] as JsonArray;
            if (tables == null) return map;
            ResourceEngine.EnableDisplayTextFields(tables);
            foreach (var node in tables) {
                var obj = node as JsonObject;
                string? name = obj?["name"]?.GetValue<string>();
                if (!string.IsNullOrEmpty(name) && obj != null) {
                    map[name] = obj;
                }
            }
        } catch {
            // Fall back cleanly if optional schema file cannot be read.
        }
        return map;
    }

    private static DatTable? TryParseDatTable(
        byte[] bytes,
        string tableName,
        Dictionary<string, JsonObject> primarySchemas,
        Dictionary<string, JsonObject> fallbackSchemas,
        out string? errorReason) {
        string? lastError = null;
        if (primarySchemas.TryGetValue(tableName, out var primarySchema)) {
            try {
                errorReason = null;
                return new DatTable(bytes, primarySchema, 2);
            } catch (Exception ex) when (ex is InvalidDataException or DecoderFallbackException) {
                lastError = ex.Message;
            }
        }
        if (fallbackSchemas.TryGetValue(tableName, out var fallbackSchema)) {
            try {
                errorReason = null;
                return new DatTable(bytes, fallbackSchema, 2);
            } catch (Exception ex) when (ex is InvalidDataException or DecoderFallbackException) {
                lastError = ex.Message;
            }
        }
        errorReason = lastError ?? "schema_unavailable";
        return null;
    }

    private sealed record IndexLayout(
        BundleEntry[] Bundles,
        int FileRecordOffset,
        int FileCount,
        DirectoryEntry[] Directories,
        int PathBundleOffset);

    private static IndexLayout ParseIndexLayout(byte[] body) {
        if (body.Length < 12 || body.Length > MaxIndexBytes) {
            throw new InvalidDataException("Index body has unsupported size");
        }
        ReadOnlySpan<byte> span = body;
        int pos = 0;
        int ReadInt() {
            if (pos > body.Length - 4) throw new InvalidDataException("Truncated index integer");
            int val = BinaryPrimitives.ReadInt32LittleEndian(body.AsSpan(pos, 4));
            pos += 4;
            return val;
        }

        int bundleCount = ReadInt();
        if (bundleCount < 0 || bundleCount > 1_000_000 || bundleCount > (span.Length - pos) / 9) {
            throw new InvalidDataException("Invalid index bundle count");
        }
        var bundles = new BundleEntry[bundleCount];
        for (int i = 0; i < bundleCount; i++) {
            int len = ReadInt();
            if (len <= 0 || len > MaxPathBytes || len > span.Length - pos - 4) {
                throw new InvalidDataException("Invalid index bundle path length");
            }
            string bundlePath = Utf8Strict.GetString(span.Slice(pos, len));
            pos += len;
            NativeBundleValidation.ValidateRelative(bundlePath);
            int size = ReadInt();
            if (size < 0) throw new InvalidDataException("Invalid index bundle uncompressed size");
            bundles[i] = new BundleEntry(bundlePath, size);
        }

        int fileCount = ReadInt();
        if (fileCount < 0 || fileCount > 10_000_000 || fileCount > (span.Length - pos) / 20) {
            throw new InvalidDataException("Invalid index file count");
        }
        int fileRecordOffset = pos;
        pos = checked(pos + fileCount * 20);

        int dirCount = ReadInt();
        if (dirCount < 0 || dirCount > 1_000_000 || dirCount > (span.Length - pos) / 20) {
            throw new InvalidDataException("Invalid index directory count");
        }
        var directories = new DirectoryEntry[dirCount];
        for (int i = 0; i < dirCount; i++) {
            ulong hash = BinaryPrimitives.ReadUInt64LittleEndian(span.Slice(pos, 8));
            int offset = BinaryPrimitives.ReadInt32LittleEndian(span.Slice(pos + 8, 4));
            int size = BinaryPrimitives.ReadInt32LittleEndian(span.Slice(pos + 12, 4));
            int recursiveSize = BinaryPrimitives.ReadInt32LittleEndian(span.Slice(pos + 16, 4));
            if (offset < 0 || size < 0 || recursiveSize < 0) {
                throw new InvalidDataException("Negative index directory range");
            }
            directories[i] = new DirectoryEntry(hash, offset, size, recursiveSize);
            pos += 20;
        }
        return new IndexLayout(bundles, fileRecordOffset, fileCount, directories, pos);
    }

    private static List<MatchedFile> MatchFilesLinear(byte[] body, IndexLayout layout, Dictionary<ulong, string> targets) {
        var matched = new List<MatchedFile>(targets.Count);
        if (targets.Count == 0) return matched;
        ReadOnlySpan<byte> span = body;
        int bundleCount = layout.Bundles.Length;
        int recordStart = layout.FileRecordOffset;
        for (int i = 0; i < layout.FileCount; i++) {
            int p = recordStart + i * 20;
            ulong hash = BinaryPrimitives.ReadUInt64LittleEndian(span.Slice(p, 8));
            if (!targets.TryGetValue(hash, out string? logicalPath)) continue;
            int bIdx = BinaryPrimitives.ReadInt32LittleEndian(span.Slice(p + 8, 4));
            if ((uint)bIdx >= (uint)bundleCount) {
                throw new InvalidDataException("Index file points beyond its bundle");
            }
            int offset = BinaryPrimitives.ReadInt32LittleEndian(span.Slice(p + 12, 4));
            int size = BinaryPrimitives.ReadInt32LittleEndian(span.Slice(p + 16, 4));
            if (offset < 0 || size < 0 || (long)offset + size > layout.Bundles[bIdx].UncompressedSize) {
                throw new InvalidDataException("Index file points beyond its bundle");
            }
            matched.Add(new MatchedFile(logicalPath, bIdx, offset, size));
        }
        return matched;
    }

    private static bool AsciiStartsWithIgnoreCase(ReadOnlySpan<byte> value, ReadOnlySpan<byte> prefix) {
        if (value.Length < prefix.Length) return false;
        for (int i = 0; i < prefix.Length; i++) {
            byte a = value[i];
            if (a is >= (byte)'A' and <= (byte)'Z') a = (byte)(a + 32);
            if (a != prefix[i]) return false;
        }
        return true;
    }

    private static List<string> DiscoverStatDescriptionPaths(byte[] body, IndexLayout layout) {
        var found = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (layout.Directories.Length == 0 || body.Length - layout.PathBundleOffset < 60) {
            return [];
        }
        byte[] pathBytes;
        using (var ms = new MemoryStream(body, layout.PathBundleOffset, body.Length - layout.PathBundleOffset, false)) {
            NativeBundleValidation.ValidateEnvelope(ms, MaxIndexBytes);
            ms.Position = 0;
            using var pathBundle = new Bundle(ms, true);
            pathBytes = pathBundle.ReadWithoutCache();
        }
        ReadOnlySpan<byte> span = pathBytes;
        foreach (var dir in layout.Directories) {
            if (dir.Size < 4 || (long)dir.Offset + dir.Size > pathBytes.Length) continue;
            int position = dir.Offset;
            int end = dir.Offset + dir.Size;
            var prefixes = new List<byte[]>();
            bool inBase = false;
            bool dirMayMatch = false;
            while (position <= end - 4) {
                int reference = BinaryPrimitives.ReadInt32LittleEndian(span.Slice(position, 4));
                position += 4;
                if (reference == 0) {
                    inBase = !inBase;
                    if (inBase) {
                        prefixes.Clear();
                        dirMayMatch = false;
                    }
                    continue;
                }
                if (reference < 0) break;
                int start = position;
                while (position < end && span[position] != 0) position++;
                if (position >= end) break;
                int len = position - start;
                position++;
                if (len > MaxPathBytes) break;

                int prefixIdx = reference - 1;
                byte[] combined;
                if (prefixIdx < prefixes.Count) {
                    byte[] parent = prefixes[prefixIdx];
                    if (parent.Length + len > MaxPathBytes) break;
                    combined = new byte[parent.Length + len];
                    parent.CopyTo(combined, 0);
                    span.Slice(start, len).CopyTo(combined.AsSpan(parent.Length));
                } else {
                    combined = span.Slice(start, len).ToArray();
                }

                if (inBase) {
                    prefixes.Add(combined);
                    if (AsciiStartsWithIgnoreCase(combined, StatDescriptionsPrefixAscii)
                        || (combined.Length < StatDescriptionsPrefixAscii.Length
                            && AsciiStartsWithIgnoreCase(StatDescriptionsPrefixAscii, combined))) {
                        dirMayMatch = true;
                    }
                } else {
                    if (!dirMayMatch && !AsciiStartsWithIgnoreCase(combined, StatDescriptionsPrefixAscii)) {
                        continue;
                    }
                    if (!AsciiStartsWithIgnoreCase(combined, StatDescriptionsPrefixAscii)) continue;
                    string decoded;
                    try {
                        decoded = Utf8Strict.GetString(combined).ToLowerInvariant();
                    } catch (DecoderFallbackException) {
                        continue;
                    }
                    if (decoded.EndsWith(".csd", StringComparison.Ordinal)
                        || decoded.EndsWith(".txt", StringComparison.Ordinal)) {
                        found.Add(decoded);
                    }
                }
            }
        }
        return found.Order(StringComparer.Ordinal).ToList();
    }

    private static Dictionary<string, byte[]> ReadMatchedFiles(
        List<MatchedFile> matchedFiles,
        BundleEntry[] bundles,
        bool useGgpk,
        string ggpkPath,
        string bundlesDir) {
        var result = new Dictionary<string, byte[]>(StringComparer.OrdinalIgnoreCase);
        foreach (var group in matchedFiles.GroupBy(item => item.BundleIndex)) {
            var bundleInfo = bundles[group.Key];
            string relativeBundlePath = bundleInfo.Path + ".bundle.bin";
            using Stream bundleStream = useGgpk
                ? GgpkArchive.OpenBundleStream(ggpkPath, relativeBundlePath)
                : NativeBundleValidation.OpenRead(NativeBundleValidation.Resolve(bundlesDir, relativeBundlePath));
            using var bundle = new Bundle(bundleStream, true);
            foreach (var item in group) {
                if (item.Offset < 0 || item.Size < 0 || (long)item.Offset + item.Size > bundle.UncompressedSize) {
                    throw new InvalidDataException("Index file points beyond its bundle");
                }
                result[item.LogicalPath] = bundle.ReadWithoutCache(item.Offset, item.Size).ToArray();
            }
        }
        return result;
    }

    public static int SelfTest(string directory) {
        var root = Path.Combine(Path.GetFullPath(directory), "client-dict-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        int cases = 0;
        void Require(bool condition, string message) {
            if (!condition) throw new InvalidDataException("ClientDictionaryExtractor self-test failed: " + message);
        }

        // Build synthetic DAT binaries matching real schema.json layouts for ClientStrings & Words (or minimal valid tables).
        var (primarySchemas, _) = LoadSchemas();
        var clientStringsSchema = primarySchemas["ClientStrings"];
        var itemClassesSchema = primarySchemas["ItemClasses"];
        byte[] BuildSyntheticDat(JsonObject schema, (string Id, string Field, string Value)[] rows) {
            var columns = schema["columns"]!.AsArray();
            int rowSize = 0;
            int idOffset = -1;
            string idType = "string";
            var fieldOffsets = new Dictionary<string, int>(StringComparer.Ordinal);
            foreach (var col in columns) {
                var obj = col!.AsObject();
                string type = obj["type"]!.GetValue<string>();
                bool isArray = obj["array"]?.GetValue<bool>() == true || type == "array";
                int size = isArray ? 16 : type switch {
                    "bool" => 1, "i16" or "u16" => 2,
                    "i32" or "u32" or "f32" or "enumrow" => 4,
                    "string" or "row" => 8, "foreignrow" => 16,
                    _ => throw new InvalidDataException("Unsupported column type")
                };
                if (obj["interval"]?.GetValue<bool>() == true) size *= 2;
                string? name = obj["name"]?.GetValue<string>();
                if (name == "Id") { idOffset = rowSize; idType = type; }
                if (name != null && type == "string" && !isArray) fieldOffsets[name] = rowSize;
                rowSize += size;
            }
            int poolOffset = 4 + rows.Length * rowSize;
            using var ms = new MemoryStream();
            ms.Write(new byte[poolOffset + 8]);
            ms.GetBuffer().AsSpan(poolOffset, 8).Fill(0xBB);
            BinaryPrimitives.WriteUInt32LittleEndian(ms.GetBuffer(), (uint)rows.Length);
            ulong WriteUtf16(string s) {
                ulong ptr = (ulong)(ms.Length - poolOffset);
                ms.Position = ms.Length;
                ms.Write(Encoding.Unicode.GetBytes(s));
                ms.Write(new byte[2]);
                return ptr;
            }
            for (int r = 0; r < rows.Length; r++) {
                int baseOff = 4 + r * rowSize;
                if (idType == "string") {
                    ulong idPtr = WriteUtf16(rows[r].Id);
                    BinaryPrimitives.WriteUInt64LittleEndian(ms.GetBuffer().AsSpan(baseOff + idOffset, 8), idPtr);
                }
                ulong valPtr = WriteUtf16(rows[r].Value);
                BinaryPrimitives.WriteUInt64LittleEndian(ms.GetBuffer().AsSpan(baseOff + fieldOffsets[rows[r].Field], 8), valPtr);
                // Ensure all other string columns point to an empty string terminator at pool + 8 (valid pointer >= 8).
                ulong emptyPtr = WriteUtf16("");
                foreach (var pair in fieldOffsets) {
                    if (pair.Key == "Id" || pair.Key == rows[r].Field) continue;
                    BinaryPrimitives.WriteUInt64LittleEndian(ms.GetBuffer().AsSpan(baseOff + pair.Value, 8), emptyPtr);
                }
            }
            return ms.ToArray();
        }

        byte[] BuildLanguagesDat(bool swapFrToTw) {
            using var ms = new MemoryStream();
            using var writer = new BinaryWriter(ms, Encoding.Unicode, true);
            var rows = new[] {
                (0, new[] { "English", "English", "en", "" }),
                (1, new[] { swapFrToTw ? "Traditional Chinese" : "French", swapFrToTw ? "繁體中文" : "Français", "fr", "" }),
                (2, new[] { swapFrToTw ? "French" : "Traditional Chinese", swapFrToTw ? "Français" : "繁體中文", "zh-TW", "" }),
                (3, new[] { "German", "Deutsch", "de", "" }),
                (4, new[] { "Japanese", "日本語", "ja", "" })
            };
            writer.Write(rows.Length);
            foreach (var row in rows) {
                writer.Write(row.Item1);
                foreach (string s in row.Item2) {
                    writer.Write(Encoding.Unicode.GetBytes(s));
                    writer.Write((ushort)0);
                }
                writer.Write(new byte[12]);
            }
            return ms.ToArray();
        }

        void WriteSyntheticSteamClient(string gameDir, Dictionary<string, byte[]> files) {
            string bundlesDir = Path.Combine(gameDir, "Bundles2");
            Directory.CreateDirectory(bundlesDir);
            File.WriteAllText(Path.Combine(gameDir, "PathOfExileSteam.exe"), "");
            using var payloadMs = new MemoryStream();
            var records = new List<(string Path, ulong Hash, int Offset, int Size)>();
            foreach (var pair in files) {
                int offset = (int)payloadMs.Length;
                payloadMs.Write(pair.Value);
                records.Add((pair.Key.ToLowerInvariant(), PatchInspector.HashPath(pair.Key), offset, pair.Value.Length));
            }
            byte[] bundlePayload = payloadMs.ToArray();
            File.WriteAllBytes(Path.Combine(bundlesDir, "test.bundle.bin"), NativeBundleValidation.BuildRawEnvelope(bundlePayload));

            // Build path directory bundle for all paths.
            using var dirPathMs = new MemoryStream();
            using var dirPathWriter = new BinaryWriter(dirPathMs, Encoding.UTF8, true);
            foreach (var rec in records) {
                dirPathWriter.Write(1);
                dirPathWriter.Write(Encoding.UTF8.GetBytes(rec.Path));
                dirPathWriter.Write((byte)0);
            }
            byte[] dirPathRaw = dirPathMs.ToArray();
            byte[] dirPathBundle = NativeBundleValidation.BuildRawEnvelope(dirPathRaw);

            using var indexBodyMs = new MemoryStream();
            using var idxWriter = new BinaryWriter(indexBodyMs, Encoding.UTF8, true);
            idxWriter.Write(1);
            byte[] bundleName = Encoding.UTF8.GetBytes("test");
            idxWriter.Write(bundleName.Length);
            idxWriter.Write(bundleName);
            idxWriter.Write(bundlePayload.Length);
            idxWriter.Write(records.Count);
            foreach (var rec in records) {
                idxWriter.Write(rec.Hash);
                idxWriter.Write(0);
                idxWriter.Write(rec.Offset);
                idxWriter.Write(rec.Size);
            }
            idxWriter.Write(1);
            idxWriter.Write(PatchInspector.HashPath("metadata/statdescriptions"));
            idxWriter.Write(0);
            idxWriter.Write(dirPathRaw.Length);
            idxWriter.Write(dirPathRaw.Length);
            idxWriter.Write(dirPathBundle);
            idxWriter.Flush();
            File.WriteAllBytes(Path.Combine(bundlesDir, "_.index.bin"), NativeBundleValidation.BuildRawEnvelope(indexBodyMs.ToArray()));
        }

        const string sampleCsd = """
description
    1 base_maximum_life
    1
        # "{0:+d} to maximum Life"
    lang "Traditional Chinese"
    1
        # "{0:+d} 編年史生命"

description
    1 broken_malformed
    1
        invalid line without quotes

description
    1 base_strength
    1
        # "{0:+d} to Strength"
    lang "Traditional Chinese"
    1
        # "{0:+d} 編年史力量"
""";

        const string overwrittenEnCsd = """
description
    1 base_maximum_life
    1
        # "{0:+d} 独创最大生命值"
""";

        try {
            // Case 1: Pure English original client -> immediate isEnglishOriginal: true, zero dat/csd extracted.
            string enDir = Path.Combine(root, "pure-en");
            string enConfig = Path.Combine(root, "en_Config.ini");
            File.WriteAllText(enConfig, "[LANGUAGE]\r\nlanguage=en\r\n");
            WriteSyntheticSteamClient(enDir, new Dictionary<string, byte[]> {
                ["data/languages.dat"] = BuildLanguagesDat(false),
                ["data/clientstrings.datc64"] = BuildSyntheticDat(clientStringsSchema, [("GameName", "Text", "Path of Exile"), ("ItemPopupCorrupted", "Text", "Corrupted")]),
                ["metadata/statdescriptions/stat_descriptions.csd"] = [0xFF, 0xFE, .. Encoding.Unicode.GetBytes(sampleCsd)]
            });
            var enRes = (JsonObject)Extract(new JsonObject { ["gameDirectory"] = enDir, ["configPath"] = enConfig });
            Require(enRes["isEnglishOriginal"]!.GetValue<bool>(), "pure English client must report isEnglishOriginal=true");
            Require(enRes["datEntries"]!.AsArray().Count == 0 && enRes["csdEntries"]!.AsArray().Count == 0, "pure English client must extract zero entries");
            cases++;

            // Case 2: Third-party patch directly overwriting English slot (language=en + CJK in English clientstrings) + corrupt single table tolerance.
            string overwriteDir = Path.Combine(root, "en-overwrite");
            string outFile = Path.Combine(root, "out-overwrite.json");
            WriteSyntheticSteamClient(overwriteDir, new Dictionary<string, byte[]> {
                ["data/languages.dat"] = BuildLanguagesDat(false),
                ["data/clientstrings.datc64"] = BuildSyntheticDat(clientStringsSchema, [("GameName", "Text", "流放之路"), ("ItemPopupCorrupted", "Text", "已瓦尔化")]),
                ["data/itemclasses.datc64"] = [0x01, 0x02, 0x03, 0x04], // intentionally corrupted single table
                ["metadata/statdescriptions/stat_descriptions.csd"] = [0xFF, 0xFE, .. Encoding.Unicode.GetBytes(overwrittenEnCsd)]
            });
            var overwriteSummary = Extract(new JsonObject { ["gameDirectory"] = overwriteDir, ["configPath"] = enConfig, ["outputPath"] = outFile });
            Require(File.Exists(outFile), "outputPath must be written");
            var overwriteData = JsonNode.Parse(File.ReadAllText(outFile))!.AsObject();
            Require(!overwriteData["isEnglishOriginal"]!.GetValue<bool>(), "overwritten English slot must report isEnglishOriginal=false");
            Require(overwriteData["detectedSlot"]!.GetValue<string>() == "English", "overwritten English slot must use English slot");
            Require(overwriteData["datEntries"]!.AsArray().Any(e => e?["table"]?.GetValue<string>() == "clientstrings" && e?["id"]?.GetValue<string>() == "ItemPopupCorrupted" && e?["text"]?.GetValue<string>() == "已瓦尔化"), "must extract overwritten English clientstrings");
            Require(overwriteData["csdEntries"]!.AsArray().Any(e => e?["text"]?.GetValue<string>() == "{0:+d} 独创最大生命值"), "must extract overwritten English csd block");
            Require(overwriteData["skippedTables"]!.AsArray().Any(s => s?["table"]?.GetValue<string>() == "itemclasses"), "corrupted single table must be skipped gracefully");
            cases += 2;

            // Case 3: Swapped fr -> Traditional Chinese slot + malformed CSD block isolation.
            string swappedDir = Path.Combine(root, "fr-swapped-tw");
            string frConfig = Path.Combine(root, "fr_Config.ini");
            File.WriteAllText(frConfig, "[LANGUAGE]\r\nlanguage=fr\r\n");
            WriteSyntheticSteamClient(swappedDir, new Dictionary<string, byte[]> {
                ["data/languages.dat"] = BuildLanguagesDat(true),
                ["data/clientstrings.datc64"] = BuildSyntheticDat(clientStringsSchema, [("GameName", "Text", "Path of Exile")]),
                ["data/traditional chinese/itemclasses.datc64"] = BuildSyntheticDat(itemClassesSchema, [("Belt", "Name", "編年史腰帶")]),
                ["metadata/statdescriptions/stat_descriptions.csd"] = [0xFF, 0xFE, .. Encoding.Unicode.GetBytes(sampleCsd)]
            });
            var swappedRes = (JsonObject)Extract(new JsonObject { ["gameDirectory"] = swappedDir, ["configPath"] = frConfig });
            Require(!swappedRes["isEnglishOriginal"]!.GetValue<bool>(), "fr->TW swapped client must report isEnglishOriginal=false");
            Require(swappedRes["detectedSlot"]!.GetValue<string>() == "Traditional Chinese", "fr->TW swapped client must detect Traditional Chinese slot");
            Require(swappedRes["skippedCsdBlocks"]!.GetValue<int>() == 1, "malformed CSD block must be isolated and counted");
            Require(swappedRes["csdEntries"]!.AsArray().Count == 2, "valid CSD blocks around malformed block must survive");
            Require(swappedRes["datEntries"]!.AsArray().Any(e => e?["table"]?.GetValue<string>() == "itemclasses" && e?["text"]?.GetValue<string>() == "編年史腰帶"), "must extract TW slot DAT entries");
            cases += 2;

            // Case 4: Output inside gameDirectory must be rejected (read-only boundary).
            bool rejectedInsideGame = false;
            try {
                _ = Extract(new JsonObject { ["gameDirectory"] = swappedDir, ["configPath"] = frConfig, ["outputPath"] = Path.Combine(swappedDir, "evil.json") });
            } catch (UserError) {
                rejectedInsideGame = true;
            }
            Require(rejectedInsideGame, "outputPath inside gameDirectory must be rejected");
            cases++;

            // Case 5: French slot reused by third-party Chinese patch (language=fr, pristine Languages.dat fr->French, CJK in data/french/clientstrings.datc64).
            const string frenchSlotChineseCsd = """
description
    1 base_maximum_life
    1
        # "{0:+d} to maximum Life"
    lang "French"
    1
        # "{0:+d} 法语槽最大生命"
""";
            string frCjkDir = Path.Combine(root, "fr-slot-cjk");
            WriteSyntheticSteamClient(frCjkDir, new Dictionary<string, byte[]> {
                ["data/languages.dat"] = BuildLanguagesDat(false),
                ["data/clientstrings.datc64"] = BuildSyntheticDat(clientStringsSchema, [("GameName", "Text", "Path of Exile"), ("ItemPopupCorrupted", "Text", "Corrupted")]),
                ["data/french/clientstrings.datc64"] = BuildSyntheticDat(clientStringsSchema, [("GameName", "Text", "流放之路"), ("ItemPopupCorrupted", "Text", "已瓦尔化")]),
                ["data/french/itemclasses.datc64"] = BuildSyntheticDat(itemClassesSchema, [("Belt", "Name", "法语槽腰带")]),
                ["metadata/statdescriptions/stat_descriptions.csd"] = [0xFF, 0xFE, .. Encoding.Unicode.GetBytes(frenchSlotChineseCsd)]
            });
            var frCjkRes = (JsonObject)Extract(new JsonObject { ["gameDirectory"] = frCjkDir, ["configPath"] = frConfig });
            Require(!frCjkRes["isEnglishOriginal"]!.GetValue<bool>(), "French slot with CJK must report isEnglishOriginal=false");
            Require(frCjkRes["detectedSlot"]!.GetValue<string>() == "French", "French slot with CJK must detect French slot");
            Require(frCjkRes["languagesDatSlot"]!.GetValue<string>() == "French", "French slot with CJK must preserve languagesDatSlot=French");
            Require(frCjkRes["datEntries"]!.AsArray().Any(e => e?["table"]?.GetValue<string>() == "itemclasses" && e?["text"]?.GetValue<string>() == "法语槽腰带"), "must extract French slot DAT entries");
            Require(frCjkRes["csdEntries"]!.AsArray().Any(e => e?["text"]?.GetValue<string>() == "{0:+d} 法语槽最大生命"), "must extract French slot CSD entries");
            cases += 2;

            // Case 6: Pure French client (language=fr, no CJK in data/french/clientstrings.datc64) must NOT extract.
            string pureFrDir = Path.Combine(root, "pure-fr");
            WriteSyntheticSteamClient(pureFrDir, new Dictionary<string, byte[]> {
                ["data/languages.dat"] = BuildLanguagesDat(false),
                ["data/clientstrings.datc64"] = BuildSyntheticDat(clientStringsSchema, [("GameName", "Text", "Path of Exile"), ("ItemPopupCorrupted", "Text", "Corrupted")]),
                ["data/french/clientstrings.datc64"] = BuildSyntheticDat(clientStringsSchema, [("GameName", "Text", "Path of Exile"), ("ItemPopupCorrupted", "Text", "Corrompu")]),
                ["data/french/itemclasses.datc64"] = BuildSyntheticDat(itemClassesSchema, [("Belt", "Name", "Ceintures")]),
                ["metadata/statdescriptions/stat_descriptions.csd"] = [0xFF, 0xFE, .. Encoding.Unicode.GetBytes(frenchSlotChineseCsd)]
            });
            var pureFrRes = (JsonObject)Extract(new JsonObject { ["gameDirectory"] = pureFrDir, ["configPath"] = frConfig });
            Require(pureFrRes["isEnglishOriginal"]!.GetValue<bool>(), "pure French client must report isEnglishOriginal=true");
            Require(pureFrRes["languagesDatSlot"]!.GetValue<string>() == "French", "pure French client must report languagesDatSlot=French");
            Require(pureFrRes["datEntries"]!.AsArray().Count == 0 && pureFrRes["csdEntries"]!.AsArray().Count == 0, "pure French client must extract zero entries");
            cases++;

            // Case 7: German slot reused by third-party Chinese patch (language=de -> German).
            const string germanSlotChineseCsd = """
description
    1 base_maximum_life
    1
        # "{0:+d} to maximum Life"
    lang "German"
    1
        # "{0:+d} 德语槽最大生命"
""";
            string deConfig = Path.Combine(root, "de_Config.ini");
            File.WriteAllText(deConfig, "[LANGUAGE]\r\nlanguage=de\r\n");
            string deCjkDir = Path.Combine(root, "de-slot-cjk");
            WriteSyntheticSteamClient(deCjkDir, new Dictionary<string, byte[]> {
                ["data/languages.dat"] = BuildLanguagesDat(false),
                ["data/clientstrings.datc64"] = BuildSyntheticDat(clientStringsSchema, [("GameName", "Text", "Path of Exile")]),
                ["data/german/clientstrings.datc64"] = BuildSyntheticDat(clientStringsSchema, [("ItemPopupCorrupted", "Text", "已腐化")]),
                ["data/german/itemclasses.datc64"] = BuildSyntheticDat(itemClassesSchema, [("Belt", "Name", "德语槽腰带")]),
                ["metadata/statdescriptions/stat_descriptions.csd"] = [0xFF, 0xFE, .. Encoding.Unicode.GetBytes(germanSlotChineseCsd)]
            });
            var deCjkRes = (JsonObject)Extract(new JsonObject { ["gameDirectory"] = deCjkDir, ["configPath"] = deConfig });
            Require(!deCjkRes["isEnglishOriginal"]!.GetValue<bool>(), "German slot with CJK must report isEnglishOriginal=false");
            Require(deCjkRes["detectedSlot"]!.GetValue<string>() == "German", "German slot with CJK must detect German slot");
            Require(deCjkRes["datEntries"]!.AsArray().Any(e => e?["table"]?.GetValue<string>() == "itemclasses" && e?["text"]?.GetValue<string>() == "德语槽腰带"), "must extract German slot DAT entries");
            Require(deCjkRes["csdEntries"]!.AsArray().Any(e => e?["text"]?.GetValue<string>() == "{0:+d} 德语槽最大生命"), "must extract German slot CSD entries");
            cases++;

            // Case 8: Pure Japanese client (with Kana + Kanji) must NOT be misclassified as Chinese; Chinese-in-Japanese-slot without Kana MUST be detected.
            string jaConfig = Path.Combine(root, "ja_Config.ini");
            File.WriteAllText(jaConfig, "[LANGUAGE]\r\nlanguage=ja\r\n");
            string pureJaDir = Path.Combine(root, "pure-ja");
            WriteSyntheticSteamClient(pureJaDir, new Dictionary<string, byte[]> {
                ["data/languages.dat"] = BuildLanguagesDat(false),
                ["data/clientstrings.datc64"] = BuildSyntheticDat(clientStringsSchema, [("GameName", "Text", "Path of Exile")]),
                ["data/japanese/clientstrings.datc64"] = BuildSyntheticDat(clientStringsSchema, [("ItemPopupCorrupted", "Text", "コラプト状態"), ("ItemPopupUnidentified", "Text", "未鑑定")])
            });
            var pureJaRes = (JsonObject)Extract(new JsonObject { ["gameDirectory"] = pureJaDir, ["configPath"] = jaConfig });
            Require(pureJaRes["isEnglishOriginal"]!.GetValue<bool>(), "pure Japanese client with Kana must not be misclassified as Chinese");

            string jaCjkDir = Path.Combine(root, "ja-slot-cjk");
            WriteSyntheticSteamClient(jaCjkDir, new Dictionary<string, byte[]> {
                ["data/languages.dat"] = BuildLanguagesDat(false),
                ["data/clientstrings.datc64"] = BuildSyntheticDat(clientStringsSchema, [("GameName", "Text", "Path of Exile")]),
                ["data/japanese/clientstrings.datc64"] = BuildSyntheticDat(clientStringsSchema, [("ItemPopupCorrupted", "Text", "已腐化"), ("ItemPopupUnidentified", "Text", "未鉴定")]),
                ["data/japanese/itemclasses.datc64"] = BuildSyntheticDat(itemClassesSchema, [("Belt", "Name", "日语槽腰带")])
            });
            var jaCjkRes = (JsonObject)Extract(new JsonObject { ["gameDirectory"] = jaCjkDir, ["configPath"] = jaConfig });
            Require(!jaCjkRes["isEnglishOriginal"]!.GetValue<bool>(), "Japanese slot hijacked with Chinese must report isEnglishOriginal=false");
            Require(jaCjkRes["detectedSlot"]!.GetValue<string>() == "Japanese", "Japanese slot hijacked with Chinese must detect Japanese slot");
            cases++;

            return cases;
        } finally {
            if (Directory.Exists(root)) {
                try { Directory.Delete(root, true); } catch { }
            }
        }
    }
}
