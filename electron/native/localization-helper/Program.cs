using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using LibBundle3;
using BundleIndex = LibBundle3.Index;

namespace LocalizationHelper;

public static class Program {
    internal static readonly JsonSerializerOptions Json = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase, Encoder = System.Text.Encodings.Web.JavaScriptEncoder.Create(System.Text.Unicode.UnicodeRanges.All) };
    public static int Main(string[] args) {
        if (args.Length == 1 && args[0] == "--market-host") return MarketHost.Run();
        if (args.Length >= 1 && args[0] == "probe-compatibility") return CompatibilityProbe.RunCli(args[1..]);
        if (args.Length >= 1 && args[0] == "extract-client-dictionary") return ClientDictionaryExtractor.RunCli(args[1..]);
        Console.InputEncoding = new UTF8Encoding(false); Console.OutputEncoding = new UTF8Encoding(false);
        string phase = "init";
        try {
            string line = Console.ReadLine() ?? throw new InvalidDataException("Missing request");
            if (line.Length > 128 * 1024 * 1024) throw new InvalidDataException("Request too large");
            var request = JsonNode.Parse(line)!.AsObject();
            if (request["protocolVersion"]?.GetValue<int>() != 1) throw new InvalidDataException("Unsupported protocol");
            string? op = request["operation"]?.GetValue<string>();
            if (!string.IsNullOrWhiteSpace(op) && Regex.IsMatch(op, @"^[a-z0-9_-]{1,32}$", RegexOptions.CultureInvariant)) phase = op;
            object data = op switch {
                "scan" => Scan(request),
                "probe-compatibility" => CompatibilityProbe.Probe(request),
                "inspect-patches" => PatchInspector.Inspect(request),
                "extract-client-dictionary" => ClientDictionaryExtractor.Extract(request),
                "reconcile-standalone" => ReconcileStandalone(request),
                "self-test" => SelfTest(),
                "export" => Export(request),
                "apply" => Apply(request),
                "restore" => Restore(request),
                "reset-to-english" => ResetToEnglish(request),
                _ => throw new InvalidDataException("Unsupported operation")
            };
            Console.WriteLine(JsonSerializer.Serialize(new { protocolVersion = 1, type = "result", success = true, data }, Json)); return 0;
        } catch (Exception error) {
            // Exceptions may contain complete local paths; expose only classified, path-free diagnostics.
            var classified = ClassifyError(error, phase);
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
            }, Json)); return 1;
        }
    }
    internal sealed record ClassifiedError(string Code, string Message, string ReasonCode, string Phase, string ErrorType);
    internal static ClassifiedError ClassifyError(Exception error, string phase) {
        string safePhase = !string.IsNullOrWhiteSpace(phase) && Regex.IsMatch(phase, @"^[a-z0-9_-]{1,32}$", RegexOptions.CultureInvariant) ? phase : "unknown";
        string errorType = error.GetType().Name;
        if (error is UserError user) {
            return new("LOCALIZATION_FAILED", user.Message, user.ReasonCode, safePhase, nameof(UserError));
        }
        if (error is DllNotFoundException) {
            return new("CODEC_UNAVAILABLE", "缺少游戏资源解压组件依赖，请重新安装完整桌面版后重试", "codec_unavailable", safePhase, errorType);
        }
        if (error is UnauthorizedAccessException) {
            return new("LOCALIZATION_FAILED", "访问游戏目录或汉化缓存权限不足，请检查目录是否只读或受系统保护，并以管理员权限重试", "access_denied", safePhase, errorType);
        }
        if (error is DriveNotFoundException) {
            return new("LOCALIZATION_FAILED", "无法访问游戏所在磁盘卷（可能是网络共享盘或特殊虚拟卷），无法安全替换游戏文件", "unsupported_volume", safePhase, errorType);
        }
        if (error is IOException) {
            int win32 = error.HResult & 0xFFFF;
            return win32 switch {
                0x0020 or 0x0021 => new("LOCALIZATION_FAILED", "游戏资源文件正被其他程序占用（例如游戏、Steam 或后台更新服务），请关闭相关程序后重试", "file_locked", safePhase, errorType),
                0x0013 => new("LOCALIZATION_FAILED", "游戏所在磁盘处于只读或还原保护状态，无法写入汉化文件", "read_only_filesystem", safePhase, errorType),
                0x0027 or 0x0070 => new("LOCALIZATION_FAILED", "游戏或缓存所在磁盘空间不足，请清理空间后重试", "disk_full", safePhase, errorType),
                _ => new("LOCALIZATION_FAILED", "读写游戏文件失败（可能被占用、处于只读保护或连接中断），请检查磁盘状态后重试", "io_error", safePhase, errorType)
            };
        }
        if (error is InvalidDataException) {
            string msg = error.Message ?? "";
            if (msg is "DAT full-string probe mismatch" or "DAT replacement readback mismatch") {
                return new("LOCALIZATION_FAILED", "游戏英文文本校验未通过（客户端可能已预装第三方汉化或版本异常），请先在 Steam 验证游戏文件完整性，或运行官网版目录内的 PackCheck.exe 修复后重试", "dat_probe_mismatch", safePhase, errorType);
            }
            if (msg.StartsWith("DAT ", StringComparison.Ordinal)) {
                return new("LOCALIZATION_FAILED", "游戏文本表结构与当前汉化组件版本不匹配（游戏可能未更新或已被第三方修改），请在 Steam 验证游戏文件完整性或运行官网版 PackCheck.exe，并更新流放助手后重试", "dat_schema_mismatch", safePhase, errorType);
            }
            if (msg == "Candidate readback mismatch") {
                return new("LOCALIZATION_FAILED", "汉化补丁生成后回读校验失败，未修改游戏文件；请重试或查看本机诊断", "candidate_readback_mismatch", safePhase, errorType);
            }
            if (msg.StartsWith("GGPK ", StringComparison.Ordinal)) {
                string subReason = ClassifyGgpkSubReason(msg);
                return new(
                    "LOCALIZATION_FAILED",
                    $"官网版 Content.ggpk 资源容器校验失败 [{subReason}]（文件可能损坏、版本变更或被第三方修改），请先运行游戏目录内的 PackCheck.exe 修复后重试",
                    $"ggpk_format_invalid:{subReason}",
                    safePhase,
                    errorType);
            }
            if (
                msg.Contains("bundle", StringComparison.OrdinalIgnoreCase)
                || msg.Contains("index", StringComparison.OrdinalIgnoreCase)
                || msg.StartsWith("Directory path", StringComparison.Ordinal)
                || msg.StartsWith("Parsing path failed", StringComparison.Ordinal)
                || msg == "Negative path prefix reference"
                || msg == "Reconstructed directory path exceeds supported limits"
            ) {
                return new("LOCALIZATION_FAILED", "游戏资源索引或资源包格式校验失败（文件可能损坏或被第三方修改），请先在 Steam 验证游戏文件完整性或运行官网版 PackCheck.exe 修复后重试", "bundle_format_invalid", safePhase, errorType);
            }
            return new("LOCALIZATION_FAILED", "游戏资源读取或格式校验失败，请查看本机诊断并验证游戏文件", "data_invalid", safePhase, errorType);
        }
        return new("LOCALIZATION_FAILED", "游戏资源读取或格式校验失败，请查看本机诊断并验证游戏文件", "unexpected_error", safePhase, errorType);
    }
    internal static string ClassifyGgpkSubReason(string message) {
        if (message == "GGPK file is truncated") return "truncated";
        if (message.StartsWith("GGPK container header", StringComparison.Ordinal)) return "bad_header";
        if (message.StartsWith("GGPK version ", StringComparison.Ordinal)) return "unsupported_version";
        if (message == "GGPK missing Bundles2 directory") return "missing_bundles_dir";
        if (message == "GGPK failed to read Bundles2 directory") return "bad_bundles_dir";
        if (message == "GGPK missing Bundles2/_.index.bin") return "missing_index";
        if (message == "GGPK failed to read Bundles2/_.index.bin") return "bad_index";
        if (message == "GGPK _.index.bin exceeds supported size") return "index_too_large";
        if (message.StartsWith("GGPK file read truncated", StringComparison.Ordinal)) return "file_truncated";
        if (message.StartsWith("GGPK SHA-256 mismatch", StringComparison.Ordinal)) return "hash_mismatch";
        if (message.StartsWith("GGPK bundle not found:", StringComparison.Ordinal)) return "missing_bundle";
        if (message.StartsWith("GGPK failed to locate bundle ", StringComparison.Ordinal)) return "bad_bundle_node";
        return "unknown_format";
    }
    internal static string Hash(ReadOnlySpan<byte> bytes) => Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
    internal static string HashFile(string file) {
        using var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        return Convert.ToHexString(SHA256.HashData(stream)).ToLowerInvariant();
    }
    internal static bool IsTencentCnDirectory(string gameDirectory) {
        string full = Path.TrimEndingDirectorySeparator(Path.GetFullPath(gameDirectory));
        if (File.Exists(Path.Combine(full, "PathOfExileTencent.exe")) || File.Exists(Path.Combine(full, "PathOfExile_x64Tencent.exe"))) {
            return true;
        }
        bool hasWeGameMarker =
            File.Exists(Path.Combine(full, "wegame.ini")) ||
            Directory.Exists(Path.Combine(full, "TCLS")) ||
            Directory.Exists(Path.Combine(full, "rail_files")) ||
            Directory.Exists(Path.Combine(full, "WeGameLauncher")) ||
            Directory.Exists(Path.Combine(full, "AntiCheatExpert")) ||
            File.Exists(Path.Combine(full, "PathOfExile_x64Base.dll"));
        if (!hasWeGameMarker) return false;
        return File.Exists(Path.Combine(full, "Bundles2", "_.index.bin"))
            || File.Exists(Path.Combine(full, "Content.ggpk"))
            || File.Exists(Path.Combine(full, "PathOfExile_x64.exe"))
            || File.Exists(Path.Combine(full, "PathOfExile.exe"));
    }
    internal static string DetectClientKind(string gameDirectory) {
        string full = Path.TrimEndingDirectorySeparator(Path.GetFullPath(gameDirectory));
        if (IsTencentCnDirectory(full)) {
            return "wegame_cn";
        }
        string? parentName = Directory.GetParent(full)?.Name;
        string? steamapps = Directory.GetParent(full)?.Parent?.FullName;
        bool isSteamLayout = string.Equals(parentName, "common", StringComparison.OrdinalIgnoreCase)
            && steamapps != null
            && string.Equals(Path.GetFileName(steamapps), "steamapps", StringComparison.OrdinalIgnoreCase)
            && File.Exists(Path.Combine(steamapps, "appmanifest_238960.acf"));
        if (isSteamLayout || File.Exists(Path.Combine(full, "PathOfExileSteam.exe")) || File.Exists(Path.Combine(full, "PathOfExile_x64Steam.exe"))) {
            return "steam";
        }
        if (File.Exists(Path.Combine(full, "Content.ggpk"))
            && (File.Exists(Path.Combine(full, "PathOfExile.exe")) || File.Exists(Path.Combine(full, "PathOfExile_x64.exe")))) {
            return "standalone";
        }
        return "steam";
    }
    internal static BundleIndex Open(string game, bool paths = true, string? indexPath = null, byte[]? indexBytes = null) {
        if (DetectClientKind(game) == "standalone") {
            string ggpkPath = Path.Combine(game, "Content.ggpk");
            byte[] raw = indexBytes ?? (indexPath != null ? NativeBundleValidation.ReadIndex(indexPath) : GgpkArchive.ReadIndexBytes(ggpkPath));
            return new BundleIndex(new MemoryStream(raw), false, paths, new GgpkReadOnlyBundleFactory(ggpkPath));
        }
        string bundles = Path.Combine(game, "Bundles2");
        byte[] steamRaw = indexBytes ?? NativeBundleValidation.ReadIndex(indexPath ?? Path.Combine(bundles, "_.index.bin"));
        return new BundleIndex(new MemoryStream(steamRaw), false, paths, new ReadOnlyFactory(bundles));
    }
    internal static string[] InspectThirdPartyPatchSignals(
        byte[] rawIndex,
        BundleIndex index,
        bool isHelperApplied,
        bool throwOnDatProbeMismatch,
        out int parsedRows,
        out List<object> encodingChecks) {
        var signals = new List<string>();
        try {
            if (ManagedPatchIndex.HasThirdPartyPatchReferences(rawIndex)) {
                signals.Add("libggpk3_reference");
            }
        } catch {
            signals.Add("bundle_format_invalid");
        }

        parsedRows = 0;
        encodingChecks = new List<object>();
        var schema = JsonNode.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "schema.json")))!["tables"]!.AsArray()
            .First(s => s?["name"]?.GetValue<string>() == "ClientStrings")!.AsObject();
        bool datProbeMismatch = false;
        foreach (var ext in new[] { "datc64", "datcl64" }) {
            if (!index.TryGetFile("data/clientstrings." + ext, out var file)) continue;
            try {
                var data = file.Read().ToArray();
                int unit = ext == "datcl64" ? 4 : 2;
                var table = new DatTable(data, schema, unit);
                if (!table.ToArray().AsSpan().SequenceEqual(data) || table.IdField != "Id" || table.ReadText("GameName", "Text") != "Path of Exile") {
                    if (throwOnDatProbeMismatch) throw new InvalidDataException("DAT full-string probe mismatch");
                    datProbeMismatch = true;
                    continue;
                }
                table.SetText("GameName", "Text", "Path of Exile [memory-only check]");
                var changed = table.ToArray();
                var reread = new DatTable(changed, schema, unit);
                if (reread.ReadText("GameName", "Text") != "Path of Exile [memory-only check]") {
                    if (throwOnDatProbeMismatch) throw new InvalidDataException("DAT replacement readback mismatch");
                    datProbeMismatch = true;
                    continue;
                }
                parsedRows += table.RowCount;
                encodingChecks.Add(new { resource = file.Path, codeUnitSize = unit, stableIdField = table.IdField, originalTitle = "Path of Exile", readbackVerified = true });
            } catch (InvalidDataException) when (!throwOnDatProbeMismatch) {
                datProbeMismatch = true;
            } catch (Exception) when (!throwOnDatProbeMismatch) {
                datProbeMismatch = true;
            }
        }
        if (datProbeMismatch) signals.Add("dat_probe_mismatch");

        if (index.TryGetFile("data/languages.dat", out var langFile)) {
            try {
                var langState = ResourceEngine.InspectLanguagesDat(langFile.Read().ToArray());
                bool acceptable = langState == ResourceEngine.LanguagesDatState.Pristine
                    || (isHelperApplied && langState == ResourceEngine.LanguagesDatState.HelperSwapped);
                if (!acceptable) signals.Add("languages_dat_modified");
            } catch {
                signals.Add("languages_dat_modified");
            }
        }

        return signals.Distinct(StringComparer.Ordinal).ToArray();
    }

    internal static object Scan(JsonObject request) {
        var game = Path.GetFullPath(request["gameDirectory"]!.GetValue<string>());
        string clientKind = DetectClientKind(game);
        bool diagnosticOnly = request["diagnosticOnly"] is JsonValue diagValue && diagValue.TryGetValue<bool>(out var diagFlag) && diagFlag;
        string configPath = request["configPath"]?.GetValue<string>() ?? GameTransaction.DefaultConfigPath();
        string configLanguage = GameTransaction.InspectConfigLanguage(configPath);

        GameTransaction? transaction = null;
        GameTransaction.Snapshot? snapshot = null;
        bool otherClientActive = false;
        if (request["storageRoot"] is JsonValue) {
            transaction = Transaction(request);
            snapshot = transaction.Inspect();
            try { otherClientActive = transaction.HasOtherActiveManagedInstallations(); } catch { otherClientActive = false; }
        }
        bool isHelperApplied = snapshot?.Applied == true;

        byte[] rawIndex = clientKind == "standalone"
            ? GgpkArchive.ReadIndexBytes(Path.Combine(game, "Content.ggpk"))
            : NativeBundleValidation.ReadIndex(Path.Combine(game, "Bundles2", "_.index.bin"));
        string indexHash = Hash(rawIndex);
        using var index = Open(game, indexBytes: rawIndex);
        var names = index.Files.Values.Where(f => f.Path != null).Select(f => f.Path).ToArray();
        var langs = names.Where(p => p.Contains("languages.dat", StringComparison.OrdinalIgnoreCase)).ToArray();
        var tw = names.Where(p => p.StartsWith("data/traditional chinese/", StringComparison.OrdinalIgnoreCase)).ToArray();
        var cn = names.Count(p => p.StartsWith("data/simplified chinese/", StringComparison.OrdinalIgnoreCase));
        var samples = new List<object>();
        foreach (var path in langs.Concat(tw.Where(p => p.Contains("clientstrings", StringComparison.OrdinalIgnoreCase))).Take(5)) {
            index.TryGetFile(path, out var record); var bytes = record!.Read().ToArray();
            samples.Add(new { resource = path, bytes = bytes.Length, sha256 = Hash(bytes), header = Convert.ToHexString(bytes.AsSpan(0, Math.Min(32, bytes.Length))) });
        }

        var thirdPartyPatchSignals = InspectThirdPartyPatchSignals(
            rawIndex,
            index,
            isHelperApplied,
            throwOnDatProbeMismatch: !diagnosticOnly,
            out int parsed,
            out var encodingChecks);

        JsonObject result = JsonSerializer.SerializeToNode(new {
            clientKind,
            gameVersion = GameVersion(game),
            indexHash,
            configLanguage,
            thirdPartyPatchSignals,
            otherClientActive,
            resourceCount = names.Length,
            traditionalTables = tw.Length,
            simplifiedTables = cn,
            samples,
            codec = "ooz-0503806-raw-frame",
            parsedRows = parsed,
            encodingChecks,
            counts = new { simplified = 0, traditional = 0, english = 0, skipped = 0 }
        }, Json)!.AsObject();
        if (transaction != null && snapshot != null) {
            foreach (var pair in JsonSerializer.SerializeToNode(snapshot, Json)!.AsObject()) result[pair.Key] = pair.Value?.DeepClone();
            result["resourceVersion"] = snapshot.ReleaseId;
            var coverage = transaction.CoveragePath;
            if (snapshot.Applied && File.Exists(coverage)) { var summary = JsonNode.Parse(File.ReadAllText(coverage)); if (summary?["indexHash"]?.GetValue<string>() == snapshot.IndexHash) result["counts"] = summary["counts"]?.DeepClone(); }
        } else result["baseline"] = new JsonObject { ["ready"] = false, ["reason"] = "应用汉化时将自动检查并备份游戏资源" };
        return result;
    }
    internal static object SelfTest() {
        Oodle.Initialize(new Oodle.Settings());
        foreach (int size in new[] { 0, 1, 65536, 262144, 262145, 524288 }) {
            var data = new byte[size]; RandomNumberGenerator.Fill(data); var compressed = new byte[Oodle.GetCompressedBufferSize(size)];
            int length = Oodle.Compress(data, compressed); var result = new byte[size];
            if (Oodle.Decompress(compressed.AsSpan(0,length), result) != size || !data.AsSpan().SequenceEqual(result)) throw new InvalidDataException("Codec roundtrip failed");
        }
        string tempRoot = Path.Combine(Path.GetTempPath(), "poe-localization-selftest");
        return new {
            passed = true,
            codecCases = 6,
            errorCases = ErrorClassificationSelfTest(),
            logVersionCases = LogVersionSelfTest(tempRoot),
            dataCases = LocalizationDataSelfTest.Run(),
            bundleCases = NativeBundleValidation.SelfTest(tempRoot),
            ggpkCases = GgpkArchive.SelfTest(tempRoot),
            patchInspectorCases = PatchInspector.SelfTest(),
            clientDictionaryCases = ClientDictionaryExtractor.SelfTest(tempRoot),
            compatibilityProbeCases = CompatibilityProbe.SelfTest(tempRoot),
            transaction = GameTransaction.SelfTest(tempRoot)
        };
    }
    private static int LogVersionSelfTest(string directory) {
        var root = Path.Combine(Path.GetFullPath(directory), "log-version-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(Path.Combine(root, "logs"));
        try {
            string logFile = Path.Combine(root, "logs", "LatestClient.txt");
            // Simulate standalone 9+ MiB patching log where User agent is at line 4 and tail > 2 MiB has no tag.
            var builder = new StringBuilder();
            builder.AppendLine("2026/12/20 15:12:34 ***** LOG FILE OPENING *****");
            builder.AppendLine("2026/12/20 15:12:34 [INFO Client 1] [HTTP2] User agent: PoE release/tags/3.30.0f Windows x64");
            builder.AppendLine("2026/12/20 15:12:34 [INFO Client 1] Web root: https://patch.poecdn.com/3.30.0.9.2/");
            string padding = new string('x', 1024) + "\n";
            for (int i = 0; i < 2500; i++) builder.Append(padding); // > 2.5 MiB
            File.WriteAllText(logFile, builder.ToString(), new UTF8Encoding(false));
            if (GameVersion(root) != "3.30.0f") throw new InvalidDataException("Head-only standalone version tag was lost in large log");
            // Tail tag overrides older head tag.
            File.AppendAllText(logFile, "2026/12/21 01:00:00 [INFO Client 2] [HTTP2] User agent: PoE release/tags/3.30.0g Windows x64\n", new UTF8Encoding(false));
            if (GameVersion(root) != "3.30.0g") throw new InvalidDataException("Tail version tag did not override older head tag");
            // Web root fallback when User agent line is absent.
            File.WriteAllText(logFile, "2026/12/20 15:12:34 [INFO Client 1] Web root: https://patch.poecdn.com/3.30.0.9.2/\n", new UTF8Encoding(false));
            if (GameVersion(root) != "3.30.0.9.2") throw new InvalidDataException("Web root version fallback failed");
            return 3;
        } finally {
            if (Directory.Exists(root)) {
                try { Directory.Delete(root, true); } catch { }
            }
        }
    }
    private static int ErrorClassificationSelfTest() {
        var cases = new (Exception Error, string Phase, string ExpectedCode, string ExpectedReason)[] {
            (new UserError("GGPK 锁定", "ggpk_locked"), "apply", "LOCALIZATION_FAILED", "ggpk_locked"),
            (new UserError("链接目录", "reparse_link_unsupported"), "scan", "LOCALIZATION_FAILED", "reparse_link_unsupported"),
            (new DllNotFoundException("oo2core.dll"), "scan", "CODEC_UNAVAILABLE", "codec_unavailable"),
            (new UnauthorizedAccessException(@"C:\SecretUser\denied"), "apply", "LOCALIZATION_FAILED", "access_denied"),
            (new DriveNotFoundException(@"Z:\"), "apply", "LOCALIZATION_FAILED", "unsupported_volume"),
            (new IOException("locked", unchecked((int)0x80070020)), "scan", "LOCALIZATION_FAILED", "file_locked"),
            (new IOException("readonly", unchecked((int)0x80070013)), "apply", "LOCALIZATION_FAILED", "read_only_filesystem"),
            (new IOException("full", unchecked((int)0x80070070)), "apply", "LOCALIZATION_FAILED", "disk_full"),
            (new IOException("other"), "apply", "LOCALIZATION_FAILED", "io_error"),
            (new InvalidDataException("DAT full-string probe mismatch"), "scan", "LOCALIZATION_FAILED", "dat_probe_mismatch"),
            (new InvalidDataException("DAT schema row size does not match file"), "scan", "LOCALIZATION_FAILED", "dat_schema_mismatch"),
            (new InvalidDataException("Truncated bundle header"), "scan", "LOCALIZATION_FAILED", "bundle_format_invalid"),
            (new InvalidDataException("Parsing path failed for 12 files"), "scan", "LOCALIZATION_FAILED", "bundle_format_invalid"),
            (new InvalidDataException("Negative path prefix reference"), "scan", "LOCALIZATION_FAILED", "bundle_format_invalid"),
            (new InvalidDataException("Reconstructed directory path exceeds supported limits"), "scan", "LOCALIZATION_FAILED", "bundle_format_invalid"),
            (new InvalidDataException("GGPK file is truncated"), "scan", "LOCALIZATION_FAILED", "ggpk_format_invalid:truncated"),
            (new InvalidDataException("GGPK container header or root directory is invalid"), "scan", "LOCALIZATION_FAILED", "ggpk_format_invalid:bad_header"),
            (new InvalidDataException("GGPK version 4 is not supported"), "scan", "LOCALIZATION_FAILED", "ggpk_format_invalid:unsupported_version"),
            (new InvalidDataException("GGPK missing Bundles2 directory"), "scan", "LOCALIZATION_FAILED", "ggpk_format_invalid:missing_bundles_dir"),
            (new InvalidDataException("GGPK failed to read Bundles2 directory"), "scan", "LOCALIZATION_FAILED", "ggpk_format_invalid:bad_bundles_dir"),
            (new InvalidDataException("GGPK missing Bundles2/_.index.bin"), "scan", "LOCALIZATION_FAILED", "ggpk_format_invalid:missing_index"),
            (new InvalidDataException("GGPK failed to read Bundles2/_.index.bin"), "scan", "LOCALIZATION_FAILED", "ggpk_format_invalid:bad_index"),
            (new InvalidDataException("GGPK _.index.bin exceeds supported size"), "scan", "LOCALIZATION_FAILED", "ggpk_format_invalid:index_too_large"),
            (new InvalidDataException(@"GGPK file read truncated for C:\SecretUser\_.index.bin"), "scan", "LOCALIZATION_FAILED", "ggpk_format_invalid:file_truncated"),
            (new InvalidDataException(@"GGPK SHA-256 mismatch for C:\SecretUser\_.index.bin"), "apply", "LOCALIZATION_FAILED", "ggpk_format_invalid:hash_mismatch"),
            (new InvalidDataException(@"GGPK bundle not found: C:\SecretUser\LibGGPK3/0.bundle.bin"), "apply", "LOCALIZATION_FAILED", "ggpk_format_invalid:missing_bundle"),
            (new InvalidDataException(@"GGPK failed to locate bundle C:\SecretUser\0.bundle.bin"), "apply", "LOCALIZATION_FAILED", "ggpk_format_invalid:bad_bundle_node"),
            (new InvalidDataException(@"GGPK unexpected secret C:\SecretUser\test"), "scan", "LOCALIZATION_FAILED", "ggpk_format_invalid:unknown_format"),
            (new InvalidDataException("Candidate readback mismatch"), "apply", "LOCALIZATION_FAILED", "candidate_readback_mismatch"),
            (new InvalidOperationException(@"C:\Users\Sensitive\path"), "restore", "LOCALIZATION_FAILED", "unexpected_error")
        };
        foreach (var item in cases) {
            var classified = ClassifyError(item.Error, item.Phase);
            if (classified.Code != item.ExpectedCode || classified.ReasonCode != item.ExpectedReason || classified.Phase != item.Phase)
                throw new InvalidDataException($"Error classification mismatch for {item.ExpectedReason}");
            if (classified.Message.Contains("SecretUser", StringComparison.Ordinal) || classified.Message.Contains("Sensitive", StringComparison.Ordinal))
                throw new InvalidDataException("Error classification leaked local path");
            if (classified.ReasonCode.StartsWith("ggpk_format_invalid:", StringComparison.Ordinal)) {
                string sub = classified.ReasonCode["ggpk_format_invalid:".Length..];
                if (!Regex.IsMatch(sub, @"^[a-z_]+$", RegexOptions.CultureInvariant) || !classified.Message.Contains($"[{sub}]", StringComparison.Ordinal))
                    throw new InvalidDataException($"Invalid GGPK sub-reason format: {classified.ReasonCode}");
            }
        }
        return cases.Length;
    }
    internal static void Progress(string phase,int completed,int total) => Console.WriteLine(JsonSerializer.Serialize(new{protocolVersion=1,type="progress",phase,completed,total},Json));
    internal static (string Version, string? Source, long? LogMtimeMs) GameVersionDetails(string game) {
        foreach (string name in new[] { "LatestClient.txt", "Client.txt" }) {
            string file = Path.Combine(game, "logs", name);
            if (!File.Exists(file)) continue;
            string? sample = ReadLogTail(file);
            if (sample == null) continue;
            var parsed = VersionFromLogWithSource(sample);
            if (parsed.Version != "unverified") {
                long? mtimeMs = null;
                try {
                    mtimeMs = new DateTimeOffset(File.GetLastWriteTimeUtc(file)).ToUnixTimeMilliseconds();
                } catch { /* ignore stat error */ }
                return (parsed.Version, parsed.Source, mtimeMs);
            }
        }
        return ("unverified", null, null);
    }
    internal static (string Version, string? Source) GameVersionWithSource(string game) {
        var details = GameVersionDetails(game);
        return (details.Version, details.Source);
    }
    internal static string GameVersion(string game) => GameVersionDetails(game).Version;
    internal static string? ReadLogTail(string file, int maxBytes = 2 * 1024 * 1024, int headBytes = 64 * 1024) {
        try {
            using var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            long length = stream.Length;
            if (length <= 0) return "";
            var encoding = new UTF8Encoding(false, false);
            if (length <= (long)headBytes + maxBytes) {
                byte[] all = new byte[checked((int)length)];
                int total = ReadFull(stream, all);
                return encoding.GetString(all, 0, total);
            }
            byte[] head = new byte[headBytes];
            int headRead = ReadFull(stream, head);
            stream.Seek(-maxBytes, SeekOrigin.End);
            byte[] tail = new byte[maxBytes];
            int tailRead = ReadFull(stream, tail);
            return encoding.GetString(head, 0, headRead) + "\n" + encoding.GetString(tail, 0, tailRead);
        } catch (Exception error) when (error is IOException or UnauthorizedAccessException) {
            return null;
        }
    }
    private static int ReadFull(Stream stream, byte[] buffer) {
        int totalRead = 0;
        while (totalRead < buffer.Length) {
            int read = stream.Read(buffer, totalRead, buffer.Length - totalRead);
            if (read <= 0) break;
            totalRead += read;
        }
        return totalRead;
    }
    internal static (string Version, string? Source) VersionFromLogWithSource(string log) {
        var matches = Regex.Matches(log, @"(?:release|poe1_production2_tc)/tags/([a-zA-Z0-9._-]+)", RegexOptions.CultureInvariant, TimeSpan.FromSeconds(2));
        if (matches.Count > 0) return (matches[^1].Groups[1].Value, "tag");
        var webRootMatches = Regex.Matches(log, @"Web root:\s*https?://patch\.poecdn\.com/([0-9][a-zA-Z0-9._-]+)/", RegexOptions.CultureInvariant, TimeSpan.FromSeconds(2));
        return webRootMatches.Count > 0 ? (webRootMatches[^1].Groups[1].Value, "web_root") : ("unverified", null);
    }
    internal static string VersionFromLog(string log) => VersionFromLogWithSource(log).Version;
    private static GameTransaction Transaction(JsonObject request) => new(request["gameDirectory"]!.GetValue<string>(),request["storageRoot"]!.GetValue<string>(),request["configPath"]?.GetValue<string>(),request["legacyGameDirectory"]?.GetValue<string>());
    private static object Export(JsonObject request) {
        string? sourceIndex=request["storageRoot"] == null ? null : Transaction(request).BaselineIndexPath;
        var result=new ResourceEngine().Export(request["gameDirectory"]!.GetValue<string>(),request["cnGameDirectory"]?.GetValue<string>(),sourceIndex);
        string file=Path.GetFullPath(request["outputPath"]!.GetValue<string>()); Directory.CreateDirectory(Path.GetDirectoryName(file)!);
        File.WriteAllText(file, result.ToJsonString(Json),new UTF8Encoding(false));return result["report"]!;
    }
    internal static object ReconcileStandalone(JsonObject request, GameTransaction? transaction = null) {
        transaction ??= Transaction(request);
        var entries = request["entries"] as JsonArray;
        string? releaseId = request["manifest"]?["releaseId"]?.GetValue<string>();
        var outcome = transaction.TryReconcileStandalonePrototype(entries, releaseId, persist: true);
        var snapshotNode = JsonSerializer.SerializeToNode(outcome.Snapshot, Json)!.AsObject();
        snapshotNode["resourceVersion"] = outcome.Snapshot.ReleaseId;
        if (outcome.Counts != null) {
            snapshotNode["counts"] = JsonSerializer.SerializeToNode(outcome.Counts, Json);
        } else if (outcome.Snapshot.Applied && File.Exists(transaction.CoveragePath)) {
            try {
                var summary = JsonNode.Parse(File.ReadAllText(transaction.CoveragePath));
                if (summary?["indexHash"]?.GetValue<string>() == outcome.Snapshot.IndexHash) {
                    snapshotNode["counts"] = summary["counts"]?.DeepClone();
                }
            } catch { /* Coverage summary is optional display metadata. */ }
        }
        return new {
            adopted = outcome.Adopted,
            alreadyActive = outcome.AlreadyActive,
            reason = outcome.Reason,
            scan = snapshotNode,
            counts = outcome.Counts
        };
    }
    internal static object Apply(JsonObject request, GameTransaction? transaction = null) {
        string? requestedMode = !request.ContainsKey("mode") ? "simplified" : request["mode"] is JsonValue value && value.TryGetValue<string>(out var text) ? text : null;
        string mode=GameTransaction.ValidateMode(requestedMode);
        transaction ??= Transaction(request); transaction.RequireWritable(); transaction.Recover();
        string release=request["manifest"]?["releaseId"]?.GetValue<string>() ?? "native-tw";
        if (transaction.ClientKind == "standalone") {
            transaction.TryReconcileStandalonePrototype(request["entries"] as JsonArray, request["manifest"]?["releaseId"]?.GetValue<string>(), persist: true);
        }
        var snapshot=transaction.EstablishBaseline();
        string game=request["gameDirectory"]!.GetValue<string>();
        if(snapshot.Applied && snapshot.ReleaseId==release && snapshot.Mode==mode) { var unchanged=JsonSerializer.SerializeToNode(transaction.EnsureAppliedLanguage(release,mode),Json)!.AsObject();unchanged["resourceVersion"]=release;unchanged["unchanged"]=true;return unchanged; }
        string generation="g-"+Guid.NewGuid().ToString("N"),stage=Path.Combine(transaction.StagingRoot,generation);
        Directory.CreateDirectory(stage);
        var baseline=transaction.BaselineIndexPath;
        Dictionary<string,byte[]> outputs; object counts;
        var originalHashes = new Dictionary<string,string>(StringComparer.Ordinal);
        // Always rebuild from the same-version pre-apply backup, never stack patches.
        var prefix=typeof(BundleIndex).GetField("CUSTOM_BUNDLE_BASE_PATH",System.Reflection.BindingFlags.Static|System.Reflection.BindingFlags.Public) ?? throw new UserError("原生组件未包含受管bundle路径支持");
        prefix.SetValue(null,"PoEHelper/"+generation+"/");
        IBundleFactory factory = transaction.ClientKind == "standalone"
            ? new GgpkStageBundleFactory(Path.Combine(game, "Content.ggpk"), stage, "PoEHelper/" + generation + "/")
            : new StageFactory(Path.Combine(game, "Bundles2"), stage, "PoEHelper/" + generation + "/");
        string candidate=Path.Combine(stage,"_.index.bin");
        var candidateMemory=new MemoryStream();candidateMemory.Write(NativeBundleValidation.ReadIndex(baseline));candidateMemory.Position=0;
        using(var index=new BundleIndex(candidateMemory,false,false,factory)) {
            outputs=new ResourceEngine().Build(index,mode=="traditional" ? new JsonArray() : request["entries"]?.AsArray() ?? new JsonArray(),out counts);
            var originals=outputs.Keys.Select(path=>index.TryGetFile(path,out var file) ? file! : throw new UserError("目标语言资源消失，请重新验证游戏")).ToArray();
            if(BundleIndex.Extract(originals,(file,bytes)=> { if(bytes==null) throw new UserError("原始资源读取失败，未应用汉化"); originalHashes.Add(file.PathHash.ToString("x16"),Hash(bytes.Value.Span)); return false; })!=originals.Length)
                throw new UserError("原始资源校验未完成，未应用汉化");
            int done=0;foreach(var output in outputs){ if(!index.TryGetFile(output.Key,out var record))throw new UserError("目标语言资源消失，请重新验证游戏");record.Write(output.Value);Progress("write-candidate",++done,outputs.Count); }
            index.Save();
            // Serialize completed index into a candidate file without touching original.
            var streamField=typeof(BundleIndex).GetField("baseBundle",System.Reflection.BindingFlags.Instance|System.Reflection.BindingFlags.NonPublic)!;
            var bundle=(Bundle)streamField.GetValue(index)!;
            var backing=typeof(Bundle).GetField("baseStream",System.Reflection.BindingFlags.Instance|System.Reflection.BindingFlags.NonPublic)!;
            File.WriteAllBytes(candidate,((MemoryStream)backing.GetValue(bundle)!).ToArray());
        }
        using(var check=new BundleIndex(new MemoryStream(NativeBundleValidation.ReadIndex(candidate)),false,false,factory)) foreach(var output in outputs) if(!check.TryGetFile(output.Key,out var record)||!record.Read().Span.SequenceEqual(output.Value)) throw new InvalidDataException("Candidate readback mismatch");
        File.WriteAllText(transaction.CoveragePath,JsonSerializer.Serialize(new {indexHash=HashFile(candidate),counts},Json));
        var final=transaction.Commit(candidate,Path.Combine(stage,"PoEHelper",generation),release,generation,mode,originalHashes,outputs);
        var result=JsonSerializer.SerializeToNode(final,Json)!.AsObject();result["resourceVersion"]=final.ReleaseId;result["counts"]=JsonSerializer.SerializeToNode(counts,Json);return result;
    }
    internal static object Restore(JsonObject request, GameTransaction? transaction = null) {
        transaction ??= Transaction(request);
        if (transaction.ClientKind == "standalone") {
            transaction.TryReconcileStandalonePrototype(request["entries"] as JsonArray, request["manifest"]?["releaseId"]?.GetValue<string>(), persist: true);
        }
        var snapshot=transaction.Restore();
        var result=JsonSerializer.SerializeToNode(snapshot,Json)!.AsObject();
        result["restored"]=true;
        result["resourceVersion"]=snapshot.ReleaseId;
        result["configLanguage"]=transaction.ReadConfigLanguage();
        result["otherClientActive"]=transaction.HasOtherActiveManagedInstallations();
        return result;
    }

    internal static object ResetToEnglish(JsonObject request, GameTransaction? transaction = null) {
        transaction ??= Transaction(request);
        if (transaction.ClientKind == "standalone") {
            try {
                transaction.TryReconcileStandalonePrototype(request["entries"] as JsonArray, request["manifest"]?["releaseId"]?.GetValue<string>(), persist: true);
            } catch { /* 若第三方补丁或损坏容器导致核验失败，仍继续安全重置配置与本地状态，绝不覆盖游戏文件 */ }
        }
        var outcome = transaction.ResetToEnglish();
        var rescanRequest = new JsonObject {
            ["gameDirectory"] = request["gameDirectory"]!.GetValue<string>(),
            ["storageRoot"] = request["storageRoot"]!.GetValue<string>(),
            ["diagnosticOnly"] = true
        };
        if (request["configPath"] is JsonValue cfgVal) rescanRequest["configPath"] = cfgVal.DeepClone();
        if (request["legacyGameDirectory"] is JsonValue legacyVal) rescanRequest["legacyGameDirectory"] = legacyVal.DeepClone();

        JsonObject scanNode;
        string[] remainingSignals;
        try {
            scanNode = JsonSerializer.SerializeToNode(Scan(rescanRequest), Json)!.AsObject();
            remainingSignals = scanNode["thirdPartyPatchSignals"] is JsonArray arr
                ? arr.Select(node => node?.GetValue<string>()).Where(s => !string.IsNullOrWhiteSpace(s)).Cast<string>().Distinct(StringComparer.Ordinal).ToArray()
                : Array.Empty<string>();
        } catch (Exception error) {
            var classified = ClassifyError(error, "scan");
            string signal = classified.ReasonCode.StartsWith("ggpk_format_invalid", StringComparison.Ordinal)
                ? "ggpk_format_invalid"
                : classified.ReasonCode is "bundle_format_invalid" or "dat_probe_mismatch" or "dat_schema_mismatch"
                    ? classified.ReasonCode
                    : "data_invalid";
            remainingSignals = [signal];
            scanNode = new JsonObject {
                ["clientKind"] = transaction.ClientKind,
                ["gameVersion"] = GameVersion(request["gameDirectory"]!.GetValue<string>()),
                ["configLanguage"] = outcome.ConfigLanguage,
                ["thirdPartyPatchSignals"] = JsonSerializer.SerializeToNode(remainingSignals, Json),
                ["applied"] = false,
                ["otherClientActive"] = outcome.SharedConfigAffected,
                ["baseline"] = new JsonObject { ["ready"] = false, ["reason"] = "应用汉化时将自动检查并备份游戏资源" }
            };
        }

        return new {
            reset = true,
            restoredManagedPatch = outcome.RestoredManagedPatch,
            previousConfigLanguage = outcome.PreviousConfigLanguage,
            configLanguage = outcome.ConfigLanguage,
            collapsedDuplicateLanguageKeys = outcome.CollapsedDuplicateLanguageKeys,
            sharedConfigAffected = outcome.SharedConfigAffected,
            archivedLocalState = outcome.ArchivedLocalState,
            remainingThirdPartySignals = remainingSignals,
            scan = scanNode
        };
    }
}
public sealed class UserError(string message, string reasonCode = "localization_user_error") : Exception(message) {
    public string ReasonCode { get; } = reasonCode;
}
internal class ReadOnlyFactory(string root) : DriveBundleFactory(root) {
    public override Bundle GetBundle(LibBundle3.Records.BundleRecord record) => new(NativeBundleValidation.OpenRead(NativeBundleValidation.Resolve(BaseDirectory,record.Path)), false, record);
    public override Stream CreateBundle(string path) => throw new InvalidOperationException("Read-only scan");
    public override bool DeleteBundle(string path) => throw new InvalidOperationException("Read-only scan");
}
internal class StageFactory(string root,string stage,string prefix) : DriveBundleFactory(root) {
    private string Safe(string relative){if(!relative.StartsWith(prefix,StringComparison.Ordinal)||relative.Contains("..")||relative.Contains('\\'))throw new InvalidDataException("Invalid managed bundle path");return Path.Combine(stage,relative.Replace('/',Path.DirectorySeparatorChar));}
    public override Bundle GetBundle(LibBundle3.Records.BundleRecord record) => record.Path.StartsWith(prefix,StringComparison.Ordinal) ? new(NativeBundleValidation.OpenRead(Safe(record.Path)),false,record) : new(NativeBundleValidation.OpenRead(NativeBundleValidation.Resolve(BaseDirectory,record.Path)),false,record);
    public override Stream CreateBundle(string path){string target=Safe(path);Directory.CreateDirectory(Path.GetDirectoryName(target)!);return File.Create(target);}
    public override bool DeleteBundle(string path)=>throw new InvalidOperationException("Candidate bundle deletion disabled");
}
