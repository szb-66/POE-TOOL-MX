using System.Buffers.Binary;
using System.Diagnostics;
using System.Globalization;
using System.Text;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using LibBundle3;

namespace LocalizationHelper;

/// <summary>
/// Read-only, zero-FileRecord-allocation patch inspector for PoE1 loose Bundles2 and standalone Content.ggpk.
/// </summary>
internal static class PatchInspector {
    private const int MaxIndexBytes = 512 * 1024 * 1024;
    private const int MaxPathBytes = 4096;
    private static readonly UTF8Encoding Utf8Strict = new(false, true);

    private static readonly string[] CoreCsdPaths = [
        "metadata/statdescriptions/stat_descriptions.csd",
        "metadata/statdescriptions/map_stat_descriptions.csd",
        "metadata/statdescriptions/chest_stat_descriptions.csd"
    ];

    private static readonly string[] CoreEnvPaths = [
        "metadata/environmentsettings/1_1_1.env",
        "metadata/environmentsettings/1_1_2_night.env",
        "metadata/environmentsettings/1_1_3a_dark.env",
        "metadata/environmentsettings/1_1_4_1.env",
        "metadata/environmentsettings/1_1_5.env",
        "metadata/environmentsettings/1_2_1.env",
        "metadata/environmentsettings/1_2_3.env",
        "metadata/environmentsettings/1_3_1.env"
    ];

    private const string CharacterOtPath = "metadata/characters/character.ot";
    private const string MonsterOtPath = "metadata/monsters/monster.ot";
    private const string BloomGatherShaderPath = "shaders/bloomgather.hlsl";
    private const string MinimapVisibilityShaderPath = "shaders/minimap_visibility_pixel.hlsl";

    // High-frequency stable stat IDs used for cross-checking text rewrites against catalog.json / mapMechanicAffixCatalog.json.
    private static readonly HashSet<string> ProbeStatIds = new(StringComparer.OrdinalIgnoreCase) {
        "base_maximum_life",
        "base_maximum_mana",
        "base_maximum_energy_shield",
        "base_fire_damage_resistance_%",
        "base_cold_damage_resistance_%",
        "base_lightning_damage_resistance_%",
        "base_chaos_damage_resistance_%",
        "base_resist_all_elements_%",
        "base_movement_velocity_+%",
        "attack_speed_+%",
        "base_cast_speed_+%",
        "local_physical_damage_+%",
        "additional_strength",
        "additional_dexterity",
        "additional_intelligence",
        "additional_all_attributes",
        "base_critical_strike_multiplier_+",
        "base_spell_damage_+%",
        "base_item_found_rarity_+%",
        "map_monsters_reflect_%_elemental_damage",
        "map_monsters_reflect_%_physical_damage",
        "map_players_no_regeneration_including_es",
        "map_player_life_and_es_recovery_speed_+%_final",
        "map_monsters_critical_strike_chance_+%",
        "map_monsters_critical_strike_multiplier_+",
        "map_monsters_movement_speed_+%",
        "map_monsters_attack_speed_+%",
        "map_monsters_cast_speed_+%",
        "map_monsters_additional_physical_damage_reduction",
        "map_monsters_cannot_be_leeched_from",
        "map_player_non_curse_aura_effect_+%",
        "map_players_block_chance_+%",
        "map_monster_add_x_grasping_vines_on_hit",
        "map_player_cooldown_speed_+%",
        "chest_item_quantity_+%",
        "chest_item_rarity_+%",
        "chest_additional_drops",
        "chest_dropped_items_are_identified",
        "chest_dropped_items_are_corrupted",
        "chest_dropped_items_are_mirrored",
        "chest_spawn_additional_magic_monster_packs",
        "chest_spawn_additional_rare_monster_packs",
        "chest_spawn_rogue_exiles",
        "chest_display_explodes_corpses",
        "chest_display_freeze",
        "chest_display_ice_nova",
        "chest_display_summon_skeletons"
    };

    private static readonly HashSet<string> ProbeCurrencyBaseIds = new(StringComparer.OrdinalIgnoreCase) {
        "Metadata/Items/Currency/CurrencyRerollRare",
        "Metadata/Items/Currency/CurrencyModValues",
        "Metadata/Items/Currency/CurrencyAddModToRare",
        "Metadata/Items/Currency/CurrencyRerollMagic",
        "Metadata/Items/Currency/CurrencyAddModToMagic",
        "Metadata/Items/Currency/CurrencyUpgradeToRare",
        "Metadata/Items/Currency/CurrencyUpgradeMagicToRare",
        "Metadata/Items/Currency/CurrencyConvertToNormal",
        "Metadata/Items/Currency/CurrencyCorrupt",
        "Metadata/Items/Currency/CurrencyDuplicate",
        "Metadata/Items/Currency/CurrencyRerollSocketLinks",
        "Metadata/Items/Currency/CurrencyRerollSocketNumbers",
        "Metadata/Items/Currency/CurrencyRerollSocketColours",
        "Metadata/Items/Currency/CurrencyIdentification",
        "Metadata/Items/Currency/CurrencyPortal",
        "Metadata/Items/Currency/CurrencyRemoveMod"
    };

    private static readonly HashSet<string> ProbeMapBaseIds = new(StringComparer.OrdinalIgnoreCase) {
        "Metadata/Items/Maps/MapWorldsSanctuary",
        "Metadata/Items/Maps/MapWorldsFortress",
        "Metadata/Items/Maps/MapWorldsCitadel",
        "Metadata/Items/Maps/MapWorldsAbomination",
        "Metadata/Items/Maps/MapWorldsZiggurat",
        "Metadata/Items/Maps/MapWorldsStrand",
        "Metadata/Items/Maps/MapWorldsCrimsonTemple",
        "Metadata/Items/Maps/MapWorldsJungleValley",
        "Metadata/Items/Maps/MapWorldsDunes",
        "Metadata/Items/Maps/MapWorldsCemetery"
    };

    private static readonly HashSet<string> ProbeEquipBaseIds = new(StringComparer.OrdinalIgnoreCase) {
        "Metadata/Items/Rings/Ring1",
        "Metadata/Items/Rings/Ring2",
        "Metadata/Items/Rings/Ring4",
        "Metadata/Items/Amulets/Amulet1",
        "Metadata/Items/Amulets/Amulet2",
        "Metadata/Items/Belts/Belt1",
        "Metadata/Items/Belts/Belt2",
        "Metadata/Items/Belts/Belt3"
    };

