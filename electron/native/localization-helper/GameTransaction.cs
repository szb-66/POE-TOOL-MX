using System.Diagnostics;
using System.Buffers.Binary;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;

namespace LocalizationHelper;

/// <summary>Owns international PoE1 loose Bundles2 / Content.ggpk transactions and the shared language setting.</summary>
public sealed partial class GameTransaction {
    public sealed record BaselineStatus(bool Ready, string Reason);
    public sealed record Snapshot(string BuildId, string GameVersion, string IndexHash, BaselineStatus Baseline,
        bool Applied, string? ReleaseId, bool RecoveryNeeded, string? Mode = null, string ClientKind = "steam",
        bool ExternalRevertDetected = false, string? ExternalRevertCode = null, string? ExternalRevertMessage = null);
    public sealed record ReconcileOutcome(bool Adopted, bool AlreadyActive, string Reason, Snapshot Snapshot, object? Counts = null);
    public sealed record ResetOutcome(
        bool RestoredManagedPatch,
        string PreviousConfigLanguage,
        string ConfigLanguage,
        bool CollapsedDuplicateLanguageKeys,
        bool SharedConfigAffected,
        bool ArchivedLocalState);
    private sealed record Baseline(int Version, string BuildId, string GameVersion, string IndexHash, string IndexFile,
        DateTime VerificationCompleted, string VerificationLogHash, string? OriginalLanguage, string? PendingIndexHash = null,
        string ClientKind = "steam", long? OrigGgpkLength = null, long? OrigBundles2Offset = null, long? RootBundles2EntryOffset = null,
        string? RevertedIndexHash = null, string? RevertedReasonCode = null, DateTime? RevertedDetectedAt = null);
    private const string StandaloneExternalRestoreCode = "standalone_external_restored";
    private const string StandaloneExternalRestoreMessage =
        "检测到官网版 Content.ggpk 索引已被官方修复或还原为原版，汉化未生效；可重新点击语言按钮切换，或点击「恢复原版」清理语言配置。";
    private const string EpicExternalRestoreCode = "epic_external_restored";
    private const string EpicExternalRestoreMessage =
        "检测到 Epic 版游戏资源已被修复或还原为原版，汉化未生效；可重新点击语言按钮切换，或点击「恢复原版」清理语言配置。";
    private sealed record Active(int Version, string BuildId, string OutputHash, string ReleaseId, string Generation, string Mode = "simplified",
        string? IndexFile = null, Dictionary<string, string>? OriginalHashes = null,
        string ClientKind = "steam", long? GgpkLength = null, long? OrigGgpkLength = null, long? RootBundles2EntryOffset = null,
        long? OrigBundles2Offset = null, long? Bundles2Offset = null, long? IndexRecordOffset = null, long? IndexDataOffset = null,
        int? IndexDataLength = null, bool TailManaged = false, string? WriterEngine = null);
    private sealed record Journal(int Version, string Operation, string BuildId, string BeforeHash, string AfterHash,
        string BeforeIndex, string? BeforeLanguage, string? Generation, Active? BeforeActive, Active? AfterActive,
        string ClientKind = "steam", long? GgpkBeforeLength = null, long? OrigGgpkLength = null,
        long? RootBundles2EntryOffset = null, long? BeforeBundles2Offset = null, long? OrigBundles2Offset = null,
        string? WriterEngine = null);
    private static readonly JsonSerializerOptions Json = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase };
    private sealed record Installation(string GameDirectory, string ConfigPath, string? ClientKind = null);
    private readonly string game, cacheRoot, config, index, ggpkPath;
    private readonly string? steamapps, manifest;
    private readonly string? legacyGameDirectory;
    private string storage;
    internal string ClientKind { get; }
    private bool IsStandalone => ClientKind == "standalone";
    private bool IsEpic => ClientKind == "epic";
    private bool IsSteam => ClientKind == "steam";
    internal bool UsesGgpk => Program.UsesGgpkLayout(game);
    private string baselineFile => Path.Combine(storage, "baseline.json");
    private string activeFile => Path.Combine(storage, "transaction-active.json");
    private string journalFile => Path.Combine(storage, "transaction.json");
    internal string StagingRoot => Path.Combine(storage, "staging");
    internal string CoveragePath => Path.Combine(storage, "applied-coverage.json");
    private readonly Func<bool> gameStopped;

    internal static string ValidateMode(string? mode) => mode is "simplified" or "traditional" ? mode : throw new UserError("汉化模式无效，请选择简体或繁体");

    internal static string DefaultConfigPath() =>
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "My Games", "Path of Exile", "production_Config.ini");

    public GameTransaction(string gameDirectory, string storageRoot, string? configPath = null, string? legacyGameDirectory = null)
        : this(gameDirectory, storageRoot, configPath ?? DefaultConfigPath(), () => AreGameProcessesStopped(gameDirectory), legacyGameDirectory) { }

    private GameTransaction(string gameDirectory, string storageRoot, string configPath, Func<bool> stopped, string? legacyDirectory = null) {
        game = FullDirectory(gameDirectory);
        cacheRoot = FullDirectory(storageRoot);
        config = Path.GetFullPath(configPath);
        ClientKind = Program.DetectClientKind(game);
        if (ClientKind == "wegame_cn") throw new UserError("所选目录为国服客户端，游戏汉化仅支持国际服客户端", "cn_client_unsupported");
        ggpkPath = Path.Combine(game, "Content.ggpk");
        index = Path.Combine(game, "Bundles2", "_.index.bin");
        if (IsSteam) {
            steamapps = Directory.GetParent(game)?.Parent?.FullName ?? throw new UserError("请选择有效的 Steam 或官网国际服游戏安装目录");
            manifest = Path.Combine(steamapps, "appmanifest_238960.acf");
        }
        gameStopped = stopped;
        if (Path.GetFileName(config) != "production_Config.ini" || Directory.GetParent(config)?.Name != "Path of Exile" ||
            Directory.GetParent(config)?.Parent?.Name != "My Games") throw new UserError("游戏语言配置路径无效");
        if (SamePath(game, cacheRoot) || Within(game, cacheRoot) || Within(cacheRoot, game)) throw new UserError("汉化缓存必须与游戏安装目录分离");
        legacyGameDirectory = legacyDirectory;
        storage = ResolveStorage(game, cacheRoot, legacyGameDirectory, verifyLegacyIndex: true);
    }

    private static string FullDirectory(string directory) => Path.TrimEndingDirectorySeparator(Path.GetFullPath(directory));
    // Use the spelling stored by the filesystem. Unicode case maps differ between V8 and .NET.
    private static string DirectoryKey(string directory) {
        string full = FullDirectory(directory);
        if (!OperatingSystem.IsWindows()) return full;
        const uint readAttributes = 0x80, openExisting = 3, backupSemantics = 0x02000000;
        var share = FileShare.ReadWrite | FileShare.Delete;
        using var handle = CreateFileW(full, readAttributes, (uint)share, IntPtr.Zero, openExisting, backupSemantics, IntPtr.Zero);
        if (!handle.IsInvalid) full = ReadFinalPath(handle) ?? full;
        if (full.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase)) full = @"\\" + full[8..];
        else if (full.StartsWith(@"\\?\", StringComparison.Ordinal)) full = full[4..];
        return string.Concat(FullDirectory(full).Select(c => c is >= 'a' and <= 'z' ? (char)(c - 'a' + 'A') : c));
    }

    private static unsafe string? ReadFinalPath(SafeFileHandle handle) {
        const uint normalizedDosPath = 0;
        Span<char> buffer = stackalloc char[512];
        uint length;
        fixed (char* target = buffer) length = GetFinalPathNameByHandleW(handle, target, (uint)buffer.Length, normalizedDosPath);
        if (length >= buffer.Length) {
            buffer = new char[checked((int)length + 1)];
            fixed (char* target = buffer) length = GetFinalPathNameByHandleW(handle, target, (uint)buffer.Length, normalizedDosPath);
        }
        return length > 0 && length < buffer.Length ? new string(buffer[..(int)length]) : null;
    }

    [LibraryImport("kernel32.dll", EntryPoint = "CreateFileW", StringMarshalling = StringMarshalling.Utf16)]
    private static partial SafeFileHandle CreateFileW(string fileName, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
    [LibraryImport("kernel32.dll", EntryPoint = "GetFinalPathNameByHandleW")]
    private static unsafe partial uint GetFinalPathNameByHandleW(SafeFileHandle handle, char* path, uint length, uint flags);
    private static bool SamePath(string first, string second) => DirectoryKey(first) == DirectoryKey(second);
    private static string InstallationFile(string root) => Path.Combine(root, "transaction-installation.json");
    private static string ScopedRoot(string game, string root) =>
        Path.Combine(root, "installations", Program.Hash(Encoding.UTF8.GetBytes(DirectoryKey(game))));

    private static string? AbsolutePath(string? value) =>
        !string.IsNullOrWhiteSpace(value) && Path.IsPathFullyQualified(value) ? FullDirectory(value) : null;

    private static byte[] ReadBytesShared(string file, int maxBytes) {
        using var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        if (stream.Length > maxBytes) throw new UserError("本机汉化事务记录损坏，请保留诊断并修复");
        byte[] buffer = new byte[checked((int)stream.Length)];
        int total = 0;
        while (total < buffer.Length) {
            int read = stream.Read(buffer, total, buffer.Length - total);
            if (read <= 0) break;
            total += read;
        }
        return total == buffer.Length ? buffer : buffer[..total];
    }

    private static string? ReadLegacyDirectory(string root) {
        string filename = Path.Combine(root, "settings.json");
        try {
            if (!File.Exists(filename)) return null;
            RequireOrdinaryPath(filename);
            var settings = JsonNode.Parse(ReadBytesShared(filename, 65536))?.AsObject();
            var value = settings?["legacyGameDirectory"] ?? settings?["gameDirectory"];
            return value is JsonValue json && json.TryGetValue<string>(out var directory) ? AbsolutePath(directory) : null;
        } catch (Exception error) when (error is JsonException or IOException or UnauthorizedAccessException or ArgumentException or InvalidOperationException or UserError) { return null; }
    }

    private static string? LegacyOwner(string game, string root, string? hint, bool verifyIndex) {
        if (File.Exists(InstallationFile(root))) {
            var marker = Read<Installation>(InstallationFile(root));
            return AbsolutePath(marker?.GameDirectory) ?? throw new UserError("旧版汉化记录的安装目录无效");
        }
        var active = Read<Active>(Path.Combine(root, "transaction-active.json"));
        var journal = Read<Journal>(Path.Combine(root, "transaction.json"));
        if (active == null && journal == null && !File.Exists(Path.Combine(root, "baseline.json"))) return null;
        string? configured = AbsolutePath(hint) ?? ReadLegacyDirectory(root);
        // The old metadata lacks an installation path. Prefer a recorded patch or transaction
        // generation proven by the actual index to a remembered directory.
        if (verifyIndex && (active != null || journal != null)) {
            string gameIndex = Path.Combine(game, "Bundles2", "_.index.bin");
            if (File.Exists(gameIndex)) {
                RequireOrdinaryPath(gameIndex);
                string hash = Hash(gameIndex);
                if (LegacyIndexMatches(gameIndex, hash, active, journal)) return game;
            }
        }
        return configured;
    }

    private static bool LegacyIndexMatches(string gameIndex, string hash, Active? active, Journal? journal) {
        if (hash == active?.OutputHash || hash == journal?.AfterHash) return true;
        var generations = new[] { active?.Generation, journal?.Generation, journal?.BeforeActive?.Generation, journal?.AfterActive?.Generation }
            .Where(generation => !string.IsNullOrEmpty(generation)).Cast<string>().Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
        return generations.Length != 0 && ManagedPatchIndex.ReferencesAnyGeneration(gameIndex, generations);
    }

    internal static string ResolveStorage(string game, string root, string? legacyDirectory = null, bool verifyLegacyIndex = false) {
        string scoped = ScopedRoot(game, root);
        if (Directory.Exists(scoped)) return scoped;
        string? owner = LegacyOwner(game, root, legacyDirectory, verifyLegacyIndex);
        return owner != null && SamePath(owner, game) ? root : scoped;
    }

    private static string Hash(string file) {
        using var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        return Convert.ToHexString(SHA256.HashData(stream)).ToLowerInvariant();
    }
    private static bool Within(string root, string value) => Path.GetFullPath(value).StartsWith(root.TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar,
        OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal);
    private static void RequireOrdinaryPath(string path) => PathSafety.RequireOrdinaryPath(path);
    private static string Value(string text, string key) {
        var match = Regex.Match(text, "\"" + Regex.Escape(key) + "\"\\s+\"([^\"]*)\"", RegexOptions.CultureInvariant);
        return match.Success ? match.Groups[1].Value : "";
    }
    private string Manifest() {
        if (steamapps == null || manifest == null || Directory.GetParent(game)?.Name != "common" || Path.GetFileName(steamapps) != "steamapps" || !File.Exists(manifest) || !File.Exists(index) ||
            !(File.Exists(Path.Combine(game, "PathOfExileSteam.exe")) || File.Exists(Path.Combine(game, "PathOfExile_x64Steam.exe"))))
            throw new UserError("目录不是有效的 Steam 国际服流放之路");
        RequireOrdinaryPath(game); RequireOrdinaryPath(manifest); RequireOrdinaryPath(index);
        var text = File.ReadAllText(manifest);
        if (Value(text, "appid") != "238960" || Value(text, "installdir") != Path.GetFileName(game) || !Regex.IsMatch(Value(text, "buildid"), @"^\d{1,20}$"))
            throw new UserError("Steam 游戏清单与所选目录不一致");
        return text;
    }
    private void ValidateStandalone() {
        if (!File.Exists(ggpkPath) ||
            !(File.Exists(Path.Combine(game, "PathOfExile.exe")) || File.Exists(Path.Combine(game, "PathOfExile_x64.exe"))) ||
            File.Exists(Path.Combine(game, "PathOfExileTencent.exe")) || File.Exists(Path.Combine(game, "PathOfExile_x64Tencent.exe")))
            throw new UserError("目录不是有效的国际服官网独立客户端");
        RequireOrdinaryPath(game);
        RequireOrdinaryPath(ggpkPath);
    }
    private void ValidateEpic() {
        if (Program.IsPoe2EpicDirectory(game) ||
            File.Exists(Path.Combine(game, "PathOfExileTencent.exe")) || File.Exists(Path.Combine(game, "PathOfExile_x64Tencent.exe")) ||
            !(File.Exists(Path.Combine(game, "PathOfExileEGS.exe")) || File.Exists(Path.Combine(game, "PathOfExile_x64EGS.exe"))) ||
            (!File.Exists(index) && !File.Exists(ggpkPath)))
            throw new UserError("目录不是有效的国际服 Epic 客户端");
        RequireOrdinaryPath(game);
        if (UsesGgpk) RequireOrdinaryPath(ggpkPath); else RequireOrdinaryPath(index);
    }
    private string LocalBuildId(string currentIndexHash, Baseline? baseline, Active? active) {
        if (active is { Version: 1, Mode: "simplified" or "traditional" } && active.OutputHash == currentIndexHash && !string.IsNullOrEmpty(active.BuildId))
            return active.BuildId;
        if (baseline is { Version: 1 } && (currentIndexHash == baseline.IndexHash || currentIndexHash == baseline.PendingIndexHash) && !string.IsNullOrEmpty(baseline.BuildId))
            return baseline.BuildId;
        return (IsEpic ? "epic-" : "ggpk-") + currentIndexHash[..16];
    }
    private string LocalBuildPrefix => IsEpic ? "epic-" : "ggpk-";
    private string GameVersion() {
        string version = Program.GameVersion(game);
        return version == "unverified" ? "unknown" : version;
    }
    private static T? Read<T>(string file) where T : class {
        if (!File.Exists(file)) return null;
        RequireOrdinaryPath(file);
        try { return JsonSerializer.Deserialize<T>(ReadBytesShared(file, 1024 * 1024), Json) ?? throw new JsonException(); }
        catch (JsonException) { throw new UserError("本机汉化事务记录损坏，请保留诊断并修复"); }
    }
    private static void DurableWrite(string destination, ReadOnlySpan<byte> bytes) {
        Directory.CreateDirectory(Path.GetDirectoryName(destination)!); RequireOrdinaryPath(destination);
        var temporary = destination + ".next-" + Guid.NewGuid().ToString("N");
        using (var stream = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None, 65536, FileOptions.WriteThrough)) {
            stream.Write(bytes); stream.Flush(true);
        }
        File.Move(temporary, destination, true);
    }
    private static void Save<T>(string file, T value) => DurableWrite(file, JsonSerializer.SerializeToUtf8Bytes(value, Json));
    private string Stored(string relative) {
        if (Path.IsPathRooted(relative)) throw new UserError("汉化备份路径无效");
        var full = Path.GetFullPath(Path.Combine(storage, relative));
        if (!Within(storage, full)) throw new UserError("汉化备份路径越界");
        RequireOrdinaryPath(full); return full;
    }
    private bool ValidBaseline(Baseline? baseline, string build) => baseline is { Version: 1 } && baseline.BuildId == build &&
        Regex.IsMatch(baseline.IndexHash, "^[a-f0-9]{64}$") && File.Exists(Stored(baseline.IndexFile)) && Hash(Stored(baseline.IndexFile)) == baseline.IndexHash;
    public string BaselineIndexPath {
        get {
            var snapshot = Inspect(); var baseline = Read<Baseline>(baselineFile);
            if (!snapshot.Baseline.Ready || !ValidBaseline(baseline, snapshot.BuildId)) throw new UserError("缺少当前版本的可靠原版基线");
            return Stored(baseline!.IndexFile);
        }
    }

    public Snapshot Inspect() {
        var baseline = Read<Baseline>(baselineFile); var active = Read<Active>(activeFile);
        string build, hash;
        if (IsStandalone) {
            ValidateStandalone();
            if (UsesGgpk) {
                byte[] indexBytes = GgpkArchive.ReadIndexBytes(ggpkPath, validateBundleIndex: false);
                hash = Program.Hash(indexBytes);
            } else {
                hash = Hash(index);
            }
            build = LocalBuildId(hash, baseline, active);
        } else if (IsEpic) {
            ValidateEpic();
            if (UsesGgpk) {
                byte[] indexBytes = GgpkArchive.ReadIndexBytes(ggpkPath, validateBundleIndex: false);
                hash = Program.Hash(indexBytes);
            } else {
                hash = Hash(index);
            }
            build = LocalBuildId(hash, baseline, active);
        } else {
            build = Value(Manifest(), "buildid");
            hash = Hash(index);
        }
        bool applied = active is { Version: 1, Mode: "simplified" or "traditional" } && active.BuildId == build && active.OutputHash == hash;
        bool ready = ValidBaseline(baseline, build) && (hash == baseline!.IndexHash || applied || hash == baseline.PendingIndexHash);
        bool externalRestored = (IsStandalone || IsEpic) && !applied && ValidBaseline(baseline, build) && hash == baseline!.IndexHash &&
            active is { Version: 1 } && (active.ClientKind == null || active.ClientKind == ClientKind) && active.BuildId == baseline.BuildId;
        string? revertCode = externalRestored ? (IsEpic ? EpicExternalRestoreCode : StandaloneExternalRestoreCode) : null;
        string? revertMessage = externalRestored ? (IsEpic ? EpicExternalRestoreMessage : StandaloneExternalRestoreMessage) : null;
        return new(build, GameVersion(), hash, new(ready, ready ? "" : "应用汉化时将自动检查并备份游戏资源"),
            applied, applied ? active!.ReleaseId : null, File.Exists(journalFile), applied ? active!.Mode : null, ClientKind,
            externalRestored, revertCode, revertMessage);
    }

    /// <summary>
    /// Cryptographically verifies whether an externally written PoEHelper/ generation inside Content.ggpk
    /// (such as a verified prototype installation) matches our local verified baseline + signed dictionary byte-for-byte.
    /// Strictly read-only on Content.ggpk and production_Config.ini; never takes over unknown or third-party patches.
    /// </summary>
    public ReconcileOutcome TryReconcileStandalonePrototype(JsonArray? candidateEntries, string? candidateReleaseId, bool persist = true) {
        if (!IsStandalone || !UsesGgpk) return new(false, false, "not_standalone", Inspect());
        ValidateStandalone();
        if (File.Exists(journalFile)) return new(false, false, "journal_pending", Inspect());
        var baseline = Read<Baseline>(baselineFile);
        if (baseline == null || !ValidBaseline(baseline, baseline.BuildId)) {
            return new(false, false, "missing_baseline", Inspect());
        }
        byte[] currentIndexBytes = GgpkArchive.ReadIndexBytes(ggpkPath, validateBundleIndex: true);
        string currentHash = Program.Hash(currentIndexBytes);
        var existingActive = Read<Active>(activeFile);
        if (existingActive is { Version: 1, Mode: "simplified" or "traditional" } &&
            existingActive.BuildId == baseline.BuildId &&
            existingActive.OutputHash == currentHash) {
            return new(false, true, "already_active", Inspect());
        }
        if (currentHash == baseline.IndexHash) {
            return new(false, false, "pristine_index", Inspect());
        }

        string baselineIndexPath = Stored(baseline.IndexFile);
        byte[] baselineIndexBytes = NativeBundleValidation.ReadIndex(baselineIndexPath);
        var proto = ManagedPatchIndex.InspectStandalonePrototype(currentIndexBytes, baselineIndexBytes);
        if (!proto.Eligible || string.IsNullOrEmpty(proto.Generation)) {
            return new(false, false, proto.Reason, Inspect());
        }

        var modesToCheck = new List<(string Mode, string ReleaseId, JsonArray Entries)>();
        bool hasValidRelease = !string.IsNullOrWhiteSpace(candidateReleaseId) &&
            Regex.IsMatch(candidateReleaseId, @"^[A-Za-z0-9._-]{1,120}$", RegexOptions.CultureInvariant);
        if (candidateEntries != null && candidateEntries.Count > 0 && hasValidRelease) {
            modesToCheck.Add(("simplified", candidateReleaseId!, candidateEntries));
        }
        if (proto.ManagedFileHashes.Count == 1) {
            modesToCheck.Add(("traditional", hasValidRelease ? candidateReleaseId! : "native-tw", new JsonArray()));
        }
        if (modesToCheck.Count == 0) {
            return new(false, false, "no_verifiable_candidate", Inspect());
        }

        foreach (var (mode, releaseId, entries) in modesToCheck) {
            Dictionary<string, byte[]> expectedOutputs;
            object counts;
            var expectedHashes = new HashSet<ulong>();
            var originalHashes = new Dictionary<string, string>(StringComparer.Ordinal);
            using (var baselineIndex = Program.Open(game, paths: false, indexPath: baselineIndexPath)) {
                expectedOutputs = new ResourceEngine().Build(baselineIndex, entries, out counts);
                var originals = new List<LibBundle3.Records.FileRecord>(expectedOutputs.Count);
                bool missingBase = false;
                foreach (var resourcePath in expectedOutputs.Keys) {
                    if (!baselineIndex.TryGetFile(resourcePath, out var baseFile)) {
                        missingBase = true;
                        break;
                    }
                    expectedHashes.Add(baseFile.PathHash);
                    originals.Add(baseFile);
                }
                if (missingBase || !expectedHashes.SetEquals(proto.ManagedFileHashes)) {
                    continue;
                }
                if (LibBundle3.Index.Extract(originals, (file, bytes) => {
                    if (bytes == null) return true;
                    originalHashes[file.PathHash.ToString("x16")] = Program.Hash(bytes.Value.Span);
                    return false;
                }) != originals.Count || originalHashes.Count != originals.Count) {
                    continue;
                }
            }

            bool allBytesMatched = true;
            using (var liveIndex = Program.Open(game, paths: false, indexBytes: currentIndexBytes)) {
                foreach (var pair in expectedOutputs) {
                    if (!liveIndex.TryGetFile(pair.Key, out var liveFile) ||
                        !liveFile.Read().Span.SequenceEqual(pair.Value)) {
                        allBytesMatched = false;
                        break;
                    }
                }
            }
            if (!allBytesMatched) continue;

            if (persist) {
                using var guard = Lock();
                PrepareStorage();
                if (File.Exists(journalFile)) return new(false, false, "journal_pending", Inspect());
                byte[] recheckBytes = GgpkArchive.ReadIndexBytes(ggpkPath, validateBundleIndex: false);
                if (Program.Hash(recheckBytes) != currentHash) {
                    return new(false, false, "index_changed_during_verify", Inspect());
                }
                var recorded = Path.Combine("transactions", Guid.NewGuid().ToString("N") + ".applied.index.bin");
                DurableWrite(Stored(recorded), currentIndexBytes);
                var adoptedActive = new Active(
                    1,
                    baseline.BuildId,
                    currentHash,
                    releaseId,
                    proto.Generation,
                    mode,
                    recorded,
                    originalHashes,
                    "standalone",
                    WriterEngine: "libggpk3");
                Save(activeFile, adoptedActive);
                DurableWrite(CoveragePath, JsonSerializer.SerializeToUtf8Bytes(new { indexHash = currentHash, counts }, Json));
                if (baseline.RevertedIndexHash != null || baseline.OrigGgpkLength != null || baseline.OrigBundles2Offset != null || baseline.RootBundles2EntryOffset != null) {
                    Save(baselineFile, baseline with {
                        OrigGgpkLength = null,
                        OrigBundles2Offset = null,
                        RootBundles2EntryOffset = null,
                        RevertedIndexHash = null,
                        RevertedReasonCode = null,
                        RevertedDetectedAt = null
                    });
                }
            }
            return new(true, false, "verified_adopted", Inspect(), counts);
        }

        return new(false, false, "content_mismatch", Inspect());
    }

    public void RequireWritable() {
        if (IsStandalone) {
            ValidateStandalone();
        } else if (IsEpic) {
            ValidateEpic();
        } else {
            var text = Manifest();
            if (Value(text, "StateFlags") != "4" || (Value(text, "UpdateResult") is var result && result.Length > 0 && result != "0"))
                throw new UserError("Steam 正在运行游戏、更新或校验，暂不能替换游戏资源");
            foreach (var stage in new[] { "downloading", "temp" }) if (Directory.Exists(Path.Combine(steamapps!, stage, "238960")))
                throw new UserError("检测到 Steam 更新暂存目录，等待更新完成后再操作");
            foreach (var pair in new[] { ("BytesToDownload", "BytesDownloaded"), ("BytesToStage", "BytesStaged") }) {
                var needed = Value(text, pair.Item1); var finished = Value(text, pair.Item2);
                if (needed.Length > 0 && finished.Length > 0 && needed != finished) throw new UserError("Steam 更新尚未完成，暂不能替换游戏资源");
            }
        }
        bool stopped;
        try { stopped = gameStopped(); } catch { throw new UserError("无法确认游戏进程状态，未替换任何游戏文件"); }
        if (!stopped) throw new UserError(IsStandalone
            ? "请先退出流放之路（及官网更新器/PackCheck），再应用或恢复汉化"
            : "请先退出流放之路，再应用或恢复汉化");
        if (UsesGgpk) GgpkArchive.ProbeExclusiveAccess(ggpkPath);
        RequireOrdinaryPath(cacheRoot); RequireOrdinaryPath(storage); RequireOrdinaryPath(config);
    }
    private FileStream Lock() {
        Directory.CreateDirectory(cacheRoot); RequireOrdinaryPath(cacheRoot);
        try { return new FileStream(Path.Combine(cacheRoot, "transaction.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None); }
        catch (IOException) { throw new UserError("已有游戏汉化事务运行，请等待完成"); }
    }
    private void PrepareStorage() {
        var scoped = ScopedRoot(game, cacheRoot);
        var owner = LegacyOwner(game, cacheRoot, legacyGameDirectory, verifyIndex: !Directory.Exists(scoped));
        if (owner != null && !File.Exists(InstallationFile(cacheRoot)))
            Save(InstallationFile(cacheRoot), new Installation(owner, config));
        storage = owner != null && SamePath(owner, game) && !Directory.Exists(scoped) ? cacheRoot : scoped;
        var installation = Read<Installation>(InstallationFile(storage));
        if (installation == null) Save(InstallationFile(storage), new Installation(game, config, ClientKind));
        else if (AbsolutePath(installation.GameDirectory) is not { } recorded || !SamePath(recorded, game))
            throw new UserError("汉化事务的安装目录不匹配");
    }

    private IEnumerable<Baseline> OtherManagedLanguageBaselines() {
        var installations = Path.Combine(cacheRoot, "installations");
        IEnumerable<string> roots = new[] { cacheRoot };
        if (Directory.Exists(installations)) {
            RequireOrdinaryPath(installations);
            roots = roots.Concat(Directory.EnumerateDirectories(installations));
        }
        foreach (var root in roots) {
            if (SamePath(root, storage)) continue;
            var installation = Read<Installation>(InstallationFile(root));
            if (AbsolutePath(installation?.ConfigPath) is not { } otherConfig || !SamePath(config, otherConfig) ||
                AbsolutePath(installation?.GameDirectory) is not { } otherGame) continue;
            var active = Read<Active>(Path.Combine(root, "transaction-active.json"));
            if (active is not { Version: 1 }) continue;
            var baseline = Read<Baseline>(Path.Combine(root, "baseline.json"));
            if (baseline is not { Version: 1 } || baseline.BuildId != active.BuildId) continue;
            string otherIndex = Path.Combine(otherGame, "Bundles2", "_.index.bin");
            if (File.Exists(otherIndex)) {
                RequireOrdinaryPath(otherIndex);
                if (Hash(otherIndex) == active.OutputHash || ManagedPatchIndex.ReferencesAnyGeneration(otherIndex, [active.Generation]))
                    yield return baseline;
                continue;
            }
            string otherGgpk = Path.Combine(otherGame, "Content.ggpk");
            if (File.Exists(otherGgpk)) {
                bool matchedOther = false;
                try {
                    byte[] otherIndexBytes = GgpkArchive.ReadIndexBytes(otherGgpk, validateBundleIndex: false);
                    matchedOther = Program.Hash(otherIndexBytes) == active.OutputHash || ManagedPatchIndex.ReferencesAnyGeneration(otherIndexBytes, [active.Generation]);
                } catch { /* An inaccessible or broken sibling installation does not block this one. */ }
                if (matchedOther) yield return baseline;
            }
        }
    }
    private static bool AreGameProcessesStopped(string gameDirectory) {
        string fullGameDir = FullDirectory(gameDirectory);
        foreach (var process in Process.GetProcesses()) {
            using (process) {
                string name = process.ProcessName;
                if (name.StartsWith("PathOfExile", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(name, "PackCheck", StringComparison.OrdinalIgnoreCase)) return false;
                if (string.Equals(name, "Client", StringComparison.OrdinalIgnoreCase)) {
                    try {
                        string? exePath = process.MainModule?.FileName;
                        if (!string.IsNullOrEmpty(exePath) && Path.GetDirectoryName(exePath) is { } procDir && SamePath(procDir, fullGameDir))
                            return false;
                    } catch { /* Unreadable elevated unrelated Client.exe is still guarded by exclusive Content.ggpk lock probe. */ }
                }
            }
        }
        return true;
    }
    internal bool HasOtherActiveManagedInstallations() => OtherManagedLanguageBaselines().Any();

    private static string DecodeConfigBytes(byte[] bytes) {
        if (bytes.Length == 0) return "";
        if (bytes.Length >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE) return Encoding.Unicode.GetString(bytes, 2, bytes.Length - 2);
        if (bytes.Length >= 2 && bytes[0] == 0xFE && bytes[1] == 0xFF) return Encoding.BigEndianUnicode.GetString(bytes, 2, bytes.Length - 2);
        if (bytes.Length >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF) return Encoding.UTF8.GetString(bytes, 3, bytes.Length - 3);
        return Encoding.UTF8.GetString(bytes);
    }

    private static string NormalizeConfigLanguageValue(string raw) {
        string trimmed = raw.Trim();
        if (trimmed.Length == 0) return "missing";
        if (string.Equals(trimmed, "en", StringComparison.OrdinalIgnoreCase)) return "en";
        if (string.Equals(trimmed, "fr", StringComparison.OrdinalIgnoreCase)) return "fr";
        if (string.Equals(trimmed, "zh-tw", StringComparison.OrdinalIgnoreCase)) return "zh-TW";
        if (string.Equals(trimmed, "zh-cn", StringComparison.OrdinalIgnoreCase)) return "zh-CN";
        return trimmed;
    }

    internal static string InspectConfigLanguage(string? configPath) {
        if (string.IsNullOrWhiteSpace(configPath)) return "missing";
        try {
            string full = Path.GetFullPath(configPath);
            if (!File.Exists(full)) return "missing";
            RequireOrdinaryPath(full);
            byte[] bytes = ReadBytesShared(full, 256 * 1024);
            string text = DecodeConfigBytes(bytes);
            var matches = Regex.Matches(text, @"^[ \t]*language[ \t]*=[ \t]*([^\r\n]*)", RegexOptions.Multiline | RegexOptions.CultureInvariant | RegexOptions.IgnoreCase);
            if (matches.Count > 1) return "duplicate";
            if (matches.Count == 0) return "missing";
            return NormalizeConfigLanguageValue(matches[0].Groups[1].Value);
        } catch {
            return "missing";
        }
    }

    internal string ReadConfigLanguage() => InspectConfigLanguage(config);

    private string? Language() {
        if (!File.Exists(config)) return null;
        var matches = Regex.Matches(File.ReadAllText(config), @"^[ \t]*language[ \t]*=[ \t]*([^\r\n]*)", RegexOptions.Multiline | RegexOptions.CultureInvariant | RegexOptions.IgnoreCase);
        if (matches.Count > 1) throw new UserError("游戏配置存在重复语言项，请修复后重试");
        return matches.Count == 1 ? matches[0].Groups[1].Value.Trim() : null;
    }
    private void SetLanguage(string? language) {
        RequireOrdinaryPath(config);
        var text = File.Exists(config) ? DecodeConfigBytes(ReadBytesShared(config, 256 * 1024)) : "";
        var regex = new Regex(@"^[ \t]*language[ \t]*=[^\r\n]*(?:\r?\n)?", RegexOptions.Multiline | RegexOptions.CultureInvariant | RegexOptions.IgnoreCase);
        if (regex.Matches(text).Count > 1) throw new UserError("游戏配置存在重复语言项，请修复后重试");
        if (regex.IsMatch(text)) text = regex.Replace(text, language == null ? "" : "language=" + language + "\r\n", 1);
        else if (language != null) {
            var section = Regex.Match(text, @"^\[LANGUAGE\][^\r\n]*(?:\r?\n|$)", RegexOptions.Multiline | RegexOptions.CultureInvariant | RegexOptions.IgnoreCase);
            text = section.Success ? text.Insert(section.Index + section.Length, (section.Value.EndsWith('\n') ? "" : "\r\n") + "language=" + language + "\r\n")
                : text.TrimEnd('\r', '\n') + (text.Length > 0 ? "\r\n" : "") + "[LANGUAGE]\r\nlanguage=" + language + "\r\n";
        }
        DurableWrite(config, new UTF8Encoding(false).GetBytes(text));
    }

    private void SetLanguageNormalized(string language, out bool collapsedDuplicates) {
        RequireOrdinaryPath(config);
        var text = File.Exists(config) ? DecodeConfigBytes(ReadBytesShared(config, 256 * 1024)) : "";
        var regex = new Regex(@"^[ \t]*language[ \t]*=[^\r\n]*(?:\r?\n)?", RegexOptions.Multiline | RegexOptions.CultureInvariant | RegexOptions.IgnoreCase);
        var matches = regex.Matches(text);
        collapsedDuplicates = matches.Count > 1;
        if (matches.Count >= 1) {
            bool replacedFirst = false;
            text = regex.Replace(text, _ => {
                if (!replacedFirst) {
                    replacedFirst = true;
                    return "language=" + language + "\r\n";
                }
                return "";
            });
        } else {
            var section = Regex.Match(text, @"^\[LANGUAGE\][^\r\n]*(?:\r?\n|$)", RegexOptions.Multiline | RegexOptions.CultureInvariant | RegexOptions.IgnoreCase);
            text = section.Success
                ? text.Insert(section.Index + section.Length, (section.Value.EndsWith('\n') ? "" : "\r\n") + "language=" + language + "\r\n")
                : (text.Length > 0 ? text.TrimEnd('\r', '\n') + "\r\n" : "") + "[LANGUAGE]\r\nlanguage=" + language + "\r\n";
        }
        DurableWrite(config, new UTF8Encoding(false).GetBytes(text));
    }

    public Snapshot EstablishBaseline() {
        using var guard = Lock(); RequireWritable(); PrepareStorage();
        return EstablishBaselineInternal();
    }
    private string RepairHint => IsStandalone
        ? "运行游戏目录内的 PackCheck.exe 修复后重试"
        : IsEpic
            ? "在 Epic Games Launcher 中验证游戏文件完整性，再切换语言"
            : "使用 Steam 验证游戏文件完整性，再切换语言";

    private Snapshot EstablishBaselineInternal() {
        RequireWritable();
        if (File.Exists(journalFile)) throw new UserError("存在未完成汉化事务，请先恢复事务");
        var snapshot = Inspect(); if (snapshot.Baseline.Ready) return snapshot;
        var previousBaseline = Read<Baseline>(baselineFile); var previousActive = Read<Active>(activeFile);
        if (previousBaseline?.BuildId == snapshot.BuildId)
            throw new UserError("游戏索引或应用前备份已发生外部变化，未覆盖原备份；请恢复修改或修复游戏文件后重试");
        byte[] currentIndexBytes;
        if (UsesGgpk) {
            currentIndexBytes = GgpkArchive.ReadIndexBytes(ggpkPath, validateBundleIndex: true);
        } else {
            currentIndexBytes = NativeBundleValidation.ReadIndex(index);
        }
        byte[] baselineBytes;
        if (ManagedPatchIndex.HasManagedReferences(currentIndexBytes)) {
            if (previousBaseline == null || previousActive == null || previousActive.BuildId != previousBaseline.BuildId ||
                !ValidBaseline(previousBaseline, previousBaseline.BuildId) ||
                (previousActive.OriginalHashes == null && snapshot.IndexHash != previousActive.OutputHash))
                throw new UserError($"旧汉化补丁缺少可靠恢复依据，请先{RepairHint}");
            string? recordedPath = previousActive.IndexFile == null ? null : Stored(previousActive.IndexFile);
            byte[] recordedBytes;
            if (recordedPath != null) {
                if (!File.Exists(recordedPath) || Hash(recordedPath) != previousActive.OutputHash)
                    throw new UserError($"旧汉化补丁记录缺失或损坏，请先{RepairHint}");
                recordedBytes = NativeBundleValidation.ReadIndex(recordedPath);
            } else {
                if (snapshot.IndexHash != previousActive.OutputHash)
                    throw new UserError($"旧汉化补丁记录缺失或损坏，请先{RepairHint}");
                recordedBytes = currentIndexBytes;
            }
            Func<string, Stream> openBundle = UsesGgpk
                ? relative => GgpkArchive.OpenBundleStream(ggpkPath, relative)
                : relative => NativeBundleValidation.OpenRead(NativeBundleValidation.Resolve(Path.Combine(game, "Bundles2"), relative));
            baselineBytes = ManagedPatchIndex.RebaseBytes(
                game,
                currentIndexBytes,
                NativeBundleValidation.ReadIndex(Stored(previousBaseline.IndexFile)),
                recordedBytes,
                previousActive.Generation,
                previousActive.OriginalHashes,
                openBundle,
                Stored(previousBaseline.IndexFile));
        } else {
            baselineBytes = currentIndexBytes;
        }
        string baselineHash = Program.Hash(baselineBytes);
        string effectiveBuildId = IsStandalone || IsEpic ? LocalBuildPrefix + baselineHash[..16] : snapshot.BuildId;
        var relative = Path.Combine("baselines", effectiveBuildId, baselineHash + ".index.bin");
        DurableWrite(Stored(relative), baselineBytes);
        RequireWritable();
        if (UsesGgpk) {
            byte[] verifyBytes = GgpkArchive.ReadIndexBytes(ggpkPath, validateBundleIndex: false);
            if (Program.Hash(verifyBytes) != snapshot.IndexHash || Hash(Stored(relative)) != baselineHash)
                throw new UserError("建立备份时游戏版本或索引发生变化，未建立备份");
        } else if ((IsSteam && Value(Manifest(), "buildid") != snapshot.BuildId) || Hash(index) != snapshot.IndexHash || Hash(Stored(relative)) != baselineHash) {
            throw new UserError("建立备份时游戏版本或索引发生变化，未建立备份");
        }
        var originalLanguage = Language();
        if (string.Equals(originalLanguage, "fr", StringComparison.OrdinalIgnoreCase)) {
            if (previousActive != null && previousBaseline != null && !string.Equals(previousBaseline.OriginalLanguage, "fr", StringComparison.OrdinalIgnoreCase))
                originalLanguage = previousBaseline.OriginalLanguage;
            else if (OtherManagedLanguageBaselines().FirstOrDefault(other => !string.Equals(other.OriginalLanguage, "fr", StringComparison.OrdinalIgnoreCase)) is { } other)
                originalLanguage = other.OriginalLanguage;
            else
                originalLanguage = "en";
        }
        bool isPristineNow = baselineHash == snapshot.IndexHash;
        // Keep legacy metadata fields readable; automatic checks do not claim a Steam log verification.
        Save(baselineFile, new Baseline(
            1, effectiveBuildId, snapshot.GameVersion, baselineHash, relative, DateTime.UtcNow, "", originalLanguage,
            isPristineNow ? null : snapshot.IndexHash,
            ClientKind));
        if (File.Exists(activeFile)) File.Delete(activeFile);
        return Inspect();
    }

    public Snapshot EnsureAppliedLanguage(string releaseId, string mode = "simplified") {
        ValidateMode(mode);
        using var guard = Lock(); RequireWritable(); PrepareStorage();
        if (File.Exists(journalFile)) throw new UserError("存在未完成汉化事务，请先恢复事务");
        var snapshot = Inspect();
        if (!snapshot.Baseline.Ready || !snapshot.Applied || snapshot.ReleaseId != releaseId || snapshot.Mode != mode)
            throw new UserError("已应用汉化状态发生变化，请重新扫描后再试");
        // Only one atomic config replacement is needed; keep the original-language baseline intact.
        if (Language() != "fr") SetLanguage("fr");
        return Inspect();
    }

    private static void AtomicIndex(string source, string destination, string expectedCurrentHash) {
        if (Hash(destination) != expectedCurrentHash) throw new UserError("游戏索引已变化，未执行替换");
        var temporary = destination + ".poehelper-next";
        if (File.Exists(temporary)) throw new UserError("存在未完成的索引暂存文件，请先恢复事务");
        using (var input = File.OpenRead(source)) using (var output = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None, 65536, FileOptions.WriteThrough)) {
            input.CopyTo(output); output.Flush(true);
        }
        if (Hash(destination) != expectedCurrentHash) { File.Delete(temporary); throw new UserError("Steam 在提交前更改了索引，未执行替换"); }
        File.Replace(temporary, destination, null);
    }

    private static IEnumerable<string> CandidateFiles(string root) {
        var pending = new Stack<string>(); pending.Push(root);
        while (pending.TryPop(out var directory)) foreach (var child in Directory.EnumerateFileSystemEntries(directory)) {
            RequireOrdinaryPath(child);
            if (Directory.Exists(child)) pending.Push(child); else yield return child;
        }
    }

    public Snapshot Commit(string candidateIndexPath, string candidateBundleRoot, string releaseId, string generation, string mode = "simplified", Dictionary<string, string>? originalHashes = null, IReadOnlyDictionary<string, byte[]>? expectedOutputs = null) {
        ValidateMode(mode);
        using var guard = Lock(); RequireWritable(); PrepareStorage();
        var staging = StagingRoot; var candidate = Path.GetFullPath(candidateIndexPath); var bundles = Path.GetFullPath(candidateBundleRoot);
        if (!Within(staging, candidate) || !Within(staging, bundles) || !File.Exists(candidate) || !Directory.Exists(bundles)) throw new UserError("补丁候选不属于受管暂存目录");
        if (!Regex.IsMatch(generation, @"^[A-Za-z0-9_-]{1,80}$") || !Regex.IsMatch(releaseId, @"^[A-Za-z0-9._-]{1,120}$")) throw new UserError("补丁版本或事务标识无效");
        RequireOrdinaryPath(candidate); RequireOrdinaryPath(bundles);
        if (File.Exists(journalFile)) throw new UserError("存在未完成汉化事务，请先恢复事务");
        var snapshot = Inspect(); if (!snapshot.Baseline.Ready) throw new UserError("缺少当前游戏版本的有效应用前备份，未替换游戏文件");
        var baseline = Read<Baseline>(baselineFile)!;
        var allFiles = CandidateFiles(bundles).ToArray();
        if (allFiles.Length == 0 || allFiles.Any(file => !file.EndsWith(".bundle.bin", StringComparison.OrdinalIgnoreCase))) throw new UserError("补丁候选包含无效资源文件");
        long required = new FileInfo(candidate).Length + (UsesGgpk ? 32 * 1024 * 1024 : new FileInfo(index).Length);
        foreach (var file in allFiles) { RequireOrdinaryPath(file); required = checked(required + new FileInfo(file).Length); }
        string driveTarget = UsesGgpk ? ggpkPath : index;
        long availableFreeSpace;
        try {
            availableFreeSpace = new DriveInfo(Path.GetPathRoot(driveTarget)!).AvailableFreeSpace;
        } catch (Exception error) when (error is ArgumentException or DriveNotFoundException or IOException or UnauthorizedAccessException) {
            throw new UserError("无法读取游戏所在磁盘可用空间（可能是网络共享盘或特殊虚拟卷），无法安全替换游戏文件", "unsupported_volume");
        }
        if (availableFreeSpace < required + 8 * 1024 * 1024) throw new UserError("游戏所在磁盘空间不足，未替换任何文件", "disk_full");

        var outputHash = Hash(candidate);
        var previousActive = Read<Active>(activeFile);
        if (UsesGgpk) {
            return CommitStandalone(snapshot, baseline, previousActive, candidate, bundles, allFiles, releaseId, generation, mode, outputHash, originalHashes, expectedOutputs);
        }

        var destination = Path.Combine(game, "Bundles2", "PoEHelper", generation);
        if (Directory.Exists(destination)) throw new UserError("补丁事务标识已存在，请重新生成候选");
        RequireOrdinaryPath(destination);
        var before = Path.Combine("transactions", Guid.NewGuid().ToString("N") + ".index.bin");
        DurableWrite(Stored(before), File.ReadAllBytes(index));
        var recorded = Path.Combine("transactions", Guid.NewGuid().ToString("N") + ".applied.index.bin");
        DurableWrite(Stored(recorded), File.ReadAllBytes(candidate));
        var after = new Active(1, snapshot.BuildId, outputHash, releaseId, generation, mode, recorded, originalHashes, ClientKind);
        var journal = new Journal(1, "apply", snapshot.BuildId, snapshot.IndexHash, outputHash, before, Language(), generation, previousActive, after, ClientKind);
        Save(journalFile, journal);
        try {
            Directory.CreateDirectory(destination);
            foreach (var file in allFiles) {
                var relative = Path.GetRelativePath(bundles, file); var target = Path.GetFullPath(Path.Combine(destination, relative));
                if (!Within(destination, target)) throw new UserError("补丁候选路径越界");
                DurableWrite(target, File.ReadAllBytes(file));
                if (Hash(file) != Hash(target)) throw new UserError("补丁资源复制校验失败");
            }
            RequireWritable();
            if ((IsSteam && Value(Manifest(), "buildid") != snapshot.BuildId) || Hash(index) != snapshot.IndexHash || Hash(candidate) != outputHash) throw new UserError("生成补丁期间游戏资源发生变化，未提交索引");
            AtomicIndex(candidate, index, snapshot.IndexHash);
            SetLanguage("fr"); Save(activeFile, after); File.Delete(journalFile);
            return Inspect();
        } catch { RecoverInternal(); throw; }
    }

    private static string[] CollectUnreferencedGenerationsToRemove(byte[] beforeIndexBytes, byte[] targetIndexBytes, params string?[] extraGenerations) {
        var candidates = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var gen in extraGenerations) {
            if (!string.IsNullOrWhiteSpace(gen)) candidates.Add(gen);
        }
        foreach (var gen in ManagedPatchIndex.ExtractManagedGenerations(beforeIndexBytes)) {
            candidates.Add(gen);
        }
        return candidates
            .Where(gen => !ManagedPatchIndex.ReferencesAnyGeneration(targetIndexBytes, [gen]))
            .ToArray();
    }

    private Snapshot CommitStandalone(
        Snapshot snapshot, Baseline baseline, Active? previousActive,
        string candidate, string bundles, string[] allFiles,
        string releaseId, string generation, string mode, string outputHash,
        Dictionary<string, string>? originalHashes,
        IReadOnlyDictionary<string, byte[]>? expectedOutputs = null) {
        byte[] beforeIndexBytes = GgpkArchive.ReadIndexBytes(ggpkPath, validateBundleIndex: false);
        if (Program.Hash(beforeIndexBytes) != snapshot.IndexHash) throw new UserError("生成补丁期间 Content.ggpk 索引发生变化，未提交索引");
        byte[] candidateBytes = File.ReadAllBytes(candidate);
        if (Program.Hash(candidateBytes) != outputHash) throw new UserError("补丁候选在提交前发生变化，未提交索引");
        var bundlePayloads = allFiles.Select(file => (
            RelativeUnderGen: Path.GetRelativePath(bundles, file).Replace('\\', '/'),
            Bytes: File.ReadAllBytes(file)
        )).ToArray();

        var before = Path.Combine("transactions", Guid.NewGuid().ToString("N") + ".index.bin");
        DurableWrite(Stored(before), beforeIndexBytes);
        var recorded = Path.Combine("transactions", Guid.NewGuid().ToString("N") + ".applied.index.bin");
        DurableWrite(Stored(recorded), candidateBytes);
        // Only treat previousActive as live before-state if its outputHash matches current Content.ggpk.
        Active? liveBeforeActive = previousActive is { Version: 1 } && previousActive.OutputHash == snapshot.IndexHash ? previousActive : null;
        var previousGenerationsToRemove = CollectUnreferencedGenerationsToRemove(
            beforeIndexBytes,
            candidateBytes,
            liveBeforeActive?.Generation);
        var finalActive = new Active(
            1, snapshot.BuildId, outputHash, releaseId, generation, mode, recorded, originalHashes,
            ClientKind, WriterEngine: "libggpk3");
        var journal = new Journal(
            1, "apply", snapshot.BuildId, snapshot.IndexHash, outputHash, before, Language(), generation, liveBeforeActive, finalActive,
            ClientKind, WriterEngine: "libggpk3");
        Save(journalFile, journal);
        try {
            RequireWritable();
            GgpkArchive.ApplyPatch(
                ggpkPath,
                snapshot.IndexHash,
                generation,
                bundlePayloads,
                candidateBytes,
                previousGenerationsToRemove: previousGenerationsToRemove);
            GgpkArchive.VerifyBundledReadback(ggpkPath, outputHash, expectedOutputs);
            SetLanguage("fr");
            Save(activeFile, finalActive);
            if (baseline.RevertedIndexHash != null || baseline.OrigGgpkLength != null || baseline.OrigBundles2Offset != null || baseline.RootBundles2EntryOffset != null) {
                Save(baselineFile, baseline with {
                    OrigGgpkLength = null,
                    OrigBundles2Offset = null,
                    RootBundles2EntryOffset = null,
                    RevertedIndexHash = null,
                    RevertedReasonCode = null,
                    RevertedDetectedAt = null
                });
            }
            File.Delete(journalFile);
            return Inspect();
        } catch {
            try { RecoverInternal(); } catch { /* Keep journal on disk and rethrow the primary error. */ }
            throw;
        }
    }

    public Snapshot Restore() {
        using var guard = Lock(); RequireWritable(); PrepareStorage();
        if (File.Exists(journalFile)) RecoverInternal();
        var snapshot = Inspect(); var baseline = Read<Baseline>(baselineFile);
        if (baseline?.BuildId != snapshot.BuildId) {
            snapshot = EstablishBaselineInternal();
            baseline = Read<Baseline>(baselineFile);
        }
        if (!ValidBaseline(baseline, snapshot.BuildId))
            throw new UserError(IsStandalone
                ? "备份与当前官网客户端版本不同，禁止恢复旧版完整索引"
                : IsEpic
                    ? "备份与当前 Epic 客户端版本不同，禁止恢复旧版完整索引"
                    : "备份与当前 Steam 版本不同，禁止恢复旧版完整索引");
        if (!snapshot.Baseline.Ready) throw new UserError("游戏索引与受管状态不一致，禁止覆盖第三方修改");
        if (!snapshot.Applied && snapshot.IndexHash == baseline!.IndexHash) {
            // Steam/Epic validation, standalone official repair, or PackCheck may already have restored the index;
            // undo our remaining language setting safely without touching Content.ggpk or unmanaged data.
            if ((IsStandalone || IsEpic) && (baseline.RevertedIndexHash != null || baseline.OrigGgpkLength != null || baseline.OrigBundles2Offset != null || baseline.RootBundles2EntryOffset != null)) {
                Save(baselineFile, baseline with {
                    OrigGgpkLength = null,
                    OrigBundles2Offset = null,
                    RootBundles2EntryOffset = null,
                    RevertedIndexHash = null,
                    RevertedReasonCode = null,
                    RevertedDetectedAt = null
                });
            }
            if (Language() == "fr" && !OtherManagedLanguageBaselines().Any()) SetLanguage(baseline.OriginalLanguage);
            if (File.Exists(activeFile)) File.Delete(activeFile);
            return Inspect();
        }
        if (UsesGgpk) {
            return RestoreStandalone(snapshot, baseline!);
        }
        var before = Path.Combine("transactions", Guid.NewGuid().ToString("N") + ".index.bin");
        DurableWrite(Stored(before), File.ReadAllBytes(index));
        Save(journalFile, new Journal(1, "restore", snapshot.BuildId, snapshot.IndexHash, baseline!.IndexHash, before, Language(), null, Read<Active>(activeFile), null, ClientKind));
        try {
            RequireWritable();
            if (IsSteam && Value(Manifest(), "buildid") != snapshot.BuildId) throw new UserError("Steam 版本已变化，未恢复旧版索引");
            if (!IsSteam && Hash(index) != snapshot.IndexHash) throw new UserError("Epic 游戏资源索引已变化，未恢复旧版索引");
            AtomicIndex(Stored(baseline.IndexFile), index, snapshot.IndexHash);
            if (!OtherManagedLanguageBaselines().Any()) SetLanguage(baseline.OriginalLanguage);
            File.Delete(activeFile); File.Delete(journalFile);
            return Inspect();
        } catch { RecoverInternal(); throw; }
    }

    private Snapshot RestoreStandalone(Snapshot snapshot, Baseline baseline) {
        var active = Read<Active>(activeFile);
        byte[] beforeIndexBytes = GgpkArchive.ReadIndexBytes(ggpkPath, validateBundleIndex: false);
        if (Program.Hash(beforeIndexBytes) != snapshot.IndexHash) throw new UserError("恢复前 Content.ggpk 索引发生变化，未执行恢复");
        byte[] baselineBytes = File.ReadAllBytes(Stored(baseline.IndexFile));
        if (Program.Hash(baselineBytes) != baseline.IndexHash) throw new UserError("原版备份校验失败，未执行恢复");

        var before = Path.Combine("transactions", Guid.NewGuid().ToString("N") + ".index.bin");
        DurableWrite(Stored(before), beforeIndexBytes);
        Save(journalFile, new Journal(
            1, "restore", snapshot.BuildId, snapshot.IndexHash, baseline.IndexHash, before, Language(), active?.Generation, active, null,
            ClientKind, WriterEngine: "libggpk3"));
        try {
            RequireWritable();
            var generationsToRemove = CollectUnreferencedGenerationsToRemove(
                beforeIndexBytes,
                baselineBytes,
                active?.Generation);
            GgpkArchive.RestoreIndex(ggpkPath, snapshot.IndexHash, baselineBytes, generationsToRemove);
            GgpkArchive.VerifyBundledReadback(ggpkPath, baseline.IndexHash);
            if (!OtherManagedLanguageBaselines().Any()) SetLanguage(baseline.OriginalLanguage);
            if (File.Exists(activeFile)) File.Delete(activeFile);
            File.Delete(journalFile);
            return Inspect();
        } catch {
            try { RecoverInternal(); } catch { /* Keep journal on disk and rethrow the primary error. */ }
            throw;
        }
    }

    public void RequireResetWritable() {
        bool stopped;
        try { stopped = gameStopped(); }
        catch { throw new UserError("无法确认游戏进程状态，未修改任何配置或游戏文件", "process_probe_failed"); }
        if (!stopped) throw new UserError(IsStandalone
            ? "请先完全关闭游戏（及官网更新器/PackCheck），否则游戏退出时会把旧语言写回配置文件"
            : "请先完全关闭游戏，否则游戏退出时会把旧语言写回配置文件", "game_running");
        if (IsStandalone || IsEpic) {
            if (IsStandalone) ValidateStandalone(); else ValidateEpic();
            if (UsesGgpk) GgpkArchive.ProbeExclusiveAccess(ggpkPath);
        } else {
            var text = Manifest();
            if (Value(text, "StateFlags") != "4" || (Value(text, "UpdateResult") is var result && result.Length > 0 && result != "0"))
                throw new UserError("Steam 正在运行游戏、更新或校验，请等待完成后再重置", "steam_busy");
            foreach (var stage in new[] { "downloading", "temp" }) if (Directory.Exists(Path.Combine(steamapps!, stage, "238960")))
                throw new UserError("检测到 Steam 更新暂存目录，请等待更新完成后再重置", "steam_busy");
            foreach (var pair in new[] { ("BytesToDownload", "BytesDownloaded"), ("BytesToStage", "BytesStaged") }) {
                var needed = Value(text, pair.Item1); var finished = Value(text, pair.Item2);
                if (needed.Length > 0 && finished.Length > 0 && needed != finished)
                    throw new UserError("Steam 更新尚未完成，请等待完成后再重置", "steam_busy");
            }
        }
        RequireOrdinaryPath(cacheRoot); RequireOrdinaryPath(storage); RequireOrdinaryPath(config);
    }

    private void RestoreManagedIndexForReset(Snapshot snapshot, Baseline baseline, string previousConfigLanguage) {
        if (UsesGgpk) {
            var active = Read<Active>(activeFile);
            byte[] beforeIndexBytes = GgpkArchive.ReadIndexBytes(ggpkPath, validateBundleIndex: false);
            if (Program.Hash(beforeIndexBytes) != snapshot.IndexHash) throw new UserError("恢复前 Content.ggpk 索引发生变化，未执行恢复");
            byte[] baselineBytes = File.ReadAllBytes(Stored(baseline.IndexFile));
            if (Program.Hash(baselineBytes) != baseline.IndexHash) throw new UserError("原版备份校验失败，未执行恢复");
            var before = Path.Combine("transactions", Guid.NewGuid().ToString("N") + ".index.bin");
            DurableWrite(Stored(before), beforeIndexBytes);
            Save(journalFile, new Journal(
                1, "restore", snapshot.BuildId, snapshot.IndexHash, baseline.IndexHash, before, previousConfigLanguage, active?.Generation, active, null,
                ClientKind, WriterEngine: "libggpk3"));
            try {
                RequireResetWritable();
                var generationsToRemove = CollectUnreferencedGenerationsToRemove(beforeIndexBytes, baselineBytes, active?.Generation);
                GgpkArchive.RestoreIndex(ggpkPath, snapshot.IndexHash, baselineBytes, generationsToRemove);
                GgpkArchive.VerifyBundledReadback(ggpkPath, baseline.IndexHash);
                if (File.Exists(activeFile)) File.Delete(activeFile);
                File.Delete(journalFile);
            } catch {
                try { RecoverInternal(); } catch { /* Keep journal on disk and rethrow the primary error. */ }
                throw;
            }
            return;
        }
        var beforeLoose = Path.Combine("transactions", Guid.NewGuid().ToString("N") + ".index.bin");
        DurableWrite(Stored(beforeLoose), File.ReadAllBytes(index));
        Save(journalFile, new Journal(1, "restore", snapshot.BuildId, snapshot.IndexHash, baseline.IndexHash, beforeLoose, previousConfigLanguage, null, Read<Active>(activeFile), null, ClientKind));
        try {
            RequireResetWritable();
            if (IsSteam && Value(Manifest(), "buildid") != snapshot.BuildId) throw new UserError("Steam 版本已变化，未恢复旧版索引");
            if (!IsSteam && Hash(index) != snapshot.IndexHash) throw new UserError("Epic 游戏资源索引已变化，未恢复旧版索引");
            AtomicIndex(Stored(baseline.IndexFile), index, snapshot.IndexHash);
            if (File.Exists(activeFile)) File.Delete(activeFile);
            File.Delete(journalFile);
        } catch { RecoverInternal(); throw; }
    }

    private bool ArchiveLocalStateFiles() {
        string[] candidates = [activeFile, baselineFile, CoveragePath, journalFile];
        var existing = candidates.Where(File.Exists).ToArray();
        if (existing.Length == 0) return false;
        string archiveDir = Path.Combine(storage, "reset-archive", DateTime.UtcNow.ToString("yyyyMMddHHmmss") + "-" + Guid.NewGuid().ToString("N")[..8]);
        Directory.CreateDirectory(archiveDir);
        RequireOrdinaryPath(archiveDir);
        foreach (string file in existing) {
            RequireOrdinaryPath(file);
            string target = Path.Combine(archiveDir, Path.GetFileName(file));
            File.Move(file, target, overwrite: true);
        }
        return true;
    }

    public ResetOutcome ResetToEnglish() {
        using var guard = Lock();
        RequireResetWritable();
        PrepareStorage();

        string previousConfigLanguage = ReadConfigLanguage();
        bool sharedConfigAffected = OtherManagedLanguageBaselines().Any();
        bool restoredManagedPatch = false;

        if (File.Exists(journalFile)) {
            bool hasPoEHelperInCurrent = false;
            try {
                byte[] idxBytes = UsesGgpk
                    ? GgpkArchive.ReadIndexBytes(ggpkPath, validateBundleIndex: false)
                    : NativeBundleValidation.ReadIndex(index);
                hasPoEHelperInCurrent = ManagedPatchIndex.HasPoEHelperReferences(idxBytes);
            } catch { /* 损坏容器不强行回放旧事务 */ }
            if (hasPoEHelperInCurrent) {
                RecoverInternal();
                restoredManagedPatch = true;
            } else {
                try { RecoverInternal(); }
                catch (UserError) { /* 第三方修改或外部变更时绝不覆写游戏文件，稍后归档旧事务记录 */ }
            }
        }

        Snapshot? snapshot = null;
        Baseline? baseline = null;
        try {
            snapshot = Inspect();
            baseline = Read<Baseline>(baselineFile);
        } catch (UserError) {
            // 本地事务记录损坏时不修改游戏资源，仍允许重置语言配置并归档损坏记录。
        }

        if (snapshot != null && baseline != null && ValidBaseline(baseline, snapshot.BuildId) &&
            snapshot.Baseline.Ready && (snapshot.Applied || snapshot.IndexHash != baseline.IndexHash)) {
            bool hasThirdParty = false;
            try {
                byte[] currentIndexBytes = UsesGgpk
                    ? GgpkArchive.ReadIndexBytes(ggpkPath, validateBundleIndex: false)
                    : NativeBundleValidation.ReadIndex(index);
                hasThirdParty = ManagedPatchIndex.HasThirdPartyPatchReferences(currentIndexBytes);
            } catch {
                hasThirdParty = true;
            }
            if (!hasThirdParty) {
                RestoreManagedIndexForReset(snapshot, baseline, previousConfigLanguage);
                restoredManagedPatch = true;
            }
        }

        SetLanguageNormalized("en", out bool collapsedDuplicates);
        bool archivedLocalState = ArchiveLocalStateFiles();
        return new ResetOutcome(
            restoredManagedPatch,
            previousConfigLanguage,
            ReadConfigLanguage(),
            collapsedDuplicates,
            sharedConfigAffected,
            archivedLocalState);
    }

    public Snapshot Recover() { using var guard = Lock(); RequireWritable(); PrepareStorage(); RecoverInternal(); return Inspect(); }
    private void RecoverInternal() {
        var journal = Read<Journal>(journalFile); if (journal == null) return;
        RequireWritable();
        if (journal.Version != 1) throw new UserError("本机汉化事务记录损坏，请保留诊断并修复");
        if (UsesGgpk) {
            RecoverStandaloneInternal(journal);
            return;
        }
        var current = Hash(index);
        string build;
        if (IsSteam) {
            build = Value(Manifest(), "buildid");
        } else if (current == journal.BeforeHash || current == journal.AfterHash) {
            // Epic pseudo build IDs are derived from the official baseline index; keep the journal's build for pending rollback.
            build = journal.BuildId;
        } else {
            build = LocalBuildId(current, Read<Baseline>(baselineFile), Read<Active>(activeFile));
        }
        if (journal.BuildId != build) {
            RetireVerifiedJournal(journal, build, current);
            return;
        }
        var before = Stored(journal.BeforeIndex);
        if (!File.Exists(before) || Hash(before) != journal.BeforeHash) throw new UserError("事务备份损坏，未覆盖游戏资源");
        if (current != journal.BeforeHash && current != journal.AfterHash) {
            RetireVerifiedJournal(journal, build, current);
            return;
        }
        var temporary = index + ".poehelper-next";
        if (File.Exists(temporary)) { RequireOrdinaryPath(temporary); File.Delete(temporary); }
        if (current == journal.AfterHash) AtomicIndex(before, index, current);
        SetLanguage(journal.BeforeLanguage);
        if (journal.BeforeActive != null) Save(activeFile, journal.BeforeActive); else if (File.Exists(activeFile)) File.Delete(activeFile);
        // An interrupted generation is no longer referenced; leave it for explicit managed cache cleanup.
        File.Delete(journalFile);
    }

    private void RecoverStandaloneInternal(Journal journal) {
        byte[] currentBytes = GgpkArchive.ReadIndexBytes(ggpkPath, validateBundleIndex: false);
        string currentHash = Program.Hash(currentBytes);
        var baseline = Read<Baseline>(baselineFile);

        // Case 1: Interrupted before _.index.bin was replaced (pre-commit).
        if (currentHash == journal.BeforeHash) {
            if (journal.Operation == "apply" &&
                !string.IsNullOrEmpty(journal.Generation) &&
                !string.Equals(journal.Generation, journal.BeforeActive?.Generation, StringComparison.OrdinalIgnoreCase) &&
                GgpkArchive.HasManagedGeneration(ggpkPath, journal.Generation)) {
                GgpkArchive.RemoveUnreferencedGeneration(ggpkPath, currentHash, journal.Generation);
            }
            SetLanguage(journal.BeforeLanguage);
            if (journal.BeforeActive != null) Save(activeFile, journal.BeforeActive); else if (File.Exists(activeFile)) File.Delete(activeFile);
            File.Delete(journalFile);
            return;
        }

        // Case 2: Interrupted after _.index.bin was updated to journal.AfterHash (post-commit).
        if (currentHash == journal.AfterHash) {
            byte[]? verifiedBeforeBytes = null;
            string[] beforeManagedGenerations = Array.Empty<string>();
            try {
                string beforeCandidatePath = Stored(journal.BeforeIndex);
                if (File.Exists(beforeCandidatePath) && Hash(beforeCandidatePath) == journal.BeforeHash) {
                    verifiedBeforeBytes = File.ReadAllBytes(beforeCandidatePath);
                    beforeManagedGenerations = ManagedPatchIndex.ExtractManagedGenerations(verifiedBeforeBytes);
                }
            } catch { /* Handled below when beforeBytes is required for pre-state rollback. */ }

            if (journal.Operation == "restore") {
                var restoreCleanupGens = new HashSet<string>(beforeManagedGenerations, StringComparer.OrdinalIgnoreCase);
                if (!string.IsNullOrWhiteSpace(journal.BeforeActive?.Generation)) restoreCleanupGens.Add(journal.BeforeActive.Generation);
                foreach (string oldGen in restoreCleanupGens) {
                    if (!ManagedPatchIndex.ReferencesAnyGeneration(currentBytes, [oldGen]) &&
                        GgpkArchive.HasManagedGeneration(ggpkPath, oldGen)) {
                        GgpkArchive.RemoveUnreferencedGeneration(ggpkPath, currentHash, oldGen);
                    }
                }
                if (baseline != null && !OtherManagedLanguageBaselines().Any()) SetLanguage(baseline.OriginalLanguage);
                if (File.Exists(activeFile)) File.Delete(activeFile);
                File.Delete(journalFile);
                return;
            }
            bool allBeforeGenerationsPresent = beforeManagedGenerations.All(gen => GgpkArchive.HasManagedGeneration(ggpkPath, gen));
            bool canRestoreBefore = allBeforeGenerationsPresent && (journal.BeforeActive == null ||
                (!string.IsNullOrEmpty(journal.BeforeActive.Generation) && GgpkArchive.HasManagedGeneration(ggpkPath, journal.BeforeActive.Generation)));
            if (canRestoreBefore) {
                if (verifiedBeforeBytes == null) {
                    throw new UserError("事务备份损坏，未覆盖游戏资源");
                }
                var toRemove = journal.Generation != null &&
                    !string.Equals(journal.Generation, journal.BeforeActive?.Generation, StringComparison.OrdinalIgnoreCase) &&
                    !ManagedPatchIndex.ReferencesAnyGeneration(verifiedBeforeBytes, [journal.Generation])
                    ? new[] { journal.Generation }
                    : Array.Empty<string>();
                GgpkArchive.RestoreIndex(ggpkPath, currentHash, verifiedBeforeBytes, toRemove);
                SetLanguage(journal.BeforeLanguage);
                if (journal.BeforeActive != null) Save(activeFile, journal.BeforeActive); else if (File.Exists(activeFile)) File.Delete(activeFile);
                File.Delete(journalFile);
                return;
            }
            // Mode-switch or post-rebase rollback when the prior generation was already removed after commit: roll back cleanly to pristine baseline.
            if (baseline == null || !ValidBaseline(baseline, journal.BuildId)) {
                throw new UserError($"原始基线缺失或损坏，无法回滚未完成事务；请{RepairHint}");
            }
            byte[] baselineBytes = File.ReadAllBytes(Stored(baseline.IndexFile));
            var gens = new[] { journal.Generation, journal.BeforeActive?.Generation }
                .Concat(beforeManagedGenerations)
                .Where(g => !string.IsNullOrEmpty(g))
                .Cast<string>()
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToArray();
            GgpkArchive.RestoreIndex(ggpkPath, currentHash, baselineBytes, gens);
            if (!OtherManagedLanguageBaselines().Any()) SetLanguage(baseline.OriginalLanguage);
            if (File.Exists(activeFile)) File.Delete(activeFile);
            File.Delete(journalFile);
            return;
        }

        // Case 3: External modification (official launcher update or PackCheck repair) occurred while journal was pending.
        RetireVerifiedJournal(journal, LocalBuildId(currentHash, baseline, Read<Active>(activeFile)), currentHash, currentBytes);
    }

    private void RetireVerifiedJournal(Journal journal, string build, string current, byte[]? currentIndexBytes = null) {
        // Steam, Epic verification or the standalone patcher/PackCheck can replace the patched index while a transaction is pending.
        // Keep the journal and its backups as evidence, and never replay its old index.
        var baseline = Read<Baseline>(baselineFile);
        bool hasManaged = currentIndexBytes != null
            ? ManagedPatchIndex.HasManagedReferences(currentIndexBytes)
            : ManagedPatchIndex.HasManagedReferences(game, index);
        if (!ValidBaseline(baseline, journal.BuildId) ||
            (journal.BuildId == build && current != baseline!.IndexHash) ||
            hasManaged)
            throw new UserError(IsStandalone
                ? "当前 Content.ggpk 索引仍含受管补丁或无法核实旧事务，请先运行游戏目录内的 PackCheck.exe 修复"
                : IsEpic
                    ? "当前游戏索引仍含受管补丁或无法核实旧事务，请先在 Epic Games Launcher 中验证游戏文件完整性后重试"
                    : "当前游戏索引仍含受管补丁或无法核实旧事务，请先使用 Steam 验证游戏文件完整性");
        var archived = Path.Combine(storage, "transactions", "interrupted-" + Guid.NewGuid().ToString("N") + ".json");
        Directory.CreateDirectory(Path.GetDirectoryName(archived)!);
        RequireOrdinaryPath(archived);
        RequireWritable();
        if (UsesGgpk) {
            byte[] verifyBytes = GgpkArchive.ReadIndexBytes(ggpkPath, validateBundleIndex: false);
            if (Program.Hash(verifyBytes) != current)
                throw new UserError("Content.ggpk 索引已变化，请等待更新完成后重试");
        } else if ((IsSteam && Value(Manifest(), "buildid") != build) || Hash(index) != current) {
            throw new UserError(IsEpic ? "Epic 版本或索引已变化，请等待更新完成后重试" : "Steam 版本或索引已变化，请等待更新完成后重试");
        }
        if (!UsesGgpk) {
            var temporary = index + ".poehelper-next";
            if (File.Exists(temporary)) { RequireOrdinaryPath(temporary); File.Delete(temporary); }
        }
        if (Language() == "fr" && !OtherManagedLanguageBaselines().Any()) SetLanguage(baseline!.OriginalLanguage);
        if (File.Exists(activeFile)) File.Delete(activeFile);
        File.Move(journalFile, archived);
    }

    public static object SelfTest(string directory) {
        var root = Path.Combine(Path.GetFullPath(directory), "transaction-fixture-" + Guid.NewGuid().ToString("N"));
        try {
        var game = Path.Combine(root, "library", "steamapps", "common", "Path of Exile");
        var store = Path.Combine(root, "cache"); var ini = Path.Combine(root, "Documents", "My Games", "Path of Exile", "production_Config.ini");
        Directory.CreateDirectory(Path.Combine(game, "Bundles2")); Directory.CreateDirectory(Path.GetDirectoryName(ini)!);
        var acf = Path.Combine(root, "library", "steamapps", "appmanifest_238960.acf");
        File.WriteAllText(acf, "\"AppState\" { \"appid\" \"238960\" \"installdir\" \"Path of Exile\" \"buildid\" \"123\" \"StateFlags\" \"4\" }");
        File.WriteAllBytes(Path.Combine(game, "PathOfExileSteam.exe"), []);
        var targetIndex = Path.Combine(game, "Bundles2", "_.index.bin");
        var original = FixtureIndex(); File.WriteAllBytes(targetIndex, original);
        File.WriteAllText(ini, "[LANGUAGE]\r\nlanguage=en\r\nchat_language=en\r\n[OTHER]\r\nkeep=true\r\n");
        var tx = new GameTransaction(game, store, ini, () => true);
        if (!tx.EstablishBaseline().Baseline.Ready) throw new InvalidDataException("Automatic baseline without Steam logs failed");
        var savedBaseline = File.ReadAllBytes(tx.baselineFile);
        File.WriteAllBytes(targetIndex, FixtureIndex("external"));
        bool blocked = false; try { tx.EstablishBaseline(); } catch (UserError) { blocked = true; }
        if (!blocked || !savedBaseline.AsSpan().SequenceEqual(File.ReadAllBytes(tx.baselineFile))) throw new InvalidDataException("External index change overwrote original backup");
        File.WriteAllBytes(targetIndex, original);
        var originalBackup = tx.BaselineIndexPath;
        File.WriteAllText(originalBackup, "damaged backup");
        blocked = false; try { tx.EstablishBaseline(); } catch (UserError) { blocked = true; }
        if (!blocked || File.ReadAllText(originalBackup) != "damaged backup") throw new InvalidDataException("Corrupt backup silently replaced");
        File.WriteAllBytes(originalBackup, original);
        var corruptStore = Path.Combine(root, "corrupt-cache");
        File.WriteAllText(targetIndex, "invalid index");
        var corrupt = new GameTransaction(game, corruptStore, ini, () => true);
        blocked = false; try { corrupt.EstablishBaseline(); } catch (InvalidDataException) { blocked = true; }
        if (!blocked || File.Exists(corrupt.baselineFile)) throw new InvalidDataException("Invalid index accepted as automatic baseline");
        File.WriteAllBytes(targetIndex, FixtureIndex("PoEHelper/orphan/0"));
        var orphaned = new GameTransaction(game, Path.Combine(root, "orphan-cache"), ini, () => true);
        if (!orphaned.EstablishBaseline().Baseline.Ready) throw new InvalidDataException("Unused patch bundle rejected as an active patch");
        File.WriteAllBytes(targetIndex, original);
        var stage = Path.Combine(tx.StagingRoot, "g1"); Directory.CreateDirectory(stage);
        var candidate = Path.Combine(stage, "candidate.index.bin"); File.WriteAllText(candidate, "patched");
        var bundle = Path.Combine(stage, "bundles"); Directory.CreateDirectory(bundle); File.WriteAllText(Path.Combine(bundle, "0.bundle.bin"), "bundle");
        tx.Commit(candidate, bundle, "fixture-v1", "fixture1");
        if (!tx.Inspect().Applied || !File.ReadAllText(ini).Contains("language=fr")) throw new InvalidDataException("Commit not visible");
        tx.Restore();
        if (!File.ReadAllBytes(targetIndex).AsSpan().SequenceEqual(original) || !File.ReadAllText(ini).Contains("language=en") || !File.ReadAllText(ini).Contains("keep=true")) throw new InvalidDataException("Restore failed");
        tx.Commit(candidate, bundle, "fixture-v1", "fixture2");
        File.WriteAllText(acf, File.ReadAllText(acf).Replace("\"123\"", "\"124\""));
        blocked = false; try { tx.Restore(); } catch (Exception error) when (error is UserError or InvalidDataException) { blocked = true; }
        if (!blocked || File.ReadAllText(targetIndex) != "patched") throw new InvalidDataException("Cross-version restore accepted");
        File.WriteAllText(acf, File.ReadAllText(acf).Replace("\"124\"", "\"123\""));
        var baseline = Read<Baseline>(tx.baselineFile)!;
        tx.SaveTestInterruptedApply(baseline);
        tx.Recover();
        if (!File.ReadAllBytes(targetIndex).AsSpan().SequenceEqual(original) || tx.Inspect().Applied || tx.Inspect().RecoveryNeeded) throw new InvalidDataException("Crash rollback failed");
        File.WriteAllText(ini, "[LANGUAGE]");
        tx.Commit(candidate, bundle, "fixture-v1", "fixture3");
        if (!File.ReadAllText(ini).Contains("[LANGUAGE]\r\nlanguage=fr")) throw new InvalidDataException("Missing config newline");
        File.WriteAllBytes(targetIndex, original); // Steam validation restored our index outside the helper.
        tx.Restore();
        if (tx.Inspect().Applied || !File.ReadAllText(ini).Contains("language=en")) throw new InvalidDataException("Steam-restored index left managed language active");
        File.WriteAllText(ini, "[LANGUAGE]\nlanguage=en\nlanguage=ko-KR\n");
        blocked = false; try { tx.Commit(candidate, bundle, "fixture-v1", "fixture4"); } catch (UserError) { blocked = true; }
        if (!blocked || !File.ReadAllBytes(targetIndex).AsSpan().SequenceEqual(original) || tx.Inspect().RecoveryNeeded) throw new InvalidDataException("Duplicate language keys accepted");
        File.WriteAllText(ini, "[LANGUAGE]\nlanguage=en\n");
        foreach (var probe in new Func<bool>[] { () => false, () => throw new IOException("unknown process state") }) {
            var gated = new GameTransaction(game, store, ini, probe);
            blocked = false; try { gated.RequireWritable(); } catch (UserError) { blocked = true; }
            if (!blocked) throw new InvalidDataException("Unsafe process state accepted");
        }
        string oldBackup = tx.BaselineIndexPath;
        File.WriteAllText(acf, File.ReadAllText(acf).Replace("\"123\"", "\"125\""));
        File.WriteAllBytes(targetIndex, FixtureIndex("newbuild"));
        if (!tx.EstablishBaseline().Baseline.Ready || !File.ReadAllBytes(oldBackup).AsSpan().SequenceEqual(original)) throw new InvalidDataException("New build did not preserve previous backup");
        Directory.CreateDirectory(Path.Combine(root, "library", "steamapps", "downloading", "238960"));
        blocked = false; try { tx.RequireWritable(); } catch (UserError) { blocked = true; }
        if (!blocked) throw new InvalidDataException("Steam update stage accepted");
        int installationCases = InstallationSelfTest(Path.Combine(root, "installations"));
        int recoveryCases = RecoverySelfTest(Path.Combine(root, "recovery"));
        int standaloneCases = StandaloneGgpkSelfTest(Path.Combine(root, "standalone"));
        int resetCases = ResetToEnglishSelfTest(Path.Combine(root, "reset-to-english"));
        int epicCases = EpicBundles2SelfTest(Path.Combine(root, "epic-bundles2"));
        return new { passed = true, cases = 18 + WorkflowSelfTest(Path.Combine(root, "workflow")) + installationCases + recoveryCases + standaloneCases + resetCases + epicCases,
            installationCases, recoveryCases, standaloneCases, resetCases, epicCases };
        } finally {
            if (Directory.Exists(root) && Within(Path.GetFullPath(directory), root) && Path.GetFileName(root).StartsWith("transaction-fixture-", StringComparison.Ordinal)) {
                if (OperatingSystem.IsWindows()) Microsoft.VisualBasic.FileIO.FileSystem.DeleteDirectory(root, Microsoft.VisualBasic.FileIO.UIOption.OnlyErrorDialogs, Microsoft.VisualBasic.FileIO.RecycleOption.SendToRecycleBin);
                else Directory.Delete(root, true);
            }
        }
    }

    private void SaveTestInterruptedApply(Baseline baseline) {
        var current = Inspect();
        Save(journalFile, new Journal(1, "apply", current.BuildId, baseline.IndexHash, current.IndexHash,
            baseline.IndexFile, "en", "fixture2", null, Read<Active>(activeFile)));
    }

    private static GameTransaction FixtureInstallation(string library, string store, string ini) {
        var steamapps = Path.Combine(library, "steamapps");
        var game = Path.Combine(steamapps, "common", "Path of Exile");
        Directory.CreateDirectory(Path.Combine(game, "Bundles2"));
        Directory.CreateDirectory(Path.GetDirectoryName(ini)!);
        File.WriteAllBytes(Path.Combine(game, "PathOfExileSteam.exe"), []);
        File.WriteAllBytes(Path.Combine(game, "Bundles2", "_.index.bin"), FixtureIndex());
        File.WriteAllText(Path.Combine(steamapps, "appmanifest_238960.acf"),
            "\"AppState\" { \"appid\" \"238960\" \"installdir\" \"Path of Exile\" \"buildid\" \"123\" \"StateFlags\" \"4\" }");
        return new GameTransaction(game, store, ini, () => true);
    }

    private void ApplyFixture(string generation) {
        EstablishBaseline();
        var stage = Path.Combine(StagingRoot, generation);
        var bundles = Path.Combine(stage, "bundles");
        Directory.CreateDirectory(bundles);
        File.WriteAllBytes(Path.Combine(bundles, "fixture.bundle.bin"), FixtureEnvelope([]));
        var candidate = Path.Combine(stage, "candidate.index.bin");
        File.WriteAllBytes(candidate, FixtureIndex("PoEHelper/" + generation + "/fixture", referenced: true));
        if (!Commit(candidate, bundles, "fixture-v1", generation).Applied)
            throw new InvalidDataException("Fixture commit did not apply");
    }

    private static int InstallationSelfTest(string root) {
        var store = Path.Combine(root, "shared-cache");
        var ini = Path.Combine(root, "My Games", "Path of Exile", "production_Config.ini");
        var a = FixtureInstallation(Path.Combine(root, "library-a"), store, ini);
        var b = FixtureInstallation(Path.Combine(root, "library-b"), store, ini);
        File.WriteAllText(ini, "[LANGUAGE]\r\nlanguage=en\r\n");
        a.ApplyFixture("a");
        b.ApplyFixture("b");
        if (a.storage == b.storage || !a.Inspect().Applied || !b.Inspect().Applied)
            throw new InvalidDataException("Same-Build installations overwrote each other's transactions");
        a.Restore();
        if (a.Inspect().Applied || !b.Inspect().Applied || b.Language() != "fr")
            throw new InvalidDataException("Restoring one installation disrupted the other");
        b.Restore();
        if (b.Inspect().Applied || b.Language() != "en")
            throw new InvalidDataException("The last restore did not recover the shared original language");

        var legacyStore = Path.Combine(root, "legacy-cache");
        var legacy = FixtureInstallation(Path.Combine(root, "legacy-library"), legacyStore, ini);
        var second = FixtureInstallation(Path.Combine(root, "other-library"), legacyStore, ini);
        string original = Path.Combine("baselines", "123", "original.index.bin");
        DurableWrite(Path.Combine(legacyStore, original), File.ReadAllBytes(legacy.index));
        Save(Path.Combine(legacyStore, "baseline.json"), new Baseline(1, "123", "unknown", Hash(legacy.index), original, DateTime.UtcNow, "", "en"));
        File.WriteAllBytes(legacy.index, FixtureIndex("PoEHelper/legacy/fixture", referenced: true));
        Save(Path.Combine(legacyStore, "transaction-active.json"), new Active(1, "123", Hash(legacy.index), "fixture-old", "legacy"));
        File.WriteAllText(ini, "[LANGUAGE]\r\nlanguage=fr\r\n");
        legacy = new GameTransaction(legacy.game, legacyStore, ini, () => true, second.game);
        if (!legacy.Inspect().Applied) throw new InvalidDataException("Legacy patch evidence did not override a conflicting remembered directory");
        legacy.EnsureAppliedLanguage("fixture-old");
        second.ApplyFixture("new-installation");
        legacy.Restore();
        second.Restore();
        if (legacy.storage != legacyStore || second.storage == legacyStore || legacy.Language() != "en")
            throw new InvalidDataException("Legacy transaction was not isolated and restorable");
        return 5;
    }

    private static int RecoverySelfTest(string root) {
        var store = Path.Combine(root, "cache");
        var ini = Path.Combine(root, "My Games", "Path of Exile", "production_Config.ini");
        var tx = FixtureInstallation(root, store, ini);
        File.WriteAllText(ini, "[LANGUAGE]\r\nlanguage=en\r\n");
        tx.ApplyFixture("old");
        tx.SaveTestInterruptedApply(Read<Baseline>(tx.baselineFile)!);
        var previousJournal = File.ReadAllBytes(tx.journalFile);
        var previousIndex = File.ReadAllBytes(tx.index);
        File.WriteAllText(tx.manifest!, File.ReadAllText(tx.manifest!).Replace("\"123\"", "\"124\""));
        bool blocked = false;
        try { tx.Restore(); } catch (UserError) { blocked = true; }
        if (!blocked || !File.ReadAllBytes(tx.index).AsSpan().SequenceEqual(previousIndex) || !File.Exists(tx.journalFile))
            throw new InvalidDataException("Cross-Build pending transaction retired while the old patch was still referenced");
        byte[] cleanIndex = FixtureIndex("new-official");
        File.WriteAllBytes(tx.index, cleanIndex);
        var restored = tx.Restore();
        var archived = Directory.GetFiles(Path.Combine(tx.storage, "transactions"), "interrupted-*.json");
        if (restored.RecoveryNeeded || restored.Applied || restored.BuildId != "124" || !restored.Baseline.Ready ||
            tx.Language() != "en" || !File.ReadAllBytes(tx.index).AsSpan().SequenceEqual(cleanIndex) ||
            archived.Length != 1 || !File.ReadAllBytes(archived[0]).AsSpan().SequenceEqual(previousJournal))
            throw new InvalidDataException("Clean new Build did not archive the stale journal and preserve the current index");
        tx.ApplyFixture("retry");
        if (!tx.Inspect().Applied || tx.Inspect().RecoveryNeeded)
            throw new InvalidDataException("A retired transaction prevented reapplying after Steam verification");
        return 3;
    }

    private static int WorkflowSelfTest(string root) {
        var game = Path.Combine(root, "steamapps", "common", "Path of Exile");
        var store = Path.Combine(root, "cache");
        var ini = Path.Combine(root, "Documents", "My Games", "Path of Exile", "production_Config.ini");
        Directory.CreateDirectory(Path.Combine(game, "Bundles2")); Directory.CreateDirectory(Path.GetDirectoryName(ini)!);
        var manifest = Path.Combine(root, "steamapps", "appmanifest_238960.acf");
        File.WriteAllText(manifest, "\"AppState\" { \"appid\" \"238960\" \"installdir\" \"Path of Exile\" \"buildid\" \"456\" \"StateFlags\" \"4\" }");
        File.WriteAllBytes(Path.Combine(game, "PathOfExileSteam.exe"), []);
        const string originalConfig = "[LANGUAGE]\r\nlanguage=en\r\nchat_language=en\r\n[OTHER]\r\nkeep=true\r\n";
        File.WriteAllText(ini, originalConfig);
        using var language = new MemoryStream();
        using (var writer = new BinaryWriter(language, Encoding.Unicode, true)) {
            writer.Write(3);
            int id = 0;
            foreach (var (name, tag) in new[] { ("English", "en"), ("French", "fr"), ("Traditional Chinese", "zh-TW") }) {
                writer.Write(id++);
                foreach (string text in new[] { name, name, tag, tag }) { writer.Write(Encoding.Unicode.GetBytes(text)); writer.Write((ushort)0); }
                writer.Write(new byte[12]);
            }
        }
        byte[] languageBytes = language.ToArray();
        var resources = new[] { (Path: "data/languages.dat", Bytes: languageBytes),
            (Path: "data/clientstrings.datc64", Bytes: FixtureClientStrings("Spark")),
            (Path: "data/traditional chinese/clientstrings.datc64", Bytes: FixtureClientStrings("電球")),
            (Path: "data/extra.datc64", Bytes: FixtureClientStrings("Nova")) };
        byte[] resourceBytes = resources.SelectMany(resource=>resource.Bytes).ToArray();
        File.WriteAllBytes(Path.Combine(game, "Bundles2", "fixture.bundle.bin"), FixtureEnvelope(resourceBytes));
        using var paths = new MemoryStream();
        using (var writer = new BinaryWriter(paths, Encoding.UTF8, true)) foreach(var resource in resources) { writer.Write(1); writer.Write(Encoding.UTF8.GetBytes(resource.Path)); writer.Write((byte)0); }
        using var body = new MemoryStream();
        using (var writer = new BinaryWriter(body, Encoding.UTF8, true)) {
            writer.Write(1); writer.Write(7); writer.Write(Encoding.UTF8.GetBytes("fixture")); writer.Write(resourceBytes.Length);
            writer.Write(resources.Length); int offset=0;
            foreach(var resource in resources) {
                ulong hash = 0xCBF29CE484222325ul;
                foreach (byte value in Encoding.UTF8.GetBytes(resource.Path)) hash = unchecked((hash ^ value) * 0x100000001B3ul);
                hash = unchecked((((hash ^ '+') * 0x100000001B3ul) ^ '+') * 0x100000001B3ul);
                writer.Write(hash); writer.Write(0); writer.Write(offset); writer.Write(resource.Bytes.Length); offset+=resource.Bytes.Length;
            }
            writer.Write(1); writer.Write(0x07E47507B4A92E53ul); writer.Write(0); writer.Write((int)paths.Length); writer.Write((int)paths.Length);
            writer.Write(FixtureEnvelope(paths.ToArray()));
        }
        var index = Path.Combine(game, "Bundles2", "_.index.bin");
        File.WriteAllBytes(index, FixtureEnvelope(body.ToArray()));
        var tx = new GameTransaction(game, store, ini, () => true);
        var request = new System.Text.Json.Nodes.JsonObject { ["gameDirectory"] = game, ["storageRoot"] = store, ["configPath"] = ini,
            ["manifest"] = new System.Text.Json.Nodes.JsonObject { ["releaseId"] = "workflow-v1" },
            ["entries"] = new System.Text.Json.Nodes.JsonArray(new System.Text.Json.Nodes.JsonObject { ["kind"]="dat",["table"]="clientstrings",["id"]="ModeFixture",["field"]="Text",["en"]="Spark",["cn"]="电球",["sourceHash"]=Program.Hash(Encoding.UTF8.GetBytes("Spark")) }) };
        var simplifiedEntries=request["entries"]!.DeepClone();
        var clientStringsSchema=System.Text.Json.Nodes.JsonNode.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory,"schema.json")))!["tables"]!.AsArray().First(table=>table?["name"]?.GetValue<string>()=="ClientStrings")!.AsObject();
        string DisplayText() { using var current=Program.Open(game); if(!current.TryGetFile("data/traditional chinese/clientstrings.datc64",out var file))throw new InvalidDataException("Fixture text missing");return new DatTable(file.Read().ToArray(),clientStringsSchema,2).ReadText("ModeFixture","Text"); }
        Program.Apply(request, tx);
        var appliedHash = Hash(index);
        var errors = new List<string>();
        if(tx.Inspect().Mode!="simplified" || DisplayText()!="电球") errors.Add("Simplified mode did not apply CN display text");
        var originalBaseline=File.ReadAllBytes(tx.baselineFile);
        var legacyActive=System.Text.Json.Nodes.JsonNode.Parse(File.ReadAllText(tx.activeFile))!.AsObject(); legacyActive.Remove("mode");
        File.WriteAllText(tx.activeFile,legacyActive.ToJsonString(Json));
        if(tx.Inspect().Mode!="simplified") errors.Add("Legacy active record without mode lost simplified compatibility");
        bool exportBlocked=false;
        try { new ResourceEngine().Export(game,null); }
        catch(UserError error) { exportBlocked=error.Message.Contains("应用前备份",StringComparison.Ordinal); }
        if(!exportBlocked) errors.Add("Managed translations were accepted as an original export source");
        using(var originalSource=Program.Open(game,indexPath:tx.BaselineIndexPath)) ResourceEngine.RequireOriginalExportSource(originalSource);
        File.WriteAllText(ini, originalConfig);
        bool blocked = false; try { tx.EnsureAppliedLanguage("other-release"); } catch (UserError) { blocked = true; }
        if (!blocked || File.ReadAllText(ini) != originalConfig) errors.Add("Mismatched release changed the language");
        var running = new GameTransaction(game, store, ini, () => false);
        blocked = false; try { running.EnsureAppliedLanguage("workflow-v1"); } catch (UserError) { blocked = true; }
        if (!blocked || File.ReadAllText(ini) != originalConfig) errors.Add("Repeated apply ignored a running game");
        var repeated = JsonSerializer.SerializeToNode(Program.Apply(request, tx), Json)!;
        if (repeated["unchanged"]?.GetValue<bool>() != true || !File.ReadAllText(ini).Contains("language=fr") || Hash(index) != appliedHash)
            errors.Add("Repeated apply did not restore the managed language without rewriting the index");
        request["mode"]="traditional"; request["entries"]=new System.Text.Json.Nodes.JsonArray(System.Text.Json.Nodes.JsonValue.Create("must not be read"));
        var traditional=JsonSerializer.SerializeToNode(Program.Apply(request,tx),Json)!;
        if(traditional["unchanged"]?.GetValue<bool>()==true || tx.Inspect().Mode!="traditional" || tx.Inspect().ReleaseId!="workflow-v1" || DisplayText()!="電球")
            errors.Add("Same-release switch to traditional reused simplified output or read server entries");
        var traditionalHash=Hash(index); File.WriteAllText(ini,originalConfig);
        var repeatedTraditional=JsonSerializer.SerializeToNode(Program.Apply(request,tx),Json)!;
        if(repeatedTraditional["unchanged"]?.GetValue<bool>()!=true || Hash(index)!=traditionalHash || !File.ReadAllText(ini).Contains("language=fr"))
            errors.Add("Repeated traditional apply rewrote the index or failed to restore language");
        request["mode"]="simplified"; request["entries"]=simplifiedEntries.DeepClone();
        Program.Apply(request,tx);
        if(tx.Inspect().Mode!="simplified" || DisplayText()!="电球") errors.Add("Same-release switch back to simplified reused traditional output");
        foreach(var invalidMode in new System.Text.Json.Nodes.JsonNode?[]{System.Text.Json.Nodes.JsonValue.Create("unknown"),System.Text.Json.Nodes.JsonValue.Create(7),null}) {
            var beforeIndex=Hash(index);var beforeActive=File.ReadAllBytes(tx.activeFile);var beforeLanguage=File.ReadAllText(ini);
            request["mode"]=invalidMode; bool modeBlocked=false;try { Program.Apply(request,tx); } catch(UserError) { modeBlocked=true; }
            if(!modeBlocked || Hash(index)!=beforeIndex || !beforeActive.AsSpan().SequenceEqual(File.ReadAllBytes(tx.activeFile)) || File.ReadAllText(ini)!=beforeLanguage)
                errors.Add("Invalid mode changed game state before rejection");
        }
        request["mode"]="traditional"; request.Remove("manifest");request["entries"]=new System.Text.Json.Nodes.JsonArray();
        Program.Apply(request,tx);
        if(tx.Inspect().Mode!="traditional" || tx.Inspect().ReleaseId!="native-tw" || DisplayText()!="電球")errors.Add("Traditional mode without a server manifest failed");
        if(!originalBaseline.AsSpan().SequenceEqual(File.ReadAllBytes(tx.baselineFile))) errors.Add("Mode switches replaced the original baseline");
        tx.Restore();
        if (File.ReadAllText(ini) != originalConfig || DisplayText()!="電球" || tx.Inspect().Mode!=null) errors.Add("Mode restore overwrote original language or text");
        if (errors.Count > 0) throw new InvalidDataException(string.Join("; ", errors));
        // Steam can advance BuildID while retaining exactly our patched index.
        request["mode"]="simplified"; request["manifest"]=new System.Text.Json.Nodes.JsonObject { ["releaseId"]="workflow-v1" };
        request["entries"]=simplifiedEntries.DeepClone();
        Program.Apply(request,tx);
        var oldApplied=File.ReadAllBytes(index); var oldBackup=tx.BaselineIndexPath;
        // Migrate records created before per-resource source hashes were available.
        var legacy=System.Text.Json.Nodes.JsonNode.Parse(File.ReadAllText(tx.activeFile))!.AsObject();
        legacy.Remove("indexFile"); legacy.Remove("originalHashes"); File.WriteAllText(tx.activeFile,legacy.ToJsonString(Json));
        var unknown=new GameTransaction(game,Path.Combine(root,"unknown-cache"),ini,()=>true);
        bool unknownBlocked=false; try { unknown.EstablishBaseline(); } catch(UserError) { unknownBlocked=true; }
        if(!unknownBlocked || File.Exists(unknown.baselineFile)) throw new InvalidDataException("Unknown patch was accepted as an original baseline");
        File.WriteAllText(manifest,File.ReadAllText(manifest).Replace("\"456\"","\"457\""));
        if(tx.Inspect().Applied) throw new InvalidDataException("Updated build retained an unverified applied status");
        var legacyChanged=resourceBytes.ToArray();
        int legacyText=legacyChanged.AsSpan().IndexOf(Encoding.Unicode.GetBytes("電球"));
        Encoding.Unicode.GetBytes("電珠").CopyTo(legacyChanged,legacyText);
        File.WriteAllBytes(Path.Combine(game,"Bundles2","fixture.bundle.bin"),FixtureEnvelope(legacyChanged));
        var legacyBaseline=File.ReadAllBytes(tx.baselineFile);
        bool legacyBlocked=false; try { tx.EstablishBaseline(); } catch(UserError) { legacyBlocked=true; }
        if(!legacyBlocked || !oldApplied.AsSpan().SequenceEqual(File.ReadAllBytes(index)) || !legacyBaseline.AsSpan().SequenceEqual(File.ReadAllBytes(tx.baselineFile)))
            throw new InvalidDataException("Legacy migration trusted an unchanged index despite changed source bytes");
        File.WriteAllBytes(Path.Combine(game,"Bundles2","fixture.bundle.bin"),FixtureEnvelope(resourceBytes));
        var prepared=tx.EstablishBaseline();
        if(!prepared.Baseline.Ready || !oldApplied.AsSpan().SequenceEqual(File.ReadAllBytes(index)) || !File.Exists(oldBackup))
            throw new InvalidDataException("Cross-build preparation changed the live index or lost the old backup");
        tx=new GameTransaction(game,store,ini,()=>true);
        if(!tx.Inspect().Baseline.Ready || tx.Inspect().Applied) throw new InvalidDataException("Restart after cross-build preparation lost its pending state");
        Program.Apply(request,tx);
        if(tx.Inspect().BuildId!="457" || tx.Inspect().Mode!="simplified" || DisplayText()!="电球")
            throw new InvalidDataException("Cross-build dictionary reuse failed");
        tx.Restore();
        if(DisplayText()!="電球" || File.ReadAllText(ini)!=originalConfig)
            throw new InvalidDataException("Cross-build restore did not use the reconstructed current baseline");
        Program.Apply(request,tx);
        File.WriteAllText(manifest,File.ReadAllText(manifest).Replace("\"457\"","\"458\""));
        var modifiedOfficial=resourceBytes.ToArray();
        int originalText=modifiedOfficial.AsSpan().IndexOf(Encoding.Unicode.GetBytes("電球"));
        Encoding.Unicode.GetBytes("電珠").CopyTo(modifiedOfficial,originalText);
        File.WriteAllBytes(Path.Combine(game,"Bundles2","fixture.bundle.bin"),FixtureEnvelope(modifiedOfficial));
        var beforeFailure=File.ReadAllBytes(index); var beforeBaseline=File.ReadAllBytes(tx.baselineFile);
        bool sourceBlocked=false; try { tx.EstablishBaseline(); } catch(UserError) { sourceBlocked=true; }
        if(!sourceBlocked || !beforeFailure.AsSpan().SequenceEqual(File.ReadAllBytes(index)) || !beforeBaseline.AsSpan().SequenceEqual(File.ReadAllBytes(tx.baselineFile)))
            throw new InvalidDataException("Changed original bundle bypassed cross-build source verification");
        File.WriteAllBytes(Path.Combine(game,"Bundles2","fixture.bundle.bin"),FixtureEnvelope(resourceBytes));
        // Simulate Steam updating an unrelated resource reference while leaving the old patch in place.
        using(var memory=new MemoryStream()) {
            memory.Write(File.ReadAllBytes(index)); memory.Position=0;
            using(var updated=new LibBundle3.Index(memory,true,false,new ReadOnlyFactory(Path.Combine(game,"Bundles2")))) {
                updated.TryGetFile("data/clientstrings.datc64",out var english); updated.TryGetFile("data/extra.datc64",out var alternate);
                english!.Redirect(alternate!.BundleRecord,alternate.Offset,alternate.Size); updated.Save();
            }
            File.WriteAllBytes(index,memory.ToArray());
        }
        Program.Apply(request,tx);
        if(DisplayText()!="電球") throw new InvalidDataException("Changed English source received an incompatible old translation");
        tx.Restore();
        using(var restored=Program.Open(game)) {
            restored.TryGetFile("data/clientstrings.datc64",out var english);
            if(new DatTable(english!.Read().ToArray(),clientStringsSchema,2).ReadText("ModeFixture","Text")!="Nova")
                throw new InvalidDataException("Cross-build rebase overwrote Steam's unrelated resource update");
        }
        Program.Apply(request,tx);
        File.WriteAllText(manifest,File.ReadAllText(manifest).Replace("\"458\"","\"459\""));
        tx.Restore();
        if(tx.Inspect().Applied || !tx.Inspect().Baseline.Ready || DisplayText()!="電球" || File.ReadAllText(ini)!=originalConfig)
            throw new InvalidDataException("Direct restore after a Steam update failed to migrate managed references");
        return 27;
    }

    private static int StandaloneGgpkSelfTest(string root) {
        var game = Path.Combine(root, "POE Standalone");
        var store = Path.Combine(root, "shared-cache");
        var ini = Path.Combine(root, "Documents", "My Games", "Path of Exile", "production_Config.ini");
        Directory.CreateDirectory(game);
        Directory.CreateDirectory(Path.GetDirectoryName(ini)!);
        File.WriteAllBytes(Path.Combine(game, "PathOfExile.exe"), []);
        const string originalConfig = "[LANGUAGE]\r\nlanguage=en\r\nchat_language=en\r\n[OTHER]\r\nkeep=true\r\n";
        File.WriteAllText(ini, originalConfig);

        using var language = new MemoryStream();
        using (var writer = new BinaryWriter(language, Encoding.Unicode, true)) {
            writer.Write(3);
            int id = 0;
            foreach (var (name, tag) in new[] { ("English", "en"), ("French", "fr"), ("Traditional Chinese", "zh-TW") }) {
                writer.Write(id++);
                foreach (string text in new[] { name, name, tag, tag }) { writer.Write(Encoding.Unicode.GetBytes(text)); writer.Write((ushort)0); }
                writer.Write(new byte[12]);
            }
        }
        var resources = new[] {
            (Path: "data/languages.dat", Bytes: language.ToArray()),
            (Path: "data/clientstrings.datc64", Bytes: FixtureClientStrings("Spark")),
            (Path: "data/traditional chinese/clientstrings.datc64", Bytes: FixtureClientStrings("電球")),
            (Path: "data/extra.datc64", Bytes: FixtureClientStrings("Nova"))
        };
        byte[] resourceBytes = resources.SelectMany(r => r.Bytes).ToArray();
        byte[] bundleEnvelope = FixtureEnvelope(resourceBytes);
        using var paths = new MemoryStream();
        using (var writer = new BinaryWriter(paths, Encoding.UTF8, true))
            foreach (var resource in resources) { writer.Write(1); writer.Write(Encoding.UTF8.GetBytes(resource.Path)); writer.Write((byte)0); }
        using var body = new MemoryStream();
        using (var writer = new BinaryWriter(body, Encoding.UTF8, true)) {
            writer.Write(1); writer.Write(7); writer.Write(Encoding.UTF8.GetBytes("fixture")); writer.Write(resourceBytes.Length);
            writer.Write(resources.Length); int offset = 0;
            foreach (var resource in resources) {
                ulong hash = 0xCBF29CE484222325ul;
                foreach (byte value in Encoding.UTF8.GetBytes(resource.Path)) hash = unchecked((hash ^ value) * 0x100000001B3ul);
                hash = unchecked((((hash ^ '+') * 0x100000001B3ul) ^ '+') * 0x100000001B3ul);
                writer.Write(hash); writer.Write(0); writer.Write(offset); writer.Write(resource.Bytes.Length); offset += resource.Bytes.Length;
            }
            writer.Write(1); writer.Write(0x07E47507B4A92E53ul); writer.Write(0); writer.Write((int)paths.Length); writer.Write((int)paths.Length);
            writer.Write(FixtureEnvelope(paths.ToArray()));
        }
        byte[] indexEnvelope = FixtureEnvelope(body.ToArray());
        byte[] originalGgpk = GgpkArchive.BuildSyntheticGgpk(indexEnvelope, [("fixture.bundle.bin", bundleEnvelope)]);
        string ggpkFile = Path.Combine(game, "Content.ggpk");
        File.WriteAllBytes(ggpkFile, originalGgpk);

        var tx = new GameTransaction(game, store, ini, () => true);
        if (tx.ClientKind != "standalone") throw new InvalidDataException("Standalone client was not detected");
        var clientStringsSchema = JsonNode.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "schema.json")))!["tables"]!.AsArray()
            .First(table => table?["name"]?.GetValue<string>() == "ClientStrings")!.AsObject();
        string DisplayText() {
            using var current = Program.Open(game);
            if (!current.TryGetFile("data/traditional chinese/clientstrings.datc64", out var file)) throw new InvalidDataException("Standalone fixture text missing");
            return new DatTable(file.Read().ToArray(), clientStringsSchema, 2).ReadText("ModeFixture", "Text");
        }
        var request = new JsonObject {
            ["gameDirectory"] = game, ["storageRoot"] = store, ["configPath"] = ini,
            ["manifest"] = new JsonObject { ["releaseId"] = "standalone-v1" },
            ["entries"] = new JsonArray(new JsonObject {
                ["kind"] = "dat", ["table"] = "clientstrings", ["id"] = "ModeFixture", ["field"] = "Text",
                ["en"] = "Spark", ["cn"] = "电球", ["sourceHash"] = Program.Hash(Encoding.UTF8.GetBytes("Spark"))
            })
        };
        var simplifiedEntries = request["entries"]!.DeepClone();

        // 1. Apply simplified via LibGGPK3/LibBundledGGPK3 v2.7.5 -> readback CN text, language=fr, ggdh & Root/Bundles2 hashes preserved.
        string pristineIndexHash = Program.Hash(indexEnvelope);
        byte[] origRootHash;
        byte[] origBundles2Hash;
        using (var s = GgpkArchive.OpenReadShared(ggpkFile))
        using (var g = GgpkArchive.OpenGgpk(s)) {
            var (b2, _) = GgpkArchive.LocateBundles2AndIndex(g);
            origRootHash = GgpkArchive.HashToBytes(g.Root.Hash);
            origBundles2Hash = GgpkArchive.HashToBytes(b2.Hash);
        }
        Program.Apply(request, tx);
        var snap1 = tx.Inspect();
        var active1 = Read<Active>(tx.activeFile)!;
        if (!snap1.Applied || snap1.Mode != "simplified" || snap1.ClientKind != "standalone" || DisplayText() != "电球" || tx.Language() != "fr" || active1.WriterEngine != "libggpk3")
            throw new InvalidDataException("Standalone simplified apply via LibGGPK3 failed");
        using (var s = GgpkArchive.OpenReadShared(ggpkFile))
        using (var g = GgpkArchive.OpenGgpk(s)) {
            var (b2, _) = GgpkArchive.LocateBundles2AndIndex(g);
            byte[] curRootHash = GgpkArchive.HashToBytes(g.Root.Hash);
            byte[] curB2Hash = GgpkArchive.HashToBytes(b2.Hash);
            if (!curRootHash.AsSpan().SequenceEqual(origRootHash) || !curB2Hash.AsSpan().SequenceEqual(origBundles2Hash))
                throw new InvalidDataException("LibGGPK3 apply altered Root/Bundles2 hash");
            if (!b2.TryFindNode("ggdh", out _)) throw new InvalidDataException("Standalone apply dropped ggdh");
            if (!b2.TryFindNode($"PoEHelper/{active1.Generation}", out _)) throw new InvalidDataException("Standalone apply missing PoEHelper generation");
        }
        long lengthAfterFirstApply = new FileInfo(ggpkFile).Length;

        // 2. Repeat apply -> unchanged, no rewrite, restores language=fr.
        File.WriteAllText(ini, originalConfig);
        var repeated = JsonSerializer.SerializeToNode(Program.Apply(request, tx), Json)!;
        if (repeated["unchanged"]?.GetValue<bool>() != true || tx.Language() != "fr" || new FileInfo(ggpkFile).Length != lengthAfterFirstApply)
            throw new InvalidDataException("Standalone repeated apply rewrote GGPK or failed to restore fr");

        // 3. Switch to traditional -> TW text, previous simplified generation removed (FREE space reused).
        string prevGen = active1.Generation;
        request["mode"] = "traditional"; request["entries"] = new JsonArray();
        Program.Apply(request, tx);
        var activeTrad = Read<Active>(tx.activeFile)!;
        if (!tx.Inspect().Applied || tx.Inspect().Mode != "traditional" || DisplayText() != "電球")
            throw new InvalidDataException("Standalone switch to traditional failed");
        if (GgpkArchive.HasManagedGeneration(ggpkFile, prevGen) || !GgpkArchive.HasManagedGeneration(ggpkFile, activeTrad.Generation))
            throw new InvalidDataException("Standalone mode switch did not replace previous PoEHelper generation");

        // 4. Restore -> pristine _.index.bin SHA-256, PoEHelper directory removed, ggdh preserved, language=en restored.
        tx.Restore();
        if (tx.Inspect().Applied || Program.Hash(GgpkArchive.ReadIndexBytes(ggpkFile)) != pristineIndexHash || File.ReadAllText(ini) != originalConfig)
            throw new InvalidDataException("Standalone restore did not restore pristine index and original config");
        using (var s = GgpkArchive.OpenReadShared(ggpkFile))
        using (var g = GgpkArchive.OpenGgpk(s)) {
            var (b2, _) = GgpkArchive.LocateBundles2AndIndex(g);
            if (b2["PoEHelper"] != null) throw new InvalidDataException("Standalone restore left PoEHelper directory");
            if (!b2.TryFindNode("ggdh", out _)) throw new InvalidDataException("Standalone restore dropped ggdh");
        }

        // 5. Exclusive lock check blocks RequireWritable when another handle holds Content.ggpk open.
        using (var holder = new FileStream(ggpkFile, FileMode.Open, FileAccess.Read, FileShare.Read)) {
            bool locked = false;
            try { tx.RequireWritable(); } catch (UserError err) when (err.ReasonCode == "ggpk_locked") { locked = true; }
            if (!locked) throw new InvalidDataException("Standalone RequireWritable accepted locked Content.ggpk");
        }

        // 6. Crash recovery A: interrupted AFTER writing new PoEHelper/<gen> bundles BEFORE _.index.bin updated.
        File.WriteAllBytes(ggpkFile, originalGgpk);
        request["mode"] = "simplified"; request["entries"] = simplifiedEntries.DeepClone();
        Program.Apply(request, tx);
        var baseline = Read<Baseline>(tx.baselineFile)!;
        tx.Restore();
        using (var rw = GgpkArchive.OpenReadWriteExclusive(ggpkFile))
        using (var g = GgpkArchive.OpenGgpk(rw)) {
            var (b2, _) = GgpkArchive.LocateBundles2AndIndex(g);
            byte[] orphanBundle = NativeBundleValidation.BuildRawEnvelope([1, 2, 3]);
            b2.FindOrAddFile("PoEHelper/g-crash-pre/0.bundle.bin", out var fr, orphanBundle.Length);
            fr.Write(orphanBundle);
            g.Flush();
            rw.Flush(true);
        }
        Save(tx.journalFile, new Journal(1, "apply", baseline.BuildId, baseline.IndexHash, new string('a', 64), baseline.IndexFile, "en", "g-crash-pre", null, null, "standalone", WriterEngine: "libggpk3"));
        tx.Recover();
        if (tx.Inspect().RecoveryNeeded || Program.Hash(GgpkArchive.ReadIndexBytes(ggpkFile)) != pristineIndexHash || GgpkArchive.HasManagedGeneration(ggpkFile, "g-crash-pre"))
            throw new InvalidDataException("Standalone pre-commit crash recovery failed to clean up orphaned generation");

        // 7. Crash recovery B: interrupted AFTER _.index.bin updated before journal deleted.
        Program.Apply(request, tx);
        var afterApplyActive = Read<Active>(tx.activeFile)!;
        Save(tx.journalFile, new Journal(1, "apply", baseline.BuildId, baseline.IndexHash, afterApplyActive.OutputHash, baseline.IndexFile, "en", afterApplyActive.Generation, null, afterApplyActive, "standalone", WriterEngine: "libggpk3"));
        tx.Recover();
        if (tx.Inspect().Applied || tx.Inspect().RecoveryNeeded || Program.Hash(GgpkArchive.ReadIndexBytes(ggpkFile)) != pristineIndexHash || GgpkArchive.HasManagedGeneration(ggpkFile, afterApplyActive.Generation) || File.ReadAllText(ini) != originalConfig)
            throw new InvalidDataException("Standalone post-commit crash recovery failed to roll back to pristine index");

        // 8. Crash recovery C: mode-switch interrupted AFTER _.index.bin updated AND old generation already removed.
        Program.Apply(request, tx);
        var beforeSwitchActive = Read<Active>(tx.activeFile)!;
        request["mode"] = "traditional"; request["entries"] = new JsonArray();
        Program.Apply(request, tx);
        var afterSwitchActive = Read<Active>(tx.activeFile)!;
        Save(tx.journalFile, new Journal(1, "apply", baseline.BuildId, beforeSwitchActive.OutputHash, afterSwitchActive.OutputHash, beforeSwitchActive.IndexFile!, "fr", afterSwitchActive.Generation, beforeSwitchActive, afterSwitchActive, "standalone", WriterEngine: "libggpk3"));
        tx.Recover();
        if (tx.Inspect().Applied || tx.Inspect().RecoveryNeeded || Program.Hash(GgpkArchive.ReadIndexBytes(ggpkFile)) != pristineIndexHash || GgpkArchive.HasManagedGeneration(ggpkFile, afterSwitchActive.Generation) || File.ReadAllText(ini) != originalConfig)
            throw new InvalidDataException("Standalone mode-switch post-cleanup crash recovery failed to roll back to pristine baseline");

        // 9. External PackCheck / official repair restores pristine _.index.bin while applied ->
        //    Inspect reports ExternalRevertDetected, Restore cleans language without touching GGPK, AND re-apply succeeds cleanly!
        request["mode"] = "simplified"; request["entries"] = simplifiedEntries.DeepClone();
        Program.Apply(request, tx);
        byte[] repairedGgpk = GgpkArchive.BuildSyntheticGgpk(indexEnvelope, [("fixture.bundle.bin", bundleEnvelope)]);
        File.WriteAllBytes(ggpkFile, repairedGgpk);
        var afterRepairSnap = tx.Inspect();
        if (afterRepairSnap.Applied || !afterRepairSnap.ExternalRevertDetected || afterRepairSnap.ExternalRevertCode != StandaloneExternalRestoreCode)
            throw new InvalidDataException("Standalone failed to detect external PackCheck/official repair restore");
        tx.Restore();
        if (File.ReadAllText(ini) != originalConfig || !File.ReadAllBytes(ggpkFile).AsSpan().SequenceEqual(repairedGgpk))
            throw new InvalidDataException("Standalone restore after external repair altered GGPK or failed to restore language");
        // Legacy baseline with stale revertedIndexHash residue must NOT block re-apply with LibGGPK3 and gets cleaned up.
        Save(tx.baselineFile, Read<Baseline>(tx.baselineFile)! with { RevertedIndexHash = pristineIndexHash, RevertedReasonCode = "standalone_integrity_reverted" });
        if (tx.Inspect().ExternalRevertDetected)
            throw new InvalidDataException("Stale legacy revertedIndexHash residue falsely flagged external revert");
        Program.Apply(request, tx);
        if (!tx.Inspect().Applied || DisplayText() != "电球" || Read<Baseline>(tx.baselineFile)!.RevertedIndexHash != null)
            throw new InvalidDataException("Standalone re-apply after external repair / legacy revertedIndexHash residue failed");

        // 10. External official update while pending journal -> retires/archives journal and preserves new official GGPK.
        File.WriteAllBytes(ggpkFile, originalGgpk);
        File.WriteAllText(ini, originalConfig);
        var retireStore = Path.Combine(root, "retire-journal-cache");
        var retireTx = new GameTransaction(game, retireStore, ini, () => true);
        request["storageRoot"] = retireStore;
        Program.Apply(request, retireTx);
        var retireBaseline = Read<Baseline>(retireTx.baselineFile)!;
        var activeForRetire = Read<Active>(retireTx.activeFile)!;
        Save(retireTx.journalFile, new Journal(1, "apply", retireBaseline.BuildId, retireBaseline.IndexHash, activeForRetire.OutputHash, retireBaseline.IndexFile, "en", activeForRetire.Generation, null, activeForRetire, "standalone", WriterEngine: "libggpk3"));
        byte[] newOfficialGgpk = GgpkArchive.BuildSyntheticGgpk(FixtureIndex("official-3-30-1"), [("fixture.bundle.bin", bundleEnvelope)]);
        File.WriteAllBytes(ggpkFile, newOfficialGgpk);
        retireTx.Recover();
        if (retireTx.Inspect().RecoveryNeeded || !File.ReadAllBytes(ggpkFile).AsSpan().SequenceEqual(newOfficialGgpk) || retireTx.Language() != "en")
            throw new InvalidDataException("Standalone failed to retire stale journal after clean official update");

        // 11. Rebase after external update modifies unrelated resource in _.index.bin while keeping PoEHelper/<gen>/.
        File.WriteAllBytes(ggpkFile, originalGgpk);
        var rebaseStore = Path.Combine(root, "rebase-cache-2");
        var rebaseTx2 = new GameTransaction(game, rebaseStore, ini, () => true);
        request["storageRoot"] = rebaseStore;
        Program.Apply(request, rebaseTx2);
        string rebaseFirstGen = Read<Active>(rebaseTx2.activeFile)!.Generation;
        byte[] livePatchedIndex = GgpkArchive.ReadIndexBytes(ggpkFile);
        byte[] liveHybridIndex;
        using (var mem = new MemoryStream()) {
            mem.Write(livePatchedIndex); mem.Position = 0;
            using (var idx = new LibBundle3.Index(mem, true, false, new GgpkReadOnlyBundleFactory(ggpkFile))) {
                idx.TryGetFile("data/clientstrings.datc64", out var en);
                idx.TryGetFile("data/extra.datc64", out var extra);
                en!.Redirect(extra!.BundleRecord, extra.Offset, extra.Size);
                idx.Save();
            }
            liveHybridIndex = mem.ToArray();
        }
        using (var rw = GgpkArchive.OpenReadWriteExclusive(ggpkFile))
        using (var g = GgpkArchive.OpenGgpk(rw)) {
            var (_, idxFile) = GgpkArchive.LocateBundles2AndIndex(g);
            idxFile.Write(liveHybridIndex);
            g.Flush();
            rw.Flush(true);
        }
        if (rebaseTx2.Inspect().Applied) throw new InvalidDataException("Standalone hybrid update retained stale applied status");
        Program.Apply(request, rebaseTx2);
        string rebaseSecondGen = Read<Active>(rebaseTx2.activeFile)!.Generation;
        if (DisplayText() != "電球") throw new InvalidDataException("Standalone changed English source received stale CN translation");
        if (GgpkArchive.HasManagedGeneration(ggpkFile, rebaseFirstGen) || !GgpkArchive.HasManagedGeneration(ggpkFile, rebaseSecondGen))
            throw new InvalidDataException("Standalone rebase re-apply left orphaned pre-rebase PoEHelper generation");
        rebaseTx2.Restore();
        using (var restoredAfterHybrid = Program.Open(game)) {
            restoredAfterHybrid.TryGetFile("data/clientstrings.datc64", out var english);
            if (new DatTable(english!.Read().ToArray(), clientStringsSchema, 2).ReadText("ModeFixture", "Text") != "Nova")
                throw new InvalidDataException("Standalone rebase restore overwrote unrelated official resource update");
        }
        using (var s = GgpkArchive.OpenReadShared(ggpkFile))
        using (var g = GgpkArchive.OpenGgpk(s)) {
            var (b2, _) = GgpkArchive.LocateBundles2AndIndex(g);
            if (b2["PoEHelper"] != null)
                throw new InvalidDataException("Standalone rebase restore left PoEHelper directory");
        }
        // Direct Restore after external update (Rebase -> RestoreStandalone without intermediate Apply) must also reclaim PoEHelper/<gen>.
        File.WriteAllBytes(ggpkFile, originalGgpk);
        File.WriteAllText(ini, originalConfig);
        var directRebaseStore = Path.Combine(root, "rebase-direct-restore-cache");
        var directRebaseTx = new GameTransaction(game, directRebaseStore, ini, () => true);
        request["storageRoot"] = directRebaseStore;
        Program.Apply(request, directRebaseTx);
        string directRebaseGen = Read<Active>(directRebaseTx.activeFile)!.Generation;
        byte[] directLivePatched = GgpkArchive.ReadIndexBytes(ggpkFile);
        byte[] directHybridIndex;
        using (var mem = new MemoryStream()) {
            mem.Write(directLivePatched); mem.Position = 0;
            using (var idx = new LibBundle3.Index(mem, true, false, new GgpkReadOnlyBundleFactory(ggpkFile))) {
                idx.TryGetFile("data/clientstrings.datc64", out var en);
                idx.TryGetFile("data/extra.datc64", out var extra);
                en!.Redirect(extra!.BundleRecord, extra.Offset, extra.Size);
                idx.Save();
            }
            directHybridIndex = mem.ToArray();
        }
        using (var rw = GgpkArchive.OpenReadWriteExclusive(ggpkFile))
        using (var g = GgpkArchive.OpenGgpk(rw)) {
            var (_, idxFile) = GgpkArchive.LocateBundles2AndIndex(g);
            idxFile.Write(directHybridIndex);
            g.Flush();
            rw.Flush(true);
        }
        directRebaseTx.Restore();
        if (directRebaseTx.Inspect().Applied || GgpkArchive.HasManagedGeneration(ggpkFile, directRebaseGen))
            throw new InvalidDataException("Standalone direct restore after rebase left orphaned PoEHelper generation");
        using (var s = GgpkArchive.OpenReadShared(ggpkFile))
        using (var g = GgpkArchive.OpenGgpk(s)) {
            var (b2, _) = GgpkArchive.LocateBundles2AndIndex(g);
            if (b2["PoEHelper"] != null)
                throw new InvalidDataException("Standalone direct restore after rebase left PoEHelper directory");
        }
        using (var restoredDirect = Program.Open(game)) {
            restoredDirect.TryGetFile("data/clientstrings.datc64", out var english);
            if (new DatTable(english!.Read().ToArray(), clientStringsSchema, 2).ReadText("ModeFixture", "Text") != "Nova")
                throw new InvalidDataException("Standalone direct restore after rebase overwrote unrelated official resource update");
        }

        // 12. Prototype cryptographic reconciliation: verified PoEHelper/<gen> with stale legacy transaction-active.json
        //     is safely adopted read-only (no GGPK mutation), prevents redundant overwrite on Apply, and restores cleanly.
        File.WriteAllBytes(ggpkFile, originalGgpk);
        File.WriteAllText(ini, originalConfig);
        var protoStore = Path.Combine(root, "proto-reconcile-cache");
        var protoTx = new GameTransaction(game, protoStore, ini, () => true);
        request["storageRoot"] = protoStore;
        request["mode"] = "simplified";
        request["entries"] = simplifiedEntries.DeepClone();
        Program.Apply(request, protoTx);
        byte[] protoGgpkSnapshot = File.ReadAllBytes(ggpkFile);
        var realProtoActive = Read<Active>(protoTx.activeFile)!;
        // Overwrite transaction-active.json with stale legacy outputHash/generation/tailManaged (simulating user's Dec 21 residue).
        Save(protoTx.activeFile, new Active(1, realProtoActive.BuildId, new string('0', 64), "standalone-v1", "g-stale-old-writer", "simplified", null, null, "standalone", TailManaged: true));
        if (protoTx.Inspect().Applied) throw new InvalidDataException("Stale active record was falsely accepted before cryptographic verification");
        var reconcileOutcome = protoTx.TryReconcileStandalonePrototype(simplifiedEntries.AsArray(), "standalone-v1", persist: true);
        if (!reconcileOutcome.Adopted || !reconcileOutcome.Snapshot.Applied || reconcileOutcome.Snapshot.Mode != "simplified" ||
            Read<Active>(protoTx.activeFile)!.Generation != realProtoActive.Generation ||
            !File.ReadAllBytes(ggpkFile).AsSpan().SequenceEqual(protoGgpkSnapshot))
            throw new InvalidDataException("Prototype cryptographic reconciliation failed or mutated Content.ggpk");
        var repeatAfterAdopt = JsonSerializer.SerializeToNode(Program.Apply(request, protoTx), Json)!;
        if (repeatAfterAdopt["unchanged"]?.GetValue<bool>() != true || !File.ReadAllBytes(ggpkFile).AsSpan().SequenceEqual(protoGgpkSnapshot))
            throw new InvalidDataException("Apply after prototype adoption redundantly overwrote Content.ggpk");
        protoTx.Restore();
        if (protoTx.Inspect().Applied || Program.Hash(GgpkArchive.ReadIndexBytes(ggpkFile)) != pristineIndexHash || GgpkArchive.HasManagedGeneration(ggpkFile, realProtoActive.Generation))
            throw new InvalidDataException("Restore after prototype adoption failed to restore pristine index or clean generation");

        // 13. Unknown / third-party patch rejection (ZERO blind takeover):
        //     (a) tampered PoEHelper/ content, (b) LibGGPK3/ namespace (PoEDB/VPatchGGPK3), (c) missing baseline.
        File.WriteAllBytes(ggpkFile, protoGgpkSnapshot);
        var tamperedEntries = new JsonArray(new JsonObject {
            ["kind"] = "dat", ["table"] = "clientstrings", ["id"] = "ModeFixture", ["field"] = "Text",
            ["en"] = "Spark", ["cn"] = "不同译文", ["sourceHash"] = Program.Hash(Encoding.UTF8.GetBytes("Spark"))
        });
        // Re-seed stale active so protoTx doesn't match by outputHash.
        Save(protoTx.activeFile, new Active(1, realProtoActive.BuildId, new string('f', 64), "standalone-v1", "g-stale", "simplified", null, null, "standalone"));
        var mismatchOutcome = protoTx.TryReconcileStandalonePrototype(tamperedEntries, "standalone-v1", persist: true);
        if (mismatchOutcome.Adopted || mismatchOutcome.Snapshot.Applied)
            throw new InvalidDataException("Cryptographic reconciliation blindly adopted mismatched dictionary content");
        // Missing baseline must reject adoption AND reject Apply/Restore.
        var noBaselineTx = new GameTransaction(game, Path.Combine(root, "no-baseline-cache"), ini, () => true);
        if (noBaselineTx.TryReconcileStandalonePrototype(simplifiedEntries.AsArray(), "standalone-v1", persist: true).Adopted)
            throw new InvalidDataException("Reconciliation adopted patch without a verified local baseline");
        bool unknownApplyBlocked = false;
        request["storageRoot"] = Path.Combine(root, "no-baseline-cache");
        try { Program.Apply(request, noBaselineTx); } catch (UserError) { unknownApplyBlocked = true; }
        if (!unknownApplyBlocked) throw new InvalidDataException("Unknown PoEHelper patch without baseline was blindly overwritten");
        // LibGGPK3/ third-party namespace (VPatchGGPK3 / PoEDB) must be rejected even when baseline exists.
        File.WriteAllBytes(ggpkFile, GgpkArchive.BuildSyntheticGgpk(FixtureIndex("LibGGPK3/0", referenced: true), [("fixture.bundle.bin", bundleEnvelope)]));
        var thirdPartyOutcome = protoTx.TryReconcileStandalonePrototype(simplifiedEntries.AsArray(), "standalone-v1", persist: true);
        if (thirdPartyOutcome.Adopted || thirdPartyOutcome.Snapshot.Applied)
            throw new InvalidDataException("Reconciliation blindly took over LibGGPK3/ third-party patch");
        bool thirdPartyBlocked = false;
        request["storageRoot"] = protoStore;
        try { Program.Apply(request, protoTx); } catch (UserError) { thirdPartyBlocked = true; }
        if (!thirdPartyBlocked) throw new InvalidDataException("Apply blindly overwrote LibGGPK3/ third-party patch");

        // 14. Dual-install isolation: Steam + Standalone sharing ONE production_Config.ini.
        File.WriteAllBytes(ggpkFile, originalGgpk);
        File.WriteAllText(ini, originalConfig);
        var dualStore = Path.Combine(root, "dual-cache");
        var steamDual = FixtureInstallation(Path.Combine(root, "dual-steam"), dualStore, ini);
        var standaloneDual = new GameTransaction(game, dualStore, ini, () => true);
        steamDual.ApplyFixture("dual-steam-g1");
        request["storageRoot"] = dualStore;
        Program.Apply(request, standaloneDual);
        if (!steamDual.Inspect().Applied || !standaloneDual.Inspect().Applied || standaloneDual.Language() != "fr")
            throw new InvalidDataException("Dual-install apply failed");
        standaloneDual.Restore();
        if (standaloneDual.Inspect().Applied || !steamDual.Inspect().Applied || steamDual.Language() != "fr")
            throw new InvalidDataException("Restoring standalone broke active Steam language=fr");
        Program.Apply(request, standaloneDual);
        steamDual.Restore();
        if (steamDual.Inspect().Applied || !standaloneDual.Inspect().Applied || standaloneDual.Language() != "fr")
            throw new InvalidDataException("Restoring Steam broke active standalone language=fr");
        standaloneDual.Restore();
        if (standaloneDual.Inspect().Applied || standaloneDual.Language() != "en")
            throw new InvalidDataException("Restoring final standalone client did not restore original language=en");

        return 14;
    }

    private static int EpicBundles2SelfTest(string root) {
        var game = Path.Combine(root, "Epic Games", "PathOfExile");
        var store = Path.Combine(root, "epic-cache");
        var ini = Path.Combine(root, "Documents", "My Games", "Path of Exile", "production_Config.ini");
        Directory.CreateDirectory(Path.Combine(game, "Bundles2"));
        Directory.CreateDirectory(Path.GetDirectoryName(ini)!);
        File.WriteAllBytes(Path.Combine(game, "PathOfExile_x64EGS.exe"), []);
        var targetIndex = Path.Combine(game, "Bundles2", "_.index.bin");
        var original = FixtureIndex();
        File.WriteAllBytes(targetIndex, original);
        File.WriteAllText(ini, "[LANGUAGE]\r\nlanguage=en\r\nchat_language=en\r\n[OTHER]\r\nkeep=true\r\n");

        var tx = new GameTransaction(game, store, ini, () => true);
        if (tx.ClientKind != "epic" || tx.UsesGgpk)
            throw new InvalidDataException("Epic loose Bundles2 client was not detected");
        var baselineSnapshot = tx.EstablishBaseline();
        var baseline = Read<Baseline>(tx.baselineFile)!;
        if (!baselineSnapshot.Baseline.Ready || baseline.ClientKind != "epic" || !baseline.BuildId.StartsWith("epic-", StringComparison.Ordinal))
            throw new InvalidDataException("Epic baseline creation/metadata failed without a Steam manifest");

        var stage = Path.Combine(tx.StagingRoot, "epic-g1");
        Directory.CreateDirectory(stage);
        var candidate = Path.Combine(stage, "candidate.index.bin");
        File.WriteAllText(candidate, "epic-patched-index");
        var bundle = Path.Combine(stage, "bundles");
        Directory.CreateDirectory(bundle);
        File.WriteAllText(Path.Combine(bundle, "0.bundle.bin"), "bundle");
        tx.Commit(candidate, bundle, "epic-v1", "epic1");
        var active = Read<Active>(tx.activeFile)!;
        if (!tx.Inspect().Applied || tx.Inspect().ClientKind != "epic" || active.ClientKind != "epic" || !File.ReadAllText(ini).Contains("language=fr"))
            throw new InvalidDataException("Epic loose Bundles2 commit did not record an epic active transaction");

        tx.Restore();
        if (!File.ReadAllBytes(targetIndex).AsSpan().SequenceEqual(original) || !File.ReadAllText(ini).Contains("language=en") || File.Exists(tx.activeFile))
            throw new InvalidDataException("Epic restore failed");

        tx.Commit(candidate, bundle, "epic-v1", "epic2");
        File.WriteAllBytes(targetIndex, original);
        var reverted = tx.Inspect();
        if (reverted.Applied || !reverted.ExternalRevertDetected || reverted.ExternalRevertCode != EpicExternalRestoreCode)
            throw new InvalidDataException("Epic external verification revert was not detected");
        tx.Restore();
        if (!File.ReadAllBytes(targetIndex).AsSpan().SequenceEqual(original) || !File.ReadAllText(ini).Contains("language=en"))
            throw new InvalidDataException("Epic restore after external verification modified game files or failed to restore language");

        bool blocked = false;
        try { new GameTransaction(game, store, ini, () => false).RequireWritable(); } catch (UserError) { blocked = true; }
        if (!blocked) throw new InvalidDataException("Epic running process was not blocked");
        return 7;
    }

    private static int ResetToEnglishSelfTest(string root) {
        var store = Path.Combine(root, "cache");
        var ini = Path.Combine(root, "Documents", "My Games", "Path of Exile", "production_Config.ini");

        // 1. OriginalLanguage pollution guard: initial baseline created when config has language=fr and no managed history must fall back to "en".
        var frTx = FixtureInstallation(Path.Combine(root, "fr-baseline"), Path.Combine(root, "fr-cache"), ini);
        File.WriteAllText(ini, "[DISPLAY]\r\nfullscreen=false\r\n[LANGUAGE]\r\nlanguage=fr\r\n");
        frTx.ApplyFixture("fr-guard");
        frTx.Restore();
        if (frTx.ReadConfigLanguage() != "en")
            throw new InvalidDataException("OriginalLanguage=fr pollution was not mitigated to en");

        // 2. Duplicate language= keys collapse atomically to en while preserving [DISPLAY]/[SOUND]/chat_language.
        var dupTx = FixtureInstallation(Path.Combine(root, "dup-game"), store, ini);
        File.WriteAllText(ini, "[DISPLAY]\r\nresolution_width=2560\r\n[LANGUAGE]\r\nlanguage=zh-TW\r\nchat_language=en\r\nlanguage=fr\r\n[SOUND]\r\nmaster_volume2=80\r\n");
        if (dupTx.ReadConfigLanguage() != "duplicate")
            throw new InvalidDataException("Duplicate language keys not diagnosed as duplicate");
        var dupOutcome = dupTx.ResetToEnglish();
        string afterDup = File.ReadAllText(ini);
        if (!dupOutcome.CollapsedDuplicateLanguageKeys || dupOutcome.PreviousConfigLanguage != "duplicate" || dupOutcome.ConfigLanguage != "en" ||
            Regex.Matches(afterDup, @"^[ \t]*language[ \t]*=", RegexOptions.Multiline | RegexOptions.IgnoreCase).Count != 1 ||
            !afterDup.Contains("resolution_width=2560") || !afterDup.Contains("chat_language=en") || !afterDup.Contains("master_volume2=80"))
            throw new InvalidDataException("Duplicate language collapse broke other config sections");

        // 3. Running game must reject ResetToEnglish without modifying production_Config.ini.
        File.WriteAllText(ini, "[LANGUAGE]\r\nlanguage=zh-TW\r\n");
        var runningTx = new GameTransaction(dupTx.game, store, ini, () => false);
        bool runningBlocked = false;
        string? runningReason = null;
        try { runningTx.ResetToEnglish(); }
        catch (UserError error) { runningBlocked = true; runningReason = error.ReasonCode; }
        if (!runningBlocked || runningReason != "game_running" || runningTx.ReadConfigLanguage() != "zh-TW")
            throw new InvalidDataException("Running game was not blocked during ResetToEnglish");

        // 4. Helper-managed patch is restored cleanly and config is reset to en with local state archived.
        var managedTx = FixtureInstallation(Path.Combine(root, "managed-game"), Path.Combine(root, "managed-cache"), ini);
        byte[] pristineIndex = File.ReadAllBytes(managedTx.index);
        File.WriteAllText(ini, "[LANGUAGE]\r\nlanguage=zh-TW\r\n");
        managedTx.ApplyFixture("managed-g1");
        if (!managedTx.Inspect().Applied || managedTx.ReadConfigLanguage() != "fr")
            throw new InvalidDataException("Managed fixture did not apply before ResetToEnglish");
        var managedOutcome = managedTx.ResetToEnglish();
        if (!managedOutcome.RestoredManagedPatch || managedOutcome.ConfigLanguage != "en" || !managedOutcome.ArchivedLocalState ||
            !File.ReadAllBytes(managedTx.index).AsSpan().SequenceEqual(pristineIndex) ||
            File.Exists(managedTx.activeFile) || File.Exists(managedTx.baselineFile))
            throw new InvalidDataException("ResetToEnglish did not restore managed patch and archive local state");

        // 5. Third-party LibGGPK3/ patch + modified languages.dat + tampered ClientStrings:
        //    ResetToEnglish MUST NOT touch _.index.bin bytes, MUST set language=en, and Program.ResetToEnglish MUST report remainingThirdPartySignals.
        var tpGameRoot = Path.Combine(root, "third-party-lib", "steamapps", "common", "Path of Exile");
        var tpStore = Path.Combine(root, "third-party-cache");
        Directory.CreateDirectory(Path.Combine(tpGameRoot, "Bundles2"));
        File.WriteAllBytes(Path.Combine(tpGameRoot, "PathOfExileSteam.exe"), []);
        File.WriteAllText(Path.Combine(root, "third-party-lib", "steamapps", "appmanifest_238960.acf"),
            "\"AppState\" { \"appid\" \"238960\" \"installdir\" \"Path of Exile\" \"buildid\" \"789\" \"StateFlags\" \"4\" }");
        using var modifiedLang = new MemoryStream();
        using (var writer = new BinaryWriter(modifiedLang, Encoding.Unicode, true)) {
            writer.Write(3);
            int id = 0;
            foreach (var (name, tag) in new[] { ("English", "en"), ("Traditional Chinese", "fr"), ("French", "zh-TW") }) {
                writer.Write(id++);
                foreach (string text in new[] { name, name, tag, tag }) { writer.Write(Encoding.Unicode.GetBytes(text)); writer.Write((ushort)0); }
                writer.Write(new byte[12]);
            }
        }
        var tpResources = new[] {
            (Path: "data/languages.dat", Bytes: modifiedLang.ToArray()),
            (Path: "data/clientstrings.datc64", Bytes: FixtureClientStringsWithId("GameName", "流亡黯道第三方补丁"))
        };
        byte[] tpBundlePayload = tpResources.SelectMany(r => r.Bytes).ToArray();
        Directory.CreateDirectory(Path.Combine(tpGameRoot, "Bundles2", "LibGGPK3"));
        File.WriteAllBytes(Path.Combine(tpGameRoot, "Bundles2", "LibGGPK3", "0.bundle.bin"), FixtureEnvelope(tpBundlePayload));
        using var tpPaths = new MemoryStream();
        using (var writer = new BinaryWriter(tpPaths, Encoding.UTF8, true)) foreach (var r in tpResources) { writer.Write(1); writer.Write(Encoding.UTF8.GetBytes(r.Path)); writer.Write((byte)0); }
        using var tpBody = new MemoryStream();
        using (var writer = new BinaryWriter(tpBody, Encoding.UTF8, true)) {
            string bundleName = "LibGGPK3/0";
            writer.Write(1); writer.Write(bundleName.Length); writer.Write(Encoding.UTF8.GetBytes(bundleName)); writer.Write(tpBundlePayload.Length);
            writer.Write(tpResources.Length); int offset = 0;
            foreach (var r in tpResources) {
                ulong hash = 0xCBF29CE484222325ul;
                foreach (byte b in Encoding.UTF8.GetBytes(r.Path)) hash = unchecked((hash ^ b) * 0x100000001B3ul);
                hash = unchecked((((hash ^ '+') * 0x100000001B3ul) ^ '+') * 0x100000001B3ul);
                writer.Write(hash); writer.Write(0); writer.Write(offset); writer.Write(r.Bytes.Length); offset += r.Bytes.Length;
            }
            writer.Write(1); writer.Write(0x07E47507B4A92E53ul); writer.Write(0); writer.Write((int)tpPaths.Length); writer.Write((int)tpPaths.Length);
            writer.Write(FixtureEnvelope(tpPaths.ToArray()));
        }
        string tpIndexPath = Path.Combine(tpGameRoot, "Bundles2", "_.index.bin");
        byte[] tpIndexBytes = FixtureEnvelope(tpBody.ToArray());
        File.WriteAllBytes(tpIndexPath, tpIndexBytes);
        File.WriteAllText(ini, "[LANGUAGE]\r\nlanguage=zh-TW\r\n");
        var tpTx = new GameTransaction(tpGameRoot, tpStore, ini, () => true);
        var tpRequest = new JsonObject { ["gameDirectory"] = tpGameRoot, ["storageRoot"] = tpStore, ["configPath"] = ini };
        var tpResult = JsonSerializer.SerializeToNode(Program.ResetToEnglish(tpRequest, tpTx), Json)!.AsObject();
        var remainingSignals = tpResult["remainingThirdPartySignals"]!.AsArray().Select(n => n!.GetValue<string>()).ToHashSet(StringComparer.Ordinal);
        if (tpResult["reset"]?.GetValue<bool>() != true ||
            tpResult["restoredManagedPatch"]?.GetValue<bool>() != false ||
            tpResult["configLanguage"]?.GetValue<string>() != "en" ||
            !File.ReadAllBytes(tpIndexPath).AsSpan().SequenceEqual(tpIndexBytes) ||
            !remainingSignals.Contains("libggpk3_reference") ||
            !remainingSignals.Contains("dat_probe_mismatch") ||
            !remainingSignals.Contains("languages_dat_modified"))
            throw new InvalidDataException("Third-party patch reset either modified game files or missed remainingThirdPartySignals");

        // 6. Dual-install shared config detection: when sibling installation is active, sharedConfigAffected must be true.
        var dualStore = Path.Combine(root, "dual-reset-cache");
        var siblingA = FixtureInstallation(Path.Combine(root, "dual-a"), dualStore, ini);
        var siblingB = FixtureInstallation(Path.Combine(root, "dual-b"), dualStore, ini);
        File.WriteAllText(ini, "[LANGUAGE]\r\nlanguage=en\r\n");
        siblingA.ApplyFixture("dual-a-g1");
        var dualOutcome = siblingB.ResetToEnglish();
        if (!dualOutcome.SharedConfigAffected || dualOutcome.ConfigLanguage != "en")
            throw new InvalidDataException("Dual-install sharedConfigAffected flag was not reported");

        return 6;
    }

    private static byte[] FixtureClientStringsWithId(string id, string text) {
        using var stream = new MemoryStream(); stream.Write(new byte[64]);
        BinaryPrimitives.WriteUInt32LittleEndian(stream.GetBuffer(), 1); stream.GetBuffer().AsSpan(56, 8).Fill(0xbb);
        BinaryPrimitives.WriteUInt32LittleEndian(stream.GetBuffer().AsSpan(36, 4), 0x12345678);
        foreach (var item in new[] { (Offset: 4, Text: id), (Offset: 12, Text: text) }) {
            ulong pointer = (ulong)(stream.Length - 56); stream.Position = stream.Length; stream.Write(Encoding.Unicode.GetBytes(item.Text + "\0"));
            BinaryPrimitives.WriteUInt64LittleEndian(stream.GetBuffer().AsSpan(item.Offset, 8), pointer);
        }
        return stream.ToArray();
    }

    private static byte[] FixtureClientStrings(string text) {
        // One current-schema 52-byte row: only Id/Text pointers and a fixed mechanic hash are populated.
        using var stream=new MemoryStream();stream.Write(new byte[64]);
        BinaryPrimitives.WriteUInt32LittleEndian(stream.GetBuffer(),1);stream.GetBuffer().AsSpan(56,8).Fill(0xbb);
        BinaryPrimitives.WriteUInt32LittleEndian(stream.GetBuffer().AsSpan(36,4),0x12345678);
        foreach(var item in new[]{(Offset:4,Text:"ModeFixture"),(Offset:12,Text:text)}) {
            ulong pointer=(ulong)(stream.Length-56);stream.Position=stream.Length;stream.Write(Encoding.Unicode.GetBytes(item.Text+"\0"));
            BinaryPrimitives.WriteUInt64LittleEndian(stream.GetBuffer().AsSpan(item.Offset,8),pointer);
        }
        return stream.ToArray();
    }

    private static byte[] FixtureIndex(string? bundle = null, bool referenced = false) {
        using var body = new MemoryStream();
        using (var writer = new BinaryWriter(body, Encoding.UTF8, true)) {
            writer.Write(bundle == null ? 0 : 1);
            if (bundle != null) { var name = Encoding.UTF8.GetBytes(bundle); writer.Write(name.Length); writer.Write(name); writer.Write(0); }
            writer.Write(referenced ? 1 : 0);
            if (referenced) { writer.Write(1UL); writer.Write(0); writer.Write(0); writer.Write(0); }
            writer.Write(0); writer.Write(FixtureEnvelope([]));
        }
        return FixtureEnvelope(body.ToArray());
    }

    private static byte[] FixtureEnvelope(byte[] payload) {
        int count = payload.Length == 0 ? 0 : 1, packed = count == 0 ? 0 : payload.Length + 2;
        byte[] output = new byte[60 + count * 4 + packed];
        BinaryPrimitives.WriteInt32LittleEndian(output, payload.Length);
        BinaryPrimitives.WriteInt32LittleEndian(output.AsSpan(4), packed);
        BinaryPrimitives.WriteInt32LittleEndian(output.AsSpan(8), 48 + 4 * count);
        BinaryPrimitives.WriteInt32LittleEndian(output.AsSpan(12), 8);
        BinaryPrimitives.WriteInt32LittleEndian(output.AsSpan(16), 1);
        BinaryPrimitives.WriteInt64LittleEndian(output.AsSpan(20), payload.Length);
        BinaryPrimitives.WriteInt64LittleEndian(output.AsSpan(28), packed);
        BinaryPrimitives.WriteInt32LittleEndian(output.AsSpan(36), count);
        BinaryPrimitives.WriteInt32LittleEndian(output.AsSpan(40), 262144);
        if (count != 0) { BinaryPrimitives.WriteInt32LittleEndian(output.AsSpan(60), packed); output[64] = 0xcc; output[65] = 6; payload.CopyTo(output, 66); }
        return output;
    }
}