    private static readonly Regex TagRegex = new(@"<([^<>\r\n]{1,64})>", RegexOptions.CultureInvariant);
    private static readonly Regex LinkWithInnerTagRegex = new(@"\[[^\[\]|]*\|[^\[\]]*\]", RegexOptions.CultureInvariant);
    private static readonly Regex GemLevelTagRegex = new(@"^gemlevel\s*=", RegexOptions.CultureInvariant | RegexOptions.IgnoreCase);
    private static readonly Regex ColorOrSizeTagRegex = new(
        @"^(?:rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*[\d.]+)?\s*\)|size\s*:\s*\d{1,3}|#[0-9a-fA-F]{3,8})$",
        RegexOptions.CultureInvariant | RegexOptions.IgnoreCase);
    private static readonly Regex NonLinkSquareBracketRegex = new(@"\[[^\[\]|]+\]", RegexOptions.CultureInvariant);
    private static readonly Regex RawMarkupPrefixRegex = new(@"<(?:rgba?\(|size:|#[0-9a-fA-F]{3,8})", RegexOptions.CultureInvariant | RegexOptions.IgnoreCase);
    private static readonly Regex BaseNameSuspiciousRegex = new(@"[<>\[\]【】=＝≈¥￥★☆✿◆●■▲▽※\uE000-\uF8FF]", RegexOptions.CultureInvariant);
    private static readonly Regex BlockCommentRegex = new(@"/\*.*?\*/", RegexOptions.CultureInvariant | RegexOptions.Singleline);
    private static readonly Regex LineCommentRegex = new(@"//[^\r\n]*", RegexOptions.CultureInvariant);
    private static readonly Regex BloomZeroReturnRegex = new(@"\breturn\s+(?:0(?:\.0+)?f?\s*;|float4\s*\(\s*0(?:\.0+)?f?\s*,)", RegexOptions.CultureInvariant | RegexOptions.IgnoreCase);
    private static readonly Regex MinimapGateRegex = new(@"\bif\s*\([^)]*visibility_fully_revealed", RegexOptions.CultureInvariant | RegexOptions.IgnoreCase);
    private static readonly Regex MonsterSmootherTokenRegex = new(@"\b(?:on_death|RemoveEffects)\b", RegexOptions.CultureInvariant | RegexOptions.IgnoreCase);

    private sealed record BundleEntry(string Path, int UncompressedSize);
    private readonly record struct MatchedFile(string LogicalPath, int BundleIndex, int Offset, int Size);
    internal sealed class ColorTagAggregate {
        public required string File { get; init; }
        public required string Tag { get; init; }
        public int Count { get; set; }
        public required string SampleCn { get; init; }
    }

    internal static ulong MurmurHash64A(ReadOnlySpan<byte> utf8Name, ulong seed = 0x1337B33Ful) {
        if (utf8Name.IsEmpty) return 0xF42A94E69CFF42FEul;
        if (utf8Name[^1] == (byte)'/') utf8Name = utf8Name[..^1];
        const ulong m = 0xC6A4A7935BD1E995ul;
        const int r = 47;
        unchecked {
            ulong h = seed ^ ((ulong)utf8Name.Length * m);
            int i = 0;
            int blocksEnd = utf8Name.Length & ~7;
            for (; i < blocksEnd; i += 8) {
                ulong k = BinaryPrimitives.ReadUInt64LittleEndian(utf8Name.Slice(i, 8));
                k *= m;
                k ^= k >> r;
                k *= m;
                h ^= k;
                h *= m;
            }
            int rem = utf8Name.Length - i;
            if (rem > 0) {
                ulong tail = 0;
                for (int b = rem - 1; b >= 0; b--) {
                    tail = (tail << 8) | utf8Name[i + b];
                }
                h ^= tail;
                h *= m;
            }
            h ^= h >> r;
            h *= m;
            h ^= h >> r;
            return h;
        }
    }

    internal static ulong HashPath(string path) {
        string lower = path.Trim().Replace('\\', '/').ToLowerInvariant();
        byte[] utf8 = Encoding.UTF8.GetBytes(lower);
        return MurmurHash64A(utf8);
    }

    internal static object Inspect(JsonObject request) {
        var totalSw = Stopwatch.StartNew();
        string game = Path.TrimEndingDirectorySeparator(Path.GetFullPath(request["gameDirectory"]!.GetValue<string>()));
        string requestedServerMode = request["serverMode"]?.GetValue<string>()?.Trim().ToLowerInvariant() ?? "";
        string clientKind = Program.DetectClientKind(game);
        string effectiveServerMode = requestedServerMode is "cn" or "international"
            ? requestedServerMode
            : (clientKind == "wegame_cn" ? "cn" : "international");

        string targetLanguage = request["targetLanguage"]?.GetValue<string>()?.Trim() ?? "";
        if (string.IsNullOrEmpty(targetLanguage)) {
            targetLanguage = effectiveServerMode == "cn" ? "Simplified Chinese" : "Traditional Chinese";
        }
        string datLangDir = string.Equals(targetLanguage, "Simplified Chinese", StringComparison.OrdinalIgnoreCase)
            ? "simplified chinese"
            : "traditional chinese";

        bool useGgpk = clientKind == "standalone"
            || (!File.Exists(Path.Combine(game, "Bundles2", "_.index.bin")) && File.Exists(Path.Combine(game, "Content.ggpk")));
        string indexSource = useGgpk ? "ggpk" : "bundles2";
        string bundlesDir = Path.Combine(game, "Bundles2");
        string ggpkPath = Path.Combine(game, "Content.ggpk");

        var targets = new Dictionary<ulong, string>();
        void AddTarget(string logicalPath) {
            string lower = logicalPath.ToLowerInvariant();
            targets[HashPath(lower)] = lower;
        }
        foreach (string csd in CoreCsdPaths) AddTarget(csd);
        foreach (string envPath in CoreEnvPaths) AddTarget(envPath);
        AddTarget(CharacterOtPath);
        AddTarget(MonsterOtPath);
        AddTarget(BloomGatherShaderPath);
        AddTarget(MinimapVisibilityShaderPath);
        string enClientStringsPath = "data/clientstrings.datc64";
        string langClientStringsPath = $"data/{datLangDir}/clientstrings.datc64";
        string enBaseItemsPath = "data/baseitemtypes.datc64";
        string langBaseItemsPath = $"data/{datLangDir}/baseitemtypes.datc64";
        AddTarget(enClientStringsPath);
        AddTarget(langClientStringsPath);
        AddTarget(enBaseItemsPath);
        AddTarget(langBaseItemsPath);

        // 1. Read & decompress _.index.bin in pure read-only shared mode (no BundleIndex object graph).
        var indexSw = Stopwatch.StartNew();
        byte[] rawIndexBytes;
        long indexFileSize = 0;
        long indexFileMtimeMs = 0;
        if (useGgpk) {
            var info = new FileInfo(ggpkPath);
            indexFileSize = info.Length;
            indexFileMtimeMs = new DateTimeOffset(info.LastWriteTimeUtc).ToUnixTimeMilliseconds();
            rawIndexBytes = GgpkArchive.ReadIndexBytes(ggpkPath, validateBundleIndex: false);
        } else {
            string indexPath = Path.Combine(bundlesDir, "_.index.bin");
            var info = new FileInfo(indexPath);
            indexFileSize = info.Length;
            indexFileMtimeMs = new DateTimeOffset(info.LastWriteTimeUtc).ToUnixTimeMilliseconds();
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
        long indexDecompressMs = indexSw.ElapsedMilliseconds;

        // 2. Zero-allocation linear Span<byte> scan over bundles & file records.
        var scanSw = Stopwatch.StartNew();
        var (bundles, matchedFiles, hasPoEHelper, hasLibGgpk3, generations) = ScanIndexLinear(indexBody, targets);
        long indexScanMs = scanSw.ElapsedMilliseconds;

        // Release index bytes promptly to keep peak working set low.
        rawIndexBytes = [];
        indexBody = [];

        // 3. Open only the matched .bundle.bin files (grouped by bundle index) and extract target payloads.
        var readSw = Stopwatch.StartNew();
        var extracted = new Dictionary<string, byte[]>(StringComparer.OrdinalIgnoreCase);
        var touchedBundles = new List<object>();
        int targetFilesInPoEHelper = 0;
        int targetFilesInLibGgpk3 = 0;

        foreach (var group in matchedFiles.GroupBy(item => item.BundleIndex)) {
            var bundleInfo = bundles[group.Key];
            string relativeBundlePath = bundleInfo.Path + ".bundle.bin";
            bool inPoEHelper = bundleInfo.Path.StartsWith("PoEHelper/", StringComparison.OrdinalIgnoreCase);
            bool inLibGgpk3 = bundleInfo.Path.StartsWith("LibGGPK3/", StringComparison.OrdinalIgnoreCase);
            if (inPoEHelper) targetFilesInPoEHelper += group.Count();
            if (inLibGgpk3) targetFilesInLibGgpk3 += group.Count();

            long bSize = 0;
            long bMtimeMs = 0;
            using Stream bundleStream = useGgpk
                ? GgpkArchive.OpenBundleStream(ggpkPath, relativeBundlePath)
                : OpenLooseBundleWithMeta(bundlesDir, relativeBundlePath, out bSize, out bMtimeMs);
            if (useGgpk) {
                bSize = bundleStream.Length;
                bMtimeMs = indexFileMtimeMs;
            }

            touchedBundles.Add(new {
                relativePath = relativeBundlePath,
                size = bSize,
                mtimeMs = bMtimeMs,
                managed = inPoEHelper
            });

            using (var bundle = new Bundle(bundleStream, true)) {
                foreach (var item in group) {
                    if (item.Offset < 0 || item.Size < 0 || (long)item.Offset + item.Size > bundle.UncompressedSize) {
                        throw new InvalidDataException("Index file points beyond its bundle");
                    }
                    extracted[item.LogicalPath] = bundle.ReadWithoutCache(item.Offset, item.Size).ToArray();
                }
            }
        }

        // 4. Analyze core .csd files (same-block English vs target language diff + suspicious/probe sampling).
        var colorTagMap = new Dictionary<string, ColorTagAggregate>(StringComparer.OrdinalIgnoreCase);
        var csdSamples = new List<object>();
        var csdSuspicious = new List<object>();
        int totalCsdBlocksScanned = 0;
        int totalExtraNewlineBlocks = 0;
        int totalSuspiciousCsdLines = 0;

        foreach (string csdPath in CoreCsdPaths) {
            if (!extracted.TryGetValue(csdPath, out var csdBytes)) continue;
            string shortName = Path.GetFileName(csdPath);
            AnalyzeCsd(
                shortName,
                csdBytes,
                targetLanguage,
                colorTagMap,
                csdSamples,
                csdSuspicious,
                ref totalCsdBlocksScanned,
                ref totalExtraNewlineBlocks,
                ref totalSuspiciousCsdLines);
        }

        var colorTags = colorTagMap.Values
            .OrderByDescending(item => item.Count)
            .ThenBy(item => item.File, StringComparer.OrdinalIgnoreCase)
            .ThenBy(item => item.Tag, StringComparer.OrdinalIgnoreCase)
            .Take(24)
            .Select(item => new {
                file = item.File,
                tag = item.Tag,
                count = item.Count,
                sampleCn = item.SampleCn
            })
            .ToArray();

        // 5. Sample ClientStrings.datc64 & BaseItemTypes.datc64 via DatTable with InvalidDataException graceful fallback.
        var datErrors = new Dictionary<string, string>();
        var headerSamples = ExtractClientStringHeaders(
            extracted,
            enClientStringsPath,
            langClientStringsPath,
            effectiveServerMode,
            datErrors);
        var baseItemSamples = ExtractBaseItemSamples(
            extracted,
            enBaseItemsPath,
            langBaseItemsPath,
            effectiveServerMode,
            datErrors);

        // 6. Analyze 3.30 graphics/QoL bundle files (character.ot, .env, shaders, monster.ot).
        var (graphicsMods, graphicsSummary) = AnalyzeGraphicsFiles(extracted);

        long parseAndAnalyzeMs = readSw.ElapsedMilliseconds;
        totalSw.Stop();

        string rawVersion = Program.GameVersion(game);
        string gameVersion = rawVersion == "unverified" ? "" : rawVersion;

        return new {
            clientKind,
            serverMode = effectiveServerMode,
            targetLanguage,
            gameVersion,
            indexSource,
            indexHash,
            indexFingerprint = new {
                size = indexFileSize,
                mtimeMs = indexFileMtimeMs
            },
            touchedBundles,
            managed = new {
                hasPoEHelper,
                hasLibGgpk3,
                generations,
                targetFilesInPoEHelper,
                targetFilesInLibGgpk3,
                targetFilesTotal = matchedFiles.Count
            },
            csdSummary = new {
                filesFound = CoreCsdPaths.Count(p => extracted.ContainsKey(p)),
                blocksScanned = totalCsdBlocksScanned,
                extraNewlineBlocks = totalExtraNewlineBlocks,
                suspiciousLines = totalSuspiciousCsdLines
            },
            graphicsSummary,
            graphicsMods,
            colorTags,
            csdSamples,
            csdSuspicious,
            headerSamples,
            baseItemSamples,
            datErrors,
            timingMs = new {
                indexDecompress = indexDecompressMs,
                indexScan = indexScanMs,
                readAndAnalyze = parseAndAnalyzeMs,
                total = totalSw.ElapsedMilliseconds
            }
        };
    }

    private static Stream OpenLooseBundleWithMeta(string bundlesDir, string relativeBundlePath, out long size, out long mtimeMs) {
        string fullBundlePath = NativeBundleValidation.Resolve(bundlesDir, relativeBundlePath);
        var bInfo = new FileInfo(fullBundlePath);
        size = bInfo.Length;
        mtimeMs = new DateTimeOffset(bInfo.LastWriteTimeUtc).ToUnixTimeMilliseconds();
        return NativeBundleValidation.OpenRead(fullBundlePath);
    }

    private static (BundleEntry[] Bundles, List<MatchedFile> Matched, bool HasPoEHelper, bool HasLibGgpk3, string[] Generations)
        ScanIndexLinear(byte[] body, Dictionary<ulong, string> targets) {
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
        var isPoEHelperBundle = new bool[bundleCount];
        var isLibGgpk3Bundle = new bool[bundleCount];
        var bundleGeneration = new string?[bundleCount];

        for (int i = 0; i < bundleCount; i++) {
            int len = ReadInt();
            if (len <= 0 || len > MaxPathBytes || len > span.Length - pos - 4) {
                throw new InvalidDataException("Invalid index bundle path length");
            }
            string path = Utf8Strict.GetString(span.Slice(pos, len));
            pos += len;
            NativeBundleValidation.ValidateRelative(path);
            int size = ReadInt();
            if (size < 0) throw new InvalidDataException("Invalid index bundle uncompressed size");
            bundles[i] = new BundleEntry(path, size);
            if (path.StartsWith("PoEHelper/", StringComparison.OrdinalIgnoreCase)) {
                isPoEHelperBundle[i] = true;
                string rest = path["PoEHelper/".Length..];
                int slash = rest.IndexOf('/');
                if (slash > 0) bundleGeneration[i] = rest[..slash];
            } else if (path.StartsWith("LibGGPK3/", StringComparison.OrdinalIgnoreCase)) {
                isLibGgpk3Bundle[i] = true;
            }
        }

        int fileCount = ReadInt();
        if (fileCount < 0 || fileCount > 10_000_000 || fileCount > (span.Length - pos) / 20) {
            throw new InvalidDataException("Invalid index file count");
        }

        var matched = new List<MatchedFile>(targets.Count);
        bool hasPoEHelper = false;
        bool hasLibGgpk3 = false;
        var activeGenerations = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        int recordStart = pos;
        for (int i = 0; i < fileCount; i++) {
            int p = recordStart + i * 20;
            ulong hash = BinaryPrimitives.ReadUInt64LittleEndian(span.Slice(p, 8));
            int bIdx = BinaryPrimitives.ReadInt32LittleEndian(span.Slice(p + 8, 4));
            if ((uint)bIdx >= (uint)bundleCount) {
                throw new InvalidDataException("Index file points beyond its bundle");
            }
            if (isPoEHelperBundle[bIdx]) {
                hasPoEHelper = true;
                if (bundleGeneration[bIdx] is { } gen) activeGenerations.Add(gen);
            } else if (isLibGgpk3Bundle[bIdx]) {
                hasLibGgpk3 = true;
            }
            if (targets.TryGetValue(hash, out string? logicalPath)) {
                int offset = BinaryPrimitives.ReadInt32LittleEndian(span.Slice(p + 12, 4));
                int size = BinaryPrimitives.ReadInt32LittleEndian(span.Slice(p + 16, 4));
                if (offset < 0 || size < 0 || (long)offset + size > bundles[bIdx].UncompressedSize) {
                    throw new InvalidDataException("Index file points beyond its bundle");
                }
                matched.Add(new MatchedFile(logicalPath, bIdx, offset, size));
            }
        }

        return (bundles, matched, hasPoEHelper, hasLibGgpk3, activeGenerations.Order(StringComparer.OrdinalIgnoreCase).ToArray());
    }

    internal static void AnalyzeCsd(
        string fileName,
        byte[] bytes,
        string targetLanguage,
        Dictionary<string, ColorTagAggregate> colorTagMap,
        List<object> csdSamples,
        List<object> csdSuspicious,
        ref int totalBlocksScanned,
        ref int totalExtraNewlineBlocks,
        ref int totalSuspiciousLines) {
        if (bytes.Length < 4 || bytes.Length % 2 != 0 || (bytes[0] == 0xFE && bytes[1] == 0xFF)) return;
        bool hasBom = bytes[0] == 0xFF && bytes[1] == 0xFE;
        string text = Encoding.Unicode.GetString(bytes, hasBom ? 2 : 0, bytes.Length - (hasBom ? 2 : 0));

        string targetLangHeader = $"lang \"{targetLanguage}\"";
        int len = text.Length;
        int cursor = 0;

        bool TryReadLine(out ReadOnlySpan<char> line) {
            if (cursor >= len) {
                line = default;
                return false;
            }
            int nl = text.IndexOf('\n', cursor);
            int end = nl >= 0 ? nl : len;
            int lineLen = end - cursor;
            if (lineLen > 0 && text[cursor + lineLen - 1] == '\r') lineLen--;
            line = text.AsSpan(cursor, lineLen);
            cursor = nl >= 0 ? nl + 1 : len;
            return true;
        }

        bool TryNextContentLine(out ReadOnlySpan<char> line) {
            while (TryReadLine(out line)) {
                var trimmed = line.Trim();
                if (trimmed.IsEmpty || trimmed.StartsWith("//", StringComparison.Ordinal)) continue;
                line = trimmed;
                return true;
            }
            return false;
        }

        bool IsDescriptionHeader(ReadOnlySpan<char> trimmed) {
            if (!trimmed.StartsWith("description", StringComparison.Ordinal)) return false;
            if (trimmed.Length == "description".Length) return true;
            return char.IsWhiteSpace(trimmed["description".Length]);
        }

        List<string>? ReadQuotedVariants(int count) {
            var list = new List<string>(count);
            for (int i = 0; i < count; i++) {
                if (!TryNextContentLine(out var vLine)) return null;
                string? quoted = ExtractQuotedText(vLine);
                if (quoted == null) return null;
                list.Add(quoted);
            }
            return list;
        }

        bool SkipVariants(int count) {
            for (int i = 0; i < count; i++) {
                if (!TryNextContentLine(out _)) return false;
            }
            return true;
        }

        bool isSmallCsd = fileName is "map_stat_descriptions.csd" or "chest_stat_descriptions.csd";
        int fileSampleCount = 0;
        int fileSampleCap = isSmallCsd ? 25 : 40;
        int blockOrdinal = 0;

        int pendingStart = 0;
        int pendingLen = 0;
        bool hasPending = false;

        bool NextLine(out ReadOnlySpan<char> line) {
            if (hasPending) {
                line = text.AsSpan(pendingStart, pendingLen);
                hasPending = false;
                return true;
            }
            return TryNextContentLine(out line);
        }

        bool TryNextContentLineRange(out int start, out int length) {
            while (cursor < len) {
                int nl = text.IndexOf('\n', cursor);
                int end = nl >= 0 ? nl : len;
                int lineStart = cursor;
                int lineLen = end - cursor;
                if (lineLen > 0 && text[lineStart + lineLen - 1] == '\r') lineLen--;
                cursor = nl >= 0 ? nl + 1 : len;
                int s = lineStart;
                int e = lineStart + lineLen;
                while (s < e && char.IsWhiteSpace(text[s])) s++;
                while (e > s && char.IsWhiteSpace(text[e - 1])) e--;
                if (s >= e) continue;
                if (e - s >= 2 && text[s] == '/' && text[s + 1] == '/') continue;
                start = s;
                length = e - s;
                return true;
            }
            start = 0;
            length = 0;
            return false;
        }

        while (NextLine(out var line)) {
            if (!IsDescriptionHeader(line)) continue;

            if (!TryNextContentLine(out var idsLine)) break;
            string[] idTokens = idsLine.ToString().Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
            if (idTokens.Length < 2 || !int.TryParse(idTokens[0], NumberStyles.None, CultureInfo.InvariantCulture, out int idCount) || idCount < 1 || idCount > 64 || idTokens.Length != idCount + 1) {
                continue;
            }
            string[] statIds = idTokens.Skip(1).Take(6).ToArray();

            if (!TryNextContentLine(out var enCountLine) || !int.TryParse(enCountLine, NumberStyles.None, CultureInfo.InvariantCulture, out int enCount) || enCount < 0 || enCount > 512) {
                continue;
            }
            var enVariants = ReadQuotedVariants(enCount);
            if (enVariants == null) continue;

            List<string>? targetVariants = null;
            while (TryNextContentLineRange(out int langStart, out int langLen)) {
                var langLine = text.AsSpan(langStart, langLen);
                if (!langLine.StartsWith("lang \"", StringComparison.Ordinal)) {
                    pendingStart = langStart;
                    pendingLen = langLen;
                    hasPending = true;
                    break;
                }
                bool isTarget = langLine.Equals(targetLangHeader.AsSpan(), StringComparison.OrdinalIgnoreCase);
                if (!TryNextContentLine(out var langCountLine) || !int.TryParse(langCountLine, NumberStyles.None, CultureInfo.InvariantCulture, out int langCount) || langCount < 0 || langCount > 512) {
                    break;
                }
                if (isTarget) {
                    targetVariants = ReadQuotedVariants(langCount);
                } else {
                    if (!SkipVariants(langCount)) break;
                }
            }

            if (targetVariants == null || targetVariants.Count == 0) continue;
            totalBlocksScanned++;
            blockOrdinal++;

            // 1) Tag diff (same-block English vs Target).
            HashSet<string>? enTags = null;
            bool blockHasAnyTargetTag = false;
            for (int i = 0; i < targetVariants.Count; i++) {
                if (targetVariants[i].IndexOf('<') >= 0) {
                    blockHasAnyTargetTag = true;
                    break;
                }
            }
            if (blockHasAnyTargetTag) {
                enTags = ExtractBlockTags(enVariants);
                for (int i = 0; i < targetVariants.Count; i++) {
                    string cnText = targetVariants[i];
                    if (cnText.IndexOf('<') < 0) continue;
                    foreach (string tag in ExtractLineTags(cnText)) {
                        bool explicitStyle = ColorOrSizeTagRegex.IsMatch(tag);
                        if (explicitStyle || !enTags.Contains(tag)) {
                            string formattedTag = "<" + tag + ">";
                            string key = fileName + "\0" + formattedTag.ToLowerInvariant();
                            if (!colorTagMap.TryGetValue(key, out var agg)) {
                                agg = new ColorTagAggregate {
                                    File = fileName,
                                    Tag = formattedTag.Length > 64 ? formattedTag[..64] : formattedTag,
                                    Count = 0,
                                    SampleCn = Truncate(cnText, 200)
                                };
                                colorTagMap[key] = agg;
                            }
                            agg.Count++;
                        }
                    }
                }
            }

            // 2) Suspicious decoration / extra newline / raw markup scan across ALL lines.
            int pairCount = Math.Min(enVariants.Count, targetVariants.Count);
            bool blockHadExtraNewline = false;
            bool isProbeBlock = statIds.Any(id => ProbeStatIds.Contains(id));
            bool takePeriodicSample = isSmallCsd && fileSampleCount < fileSampleCap && (blockOrdinal % 12 == 1);

            for (int i = 0; i < pairCount; i++) {
                string enText = enVariants[i];
                string cnText = targetVariants[i];
                if (string.IsNullOrWhiteSpace(cnText)) continue;
                if (enText.Contains("[DNT]", StringComparison.OrdinalIgnoreCase)) continue;

                int enNl = CountEscapedNewlines(enText);
                int cnNl = CountEscapedNewlines(cnText);
                bool extraNewline = cnNl > enNl;
                if (extraNewline && !blockHadExtraNewline) {
                    blockHadExtraNewline = true;
                    totalExtraNewlineBlocks++;
                }

                bool suspiciousNewline = extraNewline && (
                    isSmallCsd
                    || (cnNl - enNl) >= 2
                    || isProbeBlock
                );
                bool hasSuspicious = suspiciousNewline || HasSuspiciousCsdDecoration(cnText, enText);
                if (hasSuspicious) {
                    totalSuspiciousLines++;
                    if (csdSuspicious.Count < 40) {
                        csdSuspicious.Add(new {
                            file = fileName,
                            statIds,
                            en = Truncate(enText, 240),
                            cn = Truncate(cnText, 240),
                            extraNewline
                        });
                    }
                }

                if ((isProbeBlock || takePeriodicSample) && fileSampleCount < fileSampleCap && i == 0) {
                    fileSampleCount++;
                    csdSamples.Add(new {
                        file = fileName,
                        statIds,
                        en = Truncate(enText, 240),
                        cn = Truncate(cnText, 240)
                    });
                }
            }
        }
    }

    private static string? ExtractQuotedText(ReadOnlySpan<char> line) {
        int firstQuote = line.IndexOf('"');
        if (firstQuote < 0) return null;
        int i = firstQuote + 1;
        while (i < line.Length) {
            char c = line[i];
            if (c == '\\') {
                i += 2;
                continue;
            }
            if (c == '"') {
                return line.Slice(firstQuote + 1, i - firstQuote - 1).ToString();
            }
            i++;
        }
        return null;
    }

    private static int CountEscapedNewlines(string value) {
        int count = 0;
        for (int i = 0; i + 1 < value.Length; i++) {
            if (value[i] == '\\' && value[i + 1] == 'n') {
                count++;
                i++;
            }
        }
        return count;
    }

    private static HashSet<string> ExtractBlockTags(List<string> lines) {
        var tags = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (string line in lines) {
            if (line.IndexOf('<') < 0) continue;
            foreach (string tag in ExtractLineTags(line)) {
                tags.Add(tag);
            }
        }
        return tags;
    }

    internal static IEnumerable<string> ExtractLineTags(string line) {
        // Mask [target|display] internal <gemlevel=...> placeholders before extracting style tags,
        // while preserving any <rgb(...)>/<size:...> tags that a patch might inject.
        string sanitized = line.IndexOf('[') >= 0 && line.IndexOf('|') >= 0
            ? LinkWithInnerTagRegex.Replace(line, m => {
                string val = m.Value;
                if (val.IndexOf("<gemlevel=", StringComparison.OrdinalIgnoreCase) < 0) return val;
                return Regex.Replace(val, @"<gemlevel=[^<>]*>", "", RegexOptions.CultureInvariant | RegexOptions.IgnoreCase);
            })
            : line;

        foreach (Match match in TagRegex.Matches(sanitized)) {
            string inner = match.Groups[1].Value.Trim();
            if (string.IsNullOrEmpty(inner)) continue;
            if (GemLevelTagRegex.IsMatch(inner)) continue;
            yield return inner;
        }
    }

    private static bool HasSuspiciousCsdDecoration(string value, string enValue) {
        if (RawMarkupPrefixRegex.IsMatch(value)) return true;
        if ((value.IndexOf('【') >= 0 || value.IndexOf('】') >= 0)
            && enValue.IndexOf('【') < 0 && enValue.IndexOf('】') < 0) return true;
        foreach (char c in value) {
            if (c is '▲' or '▽' or '★' or '☆' or '✿' or '◆' or '●' or '■' or '※') return true;
            if (c >= '\uE000' && c <= '\uF8FF') return true;
        }
        // Check for [tag] that is NOT a PoE link [id|display], excluding cases where English also has [tag]
        if (value.IndexOf('[') >= 0 && NonLinkSquareBracketRegex.IsMatch(value) && !NonLinkSquareBracketRegex.IsMatch(enValue)) {
            return true;
        }
        return false;
    }

    private static DatTable? TryParseDat(byte[] bytes, string tableName, bool preferCnSchema, out string? errorReason) {
        string[] files = preferCnSchema
            ? ["source-schema-cn.json", "schema.json"]
            : ["schema.json", "source-schema-cn.json"];
        string? lastErr = null;
        foreach (string file in files) {
            string full = Path.Combine(AppContext.BaseDirectory, file);
            if (!File.Exists(full)) continue;
            try {
                var root = JsonNode.Parse(File.ReadAllText(full));
                var tables = root?["tables"] as JsonArray;
                JsonObject? schema = null;
                if (tables != null) {
                    foreach (var node in tables) {
                        if (string.Equals(node?["name"]?.GetValue<string>(), tableName, StringComparison.OrdinalIgnoreCase)) {
                            schema = node?.AsObject();
                            break;
                        }
                    }
                }
                if (schema == null) continue;
                errorReason = null;
                return new DatTable(bytes, schema, 2);
            } catch (InvalidDataException ex) {
                lastErr = ex.Message;
            }
        }
        errorReason = lastErr ?? "schema_unavailable";
        return null;
    }

    private static List<object> ExtractClientStringHeaders(
        Dictionary<string, byte[]> extracted,
        string enPath,
        string langPath,
        string serverMode,
        Dictionary<string, string> datErrors) {
        var result = new List<object>();
        if (!extracted.TryGetValue(enPath, out var enBytes) || !extracted.TryGetValue(langPath, out var langBytes)) {
            datErrors["clientStrings"] = "missing_file";
            return result;
        }
        bool preferCn = serverMode == "cn";
        var enTable = TryParseDat(enBytes, "ClientStrings", preferCn, out string? enErr);
        var langTable = TryParseDat(langBytes, "ClientStrings", preferCn, out string? langErr);
        if (enTable == null || langTable == null) {
            datErrors["clientStrings"] = enErr ?? langErr ?? "dat_parse_failed";
            return result;
        }

        foreach (var pair in enTable.RowsById) {
            string id = pair.Key;
            if (!id.StartsWith("ModDescriptionLine", StringComparison.OrdinalIgnoreCase)) continue;
            if (!langTable.RowsById.TryGetValue(id, out int langRow)) continue;
            try {
                string enText = enTable.ReadTextByRow(pair.Value, "Text");
                string cnText = langTable.ReadTextByRow(langRow, "Text");
                result.Add(new {
                    id = Truncate(id, 80),
                    en = Truncate(enText, 160),
                    cn = Truncate(cnText, 160)
                });
            } catch (InvalidDataException) {
                // Ignore individual malformed string pointer without aborting inspection.
            }
        }
        return result;
    }

    private static List<object> ExtractBaseItemSamples(
        Dictionary<string, byte[]> extracted,
        string enPath,
        string langPath,
        string serverMode,
        Dictionary<string, string> datErrors) {
        var result = new List<object>();
        if (!extracted.TryGetValue(enPath, out var enBytes) || !extracted.TryGetValue(langPath, out var langBytes)) {
            datErrors["baseItemTypes"] = "missing_file";
            return result;
        }
        bool preferCn = serverMode == "cn";
        var enTable = TryParseDat(enBytes, "BaseItemTypes", preferCn, out string? enErr);
        var langTable = TryParseDat(langBytes, "BaseItemTypes", preferCn, out string? langErr);
        if (enTable == null || langTable == null) {
            datErrors["baseItemTypes"] = enErr ?? langErr ?? "dat_parse_failed";
            return result;
        }

        var addedIds = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        void TryAdd(string itemId, int enRow, int langRow, string kind) {
            if (!addedIds.Add(itemId)) return;
            try {
                string enName = enTable.ReadTextByRow(enRow, "Name");
                string cnName = langTable.ReadTextByRow(langRow, "Name");
                if (string.IsNullOrWhiteSpace(enName) || enName.StartsWith("[DO NOT USE]", StringComparison.OrdinalIgnoreCase)) return;
                result.Add(new {
                    itemId = Truncate(itemId, 120),
                    en = Truncate(enName, 120),
                    cn = Truncate(cnName, 120),
                    kind
                });
            } catch (InvalidDataException) {
                // Skip malformed row.
            }
        }

        // 1) Fixed probe currencies, maps, and common equipment bases.
        foreach (string id in ProbeCurrencyBaseIds) {
            if (enTable.RowsById.TryGetValue(id, out int enRow) && langTable.RowsById.TryGetValue(id, out int langRow)) {
                TryAdd(id, enRow, langRow, "currency");
            }
        }
        foreach (string id in ProbeMapBaseIds) {
            if (enTable.RowsById.TryGetValue(id, out int enRow) && langTable.RowsById.TryGetValue(id, out int langRow)) {
                TryAdd(id, enRow, langRow, "map");
            }
        }
        foreach (string id in ProbeEquipBaseIds) {
            if (enTable.RowsById.TryGetValue(id, out int enRow) && langTable.RowsById.TryGetValue(id, out int langRow)) {
                TryAdd(id, enRow, langRow, "equipment");
            }
        }

        // 2) Full scan for ANY suspiciously decorated item names across currencies, maps, and equipment.
        int extraSuspicious = 0;
        foreach (var pair in enTable.RowsById) {
            if (extraSuspicious >= 25) break;
            string itemId = pair.Key;
            if (addedIds.Contains(itemId)) continue;
            if (!langTable.RowsById.TryGetValue(itemId, out int langRow)) continue;
            if (!itemId.StartsWith("Metadata/Items/", StringComparison.OrdinalIgnoreCase)) continue;
            try {
                string cnName = langTable.ReadTextByRow(langRow, "Name");
                if (string.IsNullOrWhiteSpace(cnName) || !BaseNameSuspiciousRegex.IsMatch(cnName)) continue;
                string enName = enTable.ReadTextByRow(pair.Value, "Name");
                if (string.IsNullOrWhiteSpace(enName) || enName.StartsWith("[DO NOT USE]", StringComparison.OrdinalIgnoreCase)) continue;
                // Skip if English itself has the same suspicious character (e.g. legacy placeholder).
                if (enName.Contains('[') && !cnName.Contains('【') && !RawMarkupPrefixRegex.IsMatch(cnName)) continue;
                string kind = itemId.StartsWith("Metadata/Items/Currency/", StringComparison.OrdinalIgnoreCase)
                    ? "currency"
                    : itemId.StartsWith("Metadata/Items/Maps/", StringComparison.OrdinalIgnoreCase)
                        ? "map"
                        : "equipment";
                TryAdd(itemId, pair.Value, langRow, kind);
                extraSuspicious++;
            } catch (InvalidDataException) {
                // Skip malformed row.
            }
        }

        return result;
    }

    private static string DecodeGameText(byte[] bytes) {
        if (bytes.Length == 0) return "";
        if (bytes.Length >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE) {
            return Encoding.Unicode.GetString(bytes, 2, bytes.Length - 2);
        }
        if (bytes.Length >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF) {
            return Encoding.UTF8.GetString(bytes, 3, bytes.Length - 3);
        }
        // Heuristic UTF-16LE detection for PoE .ot / .env files without BOM
        if (bytes.Length >= 4 && bytes.Length % 2 == 0) {
            int probe = Math.Min(bytes.Length, 256);
            int oddNulls = 0;
            for (int i = 1; i < probe; i += 2) {
                if (bytes[i] == 0) oddNulls++;
            }
            if (oddNulls * 4 >= probe) {
                return Encoding.Unicode.GetString(bytes);
            }
        }
        return Encoding.UTF8.GetString(bytes);
    }

    private static string StripComments(string text) {
        if (string.IsNullOrEmpty(text)) return "";
        string noBlocks = BlockCommentRegex.Replace(text, " ");
        return LineCommentRegex.Replace(noBlocks, "");
    }

    private static string ExtractClientBlock(string strippedOt) {
        int idx = strippedOt.IndexOf("client", StringComparison.OrdinalIgnoreCase);
        while (idx >= 0) {
            bool leftOk = idx == 0 || !char.IsLetterOrDigit(strippedOt[idx - 1]) && strippedOt[idx - 1] != '_';
            int after = idx + 6;
            bool rightOk = after < strippedOt.Length && (char.IsWhiteSpace(strippedOt[after]) || strippedOt[after] == '{');
            if (leftOk && rightOk) {
                int brace = strippedOt.IndexOf('{', after);
                if (brace >= 0 && brace - after <= 64) {
                    int depth = 0;
                    for (int i = brace; i < strippedOt.Length; i++) {
                        if (strippedOt[i] == '{') depth++;
                        else if (strippedOt[i] == '}') {
                            depth--;
                            if (depth == 0) return strippedOt.Substring(brace, i - brace + 1);
                        }
                    }
                    return strippedOt[brace..];
                }
            }
            idx = strippedOt.IndexOf("client", idx + 6, StringComparison.OrdinalIgnoreCase);
        }
        return "";
    }

    private static bool TryGetJsonDouble(JsonNode? node, out double value) {
        value = 0;
        if (node is not JsonValue jv) return false;
        if (jv.TryGetValue<double>(out value)) return !double.IsNaN(value) && !double.IsInfinity(value);
        if (jv.TryGetValue<int>(out int iv)) { value = iv; return true; }
        if (jv.TryGetValue<long>(out long lv)) { value = lv; return true; }
        return false;
    }

    private static bool? TryGetJsonBool(JsonNode? node) {
        if (node is JsonValue jv && jv.TryGetValue<bool>(out bool bv)) return bv;
        return null;
    }

    internal static (List<object> Mods, object Summary) AnalyzeGraphicsFiles(Dictionary<string, byte[]> extracted) {
        var mods = new List<object>();

        // 1) Camera zoom: metadata/characters/character.ot
        bool checkedCharacterOt = false;
        if (extracted.TryGetValue(CharacterOtPath, out var charBytes)) {
            checkedCharacterOt = true;
            string stripped = StripComments(DecodeGameText(charBytes));
            if (stripped.Contains("CreateCameraZoomNode", StringComparison.OrdinalIgnoreCase)) {
                mods.Add(new {
                    kind = "camera_zoom",
                    target = "character.ot",
                    detail = "CreateCameraZoomNode"
                });
            }
        }

        // 2) Env darkness / shadows / fog: metadata/environmentsettings/*.env
        int envSampled = 0;
        int envEmpty = 0;
        int shadowsDisabled = 0;
        int bothFogsOff = 0;
        int brightAnomalies = 0;
        var jsonOpts = new System.Text.Json.JsonDocumentOptions {
            CommentHandling = System.Text.Json.JsonCommentHandling.Skip,
            AllowTrailingCommas = true
        };

        foreach (string envPath in CoreEnvPaths) {
            if (!extracted.TryGetValue(envPath, out var envBytes)) continue;
            envSampled++;
            if (envBytes.Length < 128) {
                envEmpty++;
                continue;
            }
            try {
                string envText = DecodeGameText(envBytes);
                var root = JsonNode.Parse(envText, documentOptions: jsonOpts)?.AsObject();
                if (root == null) continue;

                var dirLight = root["directional_light"] as JsonObject;
                var playerLight = root["player_light"] as JsonObject;
                var fog = root["fog"] as JsonObject;

                bool? shadowsEnabled = TryGetJsonBool(dirLight?["shadows_enabled"]) ?? TryGetJsonBool(root["shadows_enabled"]);
                if (shadowsEnabled == false) shadowsDisabled++;

                bool expFog = (TryGetJsonBool(fog?["exp_fog_is_enabled"]) ?? TryGetJsonBool(root["exp_fog_is_enabled"])) == true;
                bool linearFog = (TryGetJsonBool(fog?["linear_fog_is_enabled"]) ?? TryGetJsonBool(root["linear_fog_is_enabled"])) == true;
                if (!expFog && !linearFog) bothFogsOff++;

                bool bright =
                    (TryGetJsonDouble(root["env_brightness"], out double eb) && eb > 6.0)
                    || (TryGetJsonDouble(dirLight?["multiplier"], out double dm) && dm > 6.0)
                    || (TryGetJsonDouble(playerLight?["intensity"], out double pi) && pi > 4.0);
                if (bright) brightAnomalies++;
            } catch {
                // Skip unparseable individual .env file without aborting inspection.
            }
        }

        if (envSampled > 0) {
            var envReasons = new List<string>();
            if (shadowsDisabled >= 3) envReasons.Add($"shadows_disabled={shadowsDisabled}/{envSampled}");
            if (bothFogsOff >= 5) envReasons.Add($"both_fogs_off={bothFogsOff}/{envSampled}");
            if (brightAnomalies >= 3) envReasons.Add($"brightness_high={brightAnomalies}/{envSampled}");
            if (envEmpty >= 3) envReasons.Add($"empty_env={envEmpty}/{envSampled}");
            if (envReasons.Count > 0) {
                mods.Add(new {
                    kind = "env_lighting",
                    target = "environmentsettings/*.env",
                    detail = Truncate(string.Join(", ", envReasons), 160)
                });
            }
        }

        // 3) Bloom shader: shaders/bloomgather.hlsl
        bool checkedBloom = false;
        if (extracted.TryGetValue(BloomGatherShaderPath, out var bloomBytes)) {
            checkedBloom = true;
            string stripped = StripComments(DecodeGameText(bloomBytes));
            bool missingSample = !stripped.Contains("SAMPLE_TEX2DLOD", StringComparison.OrdinalIgnoreCase);
            bool tooSmall = bloomBytes.Length < 500;
            bool zeroReturn = BloomZeroReturnRegex.IsMatch(stripped);
            if (missingSample || tooSmall || zeroReturn) {
                var reasons = new List<string>();
                if (missingSample) reasons.Add("missing_SAMPLE_TEX2DLOD");
                if (tooSmall) reasons.Add($"size={bloomBytes.Length}B");
                if (zeroReturn) reasons.Add("return_zero");
                mods.Add(new {
                    kind = "bloom_shader",
                    target = "bloomgather.hlsl",
                    detail = Truncate(string.Join(", ", reasons), 160)
                });
            }
        }

        // 4) Minimap visibility shader: shaders/minimap_visibility_pixel.hlsl
        bool checkedMinimap = false;
        if (extracted.TryGetValue(MinimapVisibilityShaderPath, out var minimapBytes)) {
            checkedMinimap = true;
            string stripped = StripComments(DecodeGameText(minimapBytes));
            if (!MinimapGateRegex.IsMatch(stripped)) {
                mods.Add(new {
                    kind = "minimap_shader",
                    target = "minimap_visibility_pixel.hlsl",
                    detail = "missing_visibility_fully_revealed_gate"
                });
            }
        }

        // 5) Monster corpse/effect smoother: metadata/monsters/monster.ot
        bool checkedMonsterOt = false;
        if (extracted.TryGetValue(MonsterOtPath, out var monsterBytes)) {
            checkedMonsterOt = true;
            string stripped = StripComments(DecodeGameText(monsterBytes));
            string clientBlock = ExtractClientBlock(stripped);
            if (!string.IsNullOrEmpty(clientBlock) && MonsterSmootherTokenRegex.IsMatch(clientBlock)) {
                mods.Add(new {
                    kind = "effect_smoother",
                    target = "monster.ot",
                    detail = "client_death_effect_hook"
                });
            }
        }

        object summary = new {
            checkedCharacterOt,
            envSampled,
            shadowsDisabled,
            bothFogsOff,
            brightAnomalies,
            envEmpty,
            checkedBloom,
            checkedMinimap,
            checkedMonsterOt
        };
        return (mods, summary);
    }

    private static string Truncate(string value, int maxLen) =>
        value.Length <= maxLen ? value : value[..maxLen];

    internal static int SelfTest() {
        // 1) MurmurHash64A empty/trailing slash parity
        if (MurmurHash64A([]) != 0xF42A94E69CFF42FEul) throw new InvalidDataException("MurmurHash64A empty mismatch");
        ulong h1 = HashPath("metadata/statdescriptions/stat_descriptions.csd");
        ulong h2 = HashPath("Metadata\\StatDescriptions\\stat_descriptions.csd");
        if (h1 != h2 || h1 == 0) throw new InvalidDataException("MurmurHash64A normalization mismatch");

        // 2) ExtractLineTags excludes <gemlevel={0}> inside [...|...] while catching <rgb(...)> and <size:...>
        var linkTags = ExtractLineTags("被击中时施放 [Support|等级 <gemlevel={0}> 辅助] 并造成伤害").ToArray();
        if (linkTags.Length != 0) throw new InvalidDataException("ExtractLineTags failed to exclude gemlevel link tag");
        var styleTags = ExtractLineTags("<rgb(0,255,0)>{<size:30>{怪物反射 #% 元素伤害}}").ToArray();
        if (styleTags.Length != 2 || styleTags[0] != "rgb(0,255,0)" || styleTags[1] != "size:30") {
            throw new InvalidDataException("ExtractLineTags failed to extract rgb/size tags");
        }

        // 3) AnalyzeCsd same-block EN vs CN tag diff: native EN+CN shared tag produces 0 diff, injected CN tag is flagged.
        string sampleCsd = string.Join("\r\n", [
            "description",
            "1 base_maximum_life",
            "1",
            "1|# \"<enchanted>{+# to maximum Life}\"",
            "lang \"Simplified Chinese\"",
            "1",
            "1|# \"<enchanted>{最大生命 +#}\"",
            "",
            "description",
            "1 map_monsters_reflect_%_elemental_damage",
            "1",
            "1|# \"Monsters reflect #% of Elemental Damage\"",
            "lang \"Simplified Chinese\"",
            "1",
            "1|# \"<rgb(0,255,0)>{【危险】元素反伤 #%}\""
        ]);
        byte[] utf16 = [0xFF, 0xFE, .. Encoding.Unicode.GetBytes(sampleCsd)];
        var colorMap = new Dictionary<string, ColorTagAggregate>(StringComparer.OrdinalIgnoreCase);
        var samples = new List<object>();
        var suspicious = new List<object>();
        int scanned = 0, extraNl = 0, suspLines = 0;
        AnalyzeCsd("map_stat_descriptions.csd", utf16, "Simplified Chinese", colorMap, samples, suspicious, ref scanned, ref extraNl, ref suspLines);
        if (scanned != 2 || colorMap.Count != 1 || !colorMap.Values.Any(v => v.Tag == "<rgb(0,255,0)>") || suspicious.Count != 1) {
            throw new InvalidDataException("AnalyzeCsd self-test failed");
        }

        // 4) Graphics self-test: vanilla produces 0 mods (including commented CreateCameraZoomNode)
        string vanillaCharOt = "client { Render {} // CreateCameraZoomNode(1,2,3)\n Targetable {} }";
        string vanillaMonsterOt = "client { Render {} Targetable {} }";
        string vanillaBloom = new string(' ', 600) + "float4 BloomGather() { return SAMPLE_TEX2DLOD(s, uv, 1); }";
        string vanillaMinimap = "float4 RenderVisibility() { if (visibility_fully_revealed > 0.5f) return float4(1,0,0,1); return 0; }";
        string vanillaEnvJson = "{\"env_brightness\":1.5,\"directional_light\":{\"shadows_enabled\":true,\"multiplier\":1.8},\"player_light\":{\"intensity\":0.5},\"fog\":{\"exp_fog_is_enabled\":true,\"linear_fog_is_enabled\":false},\"pad\":\"" + new string('a', 120) + "\"}";
        var vanillaFiles = new Dictionary<string, byte[]>(StringComparer.OrdinalIgnoreCase) {
            [CharacterOtPath] = [0xFF, 0xFE, .. Encoding.Unicode.GetBytes(vanillaCharOt)],
            [MonsterOtPath] = [0xFF, 0xFE, .. Encoding.Unicode.GetBytes(vanillaMonsterOt)],
            [BloomGatherShaderPath] = Encoding.UTF8.GetBytes(vanillaBloom),
            [MinimapVisibilityShaderPath] = Encoding.UTF8.GetBytes(vanillaMinimap)
        };
        foreach (string envPath in CoreEnvPaths) {
            vanillaFiles[envPath] = [0xFF, 0xFE, .. Encoding.Unicode.GetBytes(vanillaEnvJson)];
        }
        var (vanillaMods, _) = AnalyzeGraphicsFiles(vanillaFiles);
        if (vanillaMods.Count != 0) throw new InvalidDataException("AnalyzeGraphicsFiles vanilla self-test produced false positives");

        // 5) Graphics self-test: patched character.ot, .env (no shadow & no fog), bloomgather.hlsl, minimap, monster.ot all detected
        string patchedCharOt = "client { Positioned { on_initial_position_set = { CreateCameraZoomNode(1, 2, 1.5); } } }";
        string patchedMonsterOt = "client { Render {} Life { on_death = \"RemoveEffects();\" } }";
        string patchedBloom = "float4 BloomGather() { return float4(0, 0, 0, 0); }";
        string patchedMinimap = "float4 RenderVisibility() { return float4(1.0f, 0.0f, 0.0f, 1.0f); }";
        string patchedEnvJson = "{\"env_brightness\":8.5,\"directional_light\":{\"shadows_enabled\":false,\"multiplier\":7.0},\"fog\":{\"exp_fog_is_enabled\":false,\"linear_fog_is_enabled\":false},\"pad\":\"" + new string('a', 120) + "\"}";
        var patchedFiles = new Dictionary<string, byte[]>(StringComparer.OrdinalIgnoreCase) {
            [CharacterOtPath] = [0xFF, 0xFE, .. Encoding.Unicode.GetBytes(patchedCharOt)],
            [MonsterOtPath] = [0xFF, 0xFE, .. Encoding.Unicode.GetBytes(patchedMonsterOt)],
            [BloomGatherShaderPath] = Encoding.UTF8.GetBytes(patchedBloom),
            [MinimapVisibilityShaderPath] = Encoding.UTF8.GetBytes(patchedMinimap)
        };
        foreach (string envPath in CoreEnvPaths) {
            patchedFiles[envPath] = [0xFF, 0xFE, .. Encoding.Unicode.GetBytes(patchedEnvJson)];
        }
        var (patchedMods, _) = AnalyzeGraphicsFiles(patchedFiles);
        if (patchedMods.Count != 5) throw new InvalidDataException($"AnalyzeGraphicsFiles patched self-test expected 5 mods, got {patchedMods.Count}");

        return 5;
    }
}
