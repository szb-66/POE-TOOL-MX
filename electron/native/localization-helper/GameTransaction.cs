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

/// <summary>Owns Steam loose Bundles2 or standalone Content.ggpk transactions and the shared language setting.</summary>
public sealed partial class GameTransaction {
    public sealed record BaselineStatus(bool Ready, string Reason);
    public sealed record Snapshot(string BuildId, string GameVersion, string IndexHash, BaselineStatus Baseline,
        bool Applied, string? ReleaseId, bool RecoveryNeeded, string? Mode = null, string ClientKind = "steam",
        bool ExternalRevertDetected = false, string? ExternalRevertCode = null, string? ExternalRevertMessage = null);
    private sealed record Baseline(int Version, string BuildId, string GameVersion, string IndexHash, string IndexFile,
        DateTime VerificationCompleted, string VerificationLogHash, string? OriginalLanguage, string? PendingIndexHash = null,
        string ClientKind = "steam", long? OrigGgpkLength = null, long? OrigBundles2Offset = null, long? RootBundles2EntryOffset = null,
        string? RevertedIndexHash = null, string? RevertedReasonCode = null, DateTime? RevertedDetectedAt = null);
    private const string StandaloneRevertReasonCode = "standalone_integrity_reverted";
    private const string StandaloneRevertMessage =
        "检测到官网启动器联网校验已将当前版本的 Content.ggpk 索引还原为官方原版，汉化未生效。在不绕过官方校验的前提下，对同一版本重复写入仍会被重新下载覆盖并导致 Content.ggpk 体积持续增大，已阻止重复追加。可点击「恢复原版」清理残留状态与语言配置。";
    private sealed record Active(int Version, string BuildId, string OutputHash, string ReleaseId, string Generation, string Mode = "simplified",
        string? IndexFile = null, Dictionary<string, string>? OriginalHashes = null,
        string ClientKind = "steam", long? GgpkLength = null, long? OrigGgpkLength = null, long? RootBundles2EntryOffset = null,
        long? OrigBundles2Offset = null, long? Bundles2Offset = null, long? IndexRecordOffset = null, long? IndexDataOffset = null,
        int? IndexDataLength = null, bool TailManaged = false);
    private sealed record Journal(int Version, string Operation, string BuildId, string BeforeHash, string AfterHash,
        string BeforeIndex, string? BeforeLanguage, string? Generation, Active? BeforeActive, Active? AfterActive,
        string ClientKind = "steam", long? GgpkBeforeLength = null, long? OrigGgpkLength = null,
        long? RootBundles2EntryOffset = null, long? BeforeBundles2Offset = null, long? OrigBundles2Offset = null);
    private static readonly JsonSerializerOptions Json = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase };
    private sealed record Installation(string GameDirectory, string ConfigPath, string? ClientKind = null);
    private readonly string game, cacheRoot, config, index, ggpkPath;
    private readonly string? steamapps, manifest;
    private readonly string? legacyGameDirectory;
    private string storage;
    internal string ClientKind { get; }
    private bool IsStandalone => ClientKind == "standalone";
    private string baselineFile => Path.Combine(storage, "baseline.json");
    private string activeFile => Path.Combine(storage, "transaction-active.json");
    private string journalFile => Path.Combine(storage, "transaction.json");
    internal string StagingRoot => Path.Combine(storage, "staging");
    internal string CoveragePath => Path.Combine(storage, "applied-coverage.json");
    private readonly Func<bool> gameStopped;

    internal static string ValidateMode(string? mode) => mode is "simplified" or "traditional" ? mode : throw new UserError("汉化模式无效，请选择简体或繁体");

    public GameTransaction(string gameDirectory, string storageRoot, string? configPath = null, string? legacyGameDirectory = null)
        : this(gameDirectory, storageRoot, configPath ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments),
            "My Games", "Path of Exile", "production_Config.ini"), () => AreGameProcessesStopped(gameDirectory), legacyGameDirectory) { }

    private GameTransaction(string gameDirectory, string storageRoot, string configPath, Func<bool> stopped, string? legacyDirectory = null) {
        game = FullDirectory(gameDirectory);
        cacheRoot = FullDirectory(storageRoot);
        config = Path.GetFullPath(configPath);
        ClientKind = Program.DetectClientKind(game);
        ggpkPath = Path.Combine(game, "Content.ggpk");
        index = Path.Combine(game, "Bundles2", "_.index.bin");
        if (!IsStandalone) {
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

    private static string? ReadLegacyDirectory(string root) {
        string filename = Path.Combine(root, "settings.json");
        try {
            if (!File.Exists(filename) || new FileInfo(filename).Length > 65536) return null;
            RequireOrdinaryPath(filename);
            var settings = JsonNode.Parse(File.ReadAllText(filename))?.AsObject();
            var value = settings?["legacyGameDirectory"] ?? settings?["gameDirectory"];
            return value is JsonValue json && json.TryGetValue<string>(out var directory) ? AbsolutePath(directory) : null;
        } catch (Exception error) when (error is JsonException or IOException or ArgumentException or InvalidOperationException or UserError) { return null; }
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
    private string StandaloneBuildId(string currentIndexHash, Baseline? baseline, Active? active) {
        if (active is { Version: 1, Mode: "simplified" or "traditional" } && active.OutputHash == currentIndexHash && !string.IsNullOrEmpty(active.BuildId))
            return active.BuildId;
        if (baseline is { Version: 1 } && (currentIndexHash == baseline.IndexHash || currentIndexHash == baseline.PendingIndexHash) && !string.IsNullOrEmpty(baseline.BuildId))
            return baseline.BuildId;
        return "ggpk-" + currentIndexHash[..16];
    }
    private string GameVersion() {
        string version = Program.GameVersion(game);
        return version == "unverified" ? "unknown" : version;
    }
    private static T? Read<T>(string file) where T : class {
        if (!File.Exists(file)) return null;
        RequireOrdinaryPath(file);
        if (new FileInfo(file).Length > 1024 * 1024) throw new UserError("本机汉化事务记录损坏，请保留诊断并修复");
        try { return JsonSerializer.Deserialize<T>(File.ReadAllBytes(file), Json) ?? throw new JsonException(); }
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
            byte[] indexBytes = GgpkArchive.ReadIndexBytes(ggpkPath, out _, validateBundleIndex: false);
            hash = Program.Hash(indexBytes);
            build = StandaloneBuildId(hash, baseline, active);
        } else {
            build = Value(Manifest(), "buildid");
            hash = Hash(index);
        }
        bool applied = active is { Version: 1, Mode: "simplified" or "traditional" } && active.BuildId == build && active.OutputHash == hash;
        bool ready = ValidBaseline(baseline, build) && (hash == baseline!.IndexHash || applied || hash == baseline.PendingIndexHash);
        bool externalRevert = IsStandalone && !applied && ValidBaseline(baseline, build) && hash == baseline!.IndexHash && (
            (active is { Version: 1 } && (active.ClientKind == null || active.ClientKind == "standalone") && active.BuildId == baseline.BuildId) ||
            baseline.RevertedIndexHash == hash);
        string? revertCode = externalRevert ? (baseline!.RevertedReasonCode ?? StandaloneRevertReasonCode) : null;
        string? revertMessage = externalRevert ? StandaloneRevertMessage : null;
        return new(build, GameVersion(), hash, new(ready, ready ? "" : "应用汉化时将自动检查并备份游戏资源"),
            applied, applied ? active!.ReleaseId : null, File.Exists(journalFile), applied ? active!.Mode : null, ClientKind,
            externalRevert, revertCode, revertMessage);
    }

    public void GuardStandaloneExternalRevert() {
        if (!IsStandalone) return;
        using var guard = Lock(); RequireWritable(); PrepareStorage();
        GuardStandaloneExternalRevertInternal();
    }

    private void GuardStandaloneExternalRevertInternal() {
        if (!IsStandalone) return;
        var snapshot = Inspect();
        if (!snapshot.ExternalRevertDetected) return;
        var baseline = Read<Baseline>(baselineFile);
        if (baseline != null && ValidBaseline(baseline, snapshot.BuildId) && baseline.RevertedIndexHash != snapshot.IndexHash) {
            Save(baselineFile, baseline with {
                RevertedIndexHash = snapshot.IndexHash,
                RevertedReasonCode = snapshot.ExternalRevertCode ?? StandaloneRevertReasonCode,
                RevertedDetectedAt = DateTime.UtcNow
            });
        }
        if (File.Exists(activeFile)) File.Delete(activeFile);
        throw new UserError(snapshot.ExternalRevertMessage ?? StandaloneRevertMessage, snapshot.ExternalRevertCode ?? StandaloneRevertReasonCode);
    }

    public void RequireWritable() {
        if (IsStandalone) {
            ValidateStandalone();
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
        if (!stopped) throw new UserError("请先退出流放之路（及官网更新器/PackCheck），再应用或恢复汉化");
        if (IsStandalone) GgpkArchive.ProbeExclusiveAccess(ggpkPath);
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
                    byte[] otherIndexBytes = GgpkArchive.ReadIndexBytes(otherGgpk, out _, validateBundleIndex: false);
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
    private string? Language() {
        if (!File.Exists(config)) return null;
        var matches = Regex.Matches(File.ReadAllText(config), @"^[ \t]*language[ \t]*=[ \t]*([^\r\n]*)", RegexOptions.Multiline | RegexOptions.CultureInvariant | RegexOptions.IgnoreCase);
        if (matches.Count > 1) throw new UserError("游戏配置存在重复语言项，请修复后重试");
        return matches.Count == 1 ? matches[0].Groups[1].Value : null;
    }
    private void SetLanguage(string? language) {
        RequireOrdinaryPath(config);
        var text = File.Exists(config) ? File.ReadAllText(config) : "";
        var regex = new Regex(@"^[ \t]*language[ \t]*=[^\r\n]*(?:\r?\n)?", RegexOptions.Multiline | RegexOptions.CultureInvariant | RegexOptions.IgnoreCase);
        if (regex.Matches(text).Count > 1) throw new UserError("游戏配置存在重复语言项，请修复后重试");
        if (regex.IsMatch(text)) text = regex.Replace(text, language == null ? "" : "language=" + language + "\r\n", 1);
        else if (language != null) {
            var section = Regex.Match(text, @"^\[LANGUAGE\][^\r\n]*(?:\r?\n|$)", RegexOptions.Multiline | RegexOptions.CultureInvariant);
            text = section.Success ? text.Insert(section.Index + section.Length, (section.Value.EndsWith('\n') ? "" : "\r\n") + "language=" + language + "\r\n")
                : text.TrimEnd('\r', '\n') + "\r\n[LANGUAGE]\r\nlanguage=" + language + "\r\n";
        }
        DurableWrite(config, new UTF8Encoding(false).GetBytes(text));
    }

    public Snapshot EstablishBaseline() {
        using var guard = Lock(); RequireWritable(); PrepareStorage();
        return EstablishBaselineInternal();
    }
    private string RepairHint => IsStandalone ? "运行游戏目录内的 PackCheck.exe 修复后重试" : "使用 Steam 验证游戏文件完整性，再切换语言";

    private Snapshot EstablishBaselineInternal() {
        RequireWritable();
        if (File.Exists(journalFile)) throw new UserError("存在未完成汉化事务，请先恢复事务");
        var snapshot = Inspect(); if (snapshot.Baseline.Ready) return snapshot;
        var previousBaseline = Read<Baseline>(baselineFile); var previousActive = Read<Active>(activeFile);
        if (previousBaseline?.BuildId == snapshot.BuildId)
            throw new UserError("游戏索引或应用前备份已发生外部变化，未覆盖原备份；请恢复修改或修复游戏文件后重试");
        byte[] currentIndexBytes;
        GgpkArchive.IndexLocation? ggpkLoc = null;
        if (IsStandalone) {
            currentIndexBytes = GgpkArchive.ReadIndexBytes(ggpkPath, out ggpkLoc, validateBundleIndex: true);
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
            Func<string, Stream> openBundle = IsStandalone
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
        string effectiveBuildId = IsStandalone ? "ggpk-" + baselineHash[..16] : snapshot.BuildId;
        var relative = Path.Combine("baselines", effectiveBuildId, baselineHash + ".index.bin");
        DurableWrite(Stored(relative), baselineBytes);
        RequireWritable();
        if (IsStandalone) {
            byte[] verifyBytes = GgpkArchive.ReadIndexBytes(ggpkPath, out var verifyLoc, validateBundleIndex: false);
            if (Program.Hash(verifyBytes) != snapshot.IndexHash || Hash(Stored(relative)) != baselineHash ||
                verifyLoc.Header.FileLength != ggpkLoc!.Header.FileLength || verifyLoc.Bundles2.Offset != ggpkLoc.Bundles2.Offset)
                throw new UserError("建立备份时游戏版本或索引发生变化，未建立备份");
        } else if (Value(Manifest(), "buildid") != snapshot.BuildId || Hash(index) != snapshot.IndexHash || Hash(Stored(relative)) != baselineHash) {
            throw new UserError("建立备份时游戏版本或索引发生变化，未建立备份");
        }
        var originalLanguage = Language();
        if (originalLanguage == "fr") {
            if (previousActive != null && previousBaseline != null) originalLanguage = previousBaseline.OriginalLanguage;
            else if (OtherManagedLanguageBaselines().FirstOrDefault() is { } other) originalLanguage = other.OriginalLanguage;
        }
        bool isPristineNow = baselineHash == snapshot.IndexHash;
        // Keep legacy metadata fields readable; automatic checks do not claim a Steam log verification.
        Save(baselineFile, new Baseline(
            1, effectiveBuildId, snapshot.GameVersion, baselineHash, relative, DateTime.UtcNow, "", originalLanguage,
            isPristineNow ? null : snapshot.IndexHash,
            ClientKind,
            IsStandalone && isPristineNow ? ggpkLoc!.Header.FileLength : null,
            IsStandalone && isPristineNow ? ggpkLoc!.Bundles2.Offset : null,
            IsStandalone && isPristineNow ? ggpkLoc!.RootBundles2EntryOffsetPosition : null));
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

    private bool CanUsePristineTail(Stream stream, GgpkArchive.IndexLocation currentLoc, Active? active, Baseline baseline) {
        if (active is not { TailManaged: true, OrigGgpkLength: > 0, OrigBundles2Offset: > 0, RootBundles2EntryOffset: > 0, GgpkLength: > 0, Bundles2Offset: > 0 })
            return false;
        if (currentLoc.Header.FileLength != active.GgpkLength.Value ||
            currentLoc.Bundles2.Offset != active.Bundles2Offset.Value ||
            currentLoc.RootBundles2EntryOffsetPosition != active.RootBundles2EntryOffset.Value ||
            currentLoc.Header.FirstFreeOffset >= active.OrigGgpkLength.Value)
            return false;
        try {
            return GgpkArchive.HashIndexAtBundles2(stream, active.OrigBundles2Offset.Value, out _, validateBundleIndex: false) == baseline.IndexHash;
        } catch {
            return false;
        }
    }

    public Snapshot Commit(string candidateIndexPath, string candidateBundleRoot, string releaseId, string generation, string mode = "simplified", Dictionary<string, string>? originalHashes = null) {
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
        long required = new FileInfo(candidate).Length + (IsStandalone ? 16 * 1024 * 1024 : new FileInfo(index).Length);
        foreach (var file in allFiles) { RequireOrdinaryPath(file); required = checked(required + new FileInfo(file).Length); }
        string driveTarget = IsStandalone ? ggpkPath : index;
        long availableFreeSpace;
        try {
            availableFreeSpace = new DriveInfo(Path.GetPathRoot(driveTarget)!).AvailableFreeSpace;
        } catch (Exception error) when (error is ArgumentException or DriveNotFoundException or IOException or UnauthorizedAccessException) {
            throw new UserError("无法读取游戏所在磁盘可用空间（可能是网络共享盘或特殊虚拟卷），无法安全替换游戏文件", "unsupported_volume");
        }
        if (availableFreeSpace < required + 8 * 1024 * 1024) throw new UserError("游戏所在磁盘空间不足，未替换任何文件", "disk_full");

        var outputHash = Hash(candidate);
        var previousActive = Read<Active>(activeFile);
        if (IsStandalone) {
            GuardStandaloneExternalRevertInternal();
            return CommitStandalone(snapshot, baseline, previousActive, candidate, bundles, allFiles, releaseId, generation, mode, outputHash, originalHashes);
        }

        var destination = Path.Combine(game, "Bundles2", "PoEHelper", generation);
        if (Directory.Exists(destination)) throw new UserError("补丁事务标识已存在，请重新生成候选");
        RequireOrdinaryPath(destination);
        var before = Path.Combine("transactions", Guid.NewGuid().ToString("N") + ".index.bin");
        DurableWrite(Stored(before), File.ReadAllBytes(index));
        var recorded = Path.Combine("transactions", Guid.NewGuid().ToString("N") + ".applied.index.bin");
        DurableWrite(Stored(recorded), File.ReadAllBytes(candidate));
        var after = new Active(1, snapshot.BuildId, outputHash, releaseId, generation, mode, recorded, originalHashes, "steam");
        var journal = new Journal(1, "apply", snapshot.BuildId, snapshot.IndexHash, outputHash, before, Language(), generation, previousActive, after, "steam");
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
            if (Value(Manifest(), "buildid") != snapshot.BuildId || Hash(index) != snapshot.IndexHash || Hash(candidate) != outputHash) throw new UserError("生成补丁期间游戏资源发生变化，未提交索引");
            AtomicIndex(candidate, index, snapshot.IndexHash);
            SetLanguage("fr"); Save(activeFile, after); File.Delete(journalFile);
            return Inspect();
        } catch { RecoverInternal(); throw; }
    }

    private Snapshot CommitStandalone(
        Snapshot snapshot, Baseline baseline, Active? previousActive,
        string candidate, string bundles, string[] allFiles,
        string releaseId, string generation, string mode, string outputHash,
        Dictionary<string, string>? originalHashes) {
        byte[] beforeIndexBytes = GgpkArchive.ReadIndexBytes(ggpkPath, out var currentLoc, validateBundleIndex: false);
        if (Program.Hash(beforeIndexBytes) != snapshot.IndexHash) throw new UserError("生成补丁期间 Content.ggpk 索引发生变化，未提交索引");
        byte[] candidateBytes = File.ReadAllBytes(candidate);
        if (Program.Hash(candidateBytes) != outputHash) throw new UserError("补丁候选在提交前发生变化，未提交索引");
        var bundlePayloads = allFiles.Select(file => (
            RelativeUnderGen: Path.GetRelativePath(bundles, file).Replace('\\', '/'),
            Bytes: File.ReadAllBytes(file)
        )).ToArray();

        bool canResetToPristineTail;
        using (var probeStream = GgpkArchive.OpenReadShared(ggpkPath)) {
            canResetToPristineTail = CanUsePristineTail(probeStream, currentLoc, previousActive, baseline);
        }
        bool tailManaged;
        long? origGgpkLength;
        long? origBundles2Offset;
        if (canResetToPristineTail) {
            tailManaged = true;
            origGgpkLength = previousActive!.OrigGgpkLength;
            origBundles2Offset = previousActive.OrigBundles2Offset;
        } else if (previousActive == null && snapshot.IndexHash == baseline.IndexHash) {
            tailManaged = true;
            origGgpkLength = currentLoc.Header.FileLength;
            origBundles2Offset = currentLoc.Bundles2.Offset;
        } else {
            tailManaged = false;
            origGgpkLength = null;
            origBundles2Offset = null;
        }

        var before = Path.Combine("transactions", Guid.NewGuid().ToString("N") + ".index.bin");
        DurableWrite(Stored(before), beforeIndexBytes);
        var recorded = Path.Combine("transactions", Guid.NewGuid().ToString("N") + ".applied.index.bin");
        DurableWrite(Stored(recorded), candidateBytes);
        var placeholderAfter = new Active(1, snapshot.BuildId, outputHash, releaseId, generation, mode, recorded, originalHashes, "standalone");
        var journal = new Journal(
            1, "apply", snapshot.BuildId, snapshot.IndexHash, outputHash, before, Language(), generation, previousActive, placeholderAfter,
            "standalone", currentLoc.Header.FileLength, origGgpkLength, currentLoc.RootBundles2EntryOffsetPosition, currentLoc.Bundles2.Offset, origBundles2Offset);
        Save(journalFile, journal);
        try {
            RequireWritable();
            GgpkArchive.PatchWriteResult writeResult;
            using (var rw = GgpkArchive.OpenReadWriteExclusive(ggpkPath)) {
                var liveLoc = GgpkArchive.LocateIndex(rw);
                if (liveLoc.Header.FileLength != currentLoc.Header.FileLength ||
                    liveLoc.Bundles2.Offset != currentLoc.Bundles2.Offset ||
                    liveLoc.RootBundles2EntryOffsetPosition != currentLoc.RootBundles2EntryOffsetPosition) {
                    throw new UserError("提交前 Content.ggpk 发生外部变化，未提交索引");
                }
                if (canResetToPristineTail) {
                    GgpkArchive.WriteRootBundles2Update(rw, liveLoc.Root, liveLoc.RootBundles2EntryIndex, liveLoc.Bundles2.Offset, origBundles2Offset!.Value);
                    rw.SetLength(origGgpkLength!.Value);
                    rw.Flush(true);
                    liveLoc = GgpkArchive.LocateIndex(rw);
                }
                writeResult = GgpkArchive.AppendPatch(rw, liveLoc, generation, bundlePayloads, candidateBytes);
            }
            var finalActive = new Active(
                1, snapshot.BuildId, outputHash, releaseId, generation, mode, recorded, originalHashes,
                "standalone",
                writeResult.FinalGgpkLength,
                origGgpkLength,
                writeResult.RootBundles2EntryOffsetPosition,
                origBundles2Offset,
                writeResult.NewBundles2Offset,
                writeResult.NewIndexRecordOffset,
                writeResult.NewIndexDataOffset,
                writeResult.NewIndexDataLength,
                tailManaged);
            SetLanguage("fr");
            Save(activeFile, finalActive);
            File.Delete(journalFile);
            return Inspect();
        } catch { RecoverInternal(); throw; }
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
            throw new UserError(IsStandalone ? "备份与当前官网客户端版本不同，禁止恢复旧版完整索引" : "备份与当前 Steam 版本不同，禁止恢复旧版完整索引");
        if (!snapshot.Baseline.Ready) throw new UserError("游戏索引与受管状态不一致，禁止覆盖第三方修改");
        if (!snapshot.Applied && snapshot.IndexHash == baseline!.IndexHash) {
            // Steam validation, standalone online integrity check, or PackCheck may already have restored the index;
            // undo our remaining language setting safely without touching Content.ggpk or unmanaged data.
            if (IsStandalone && snapshot.ExternalRevertDetected && baseline.RevertedIndexHash != snapshot.IndexHash) {
                Save(baselineFile, baseline with {
                    RevertedIndexHash = snapshot.IndexHash,
                    RevertedReasonCode = snapshot.ExternalRevertCode ?? StandaloneRevertReasonCode,
                    RevertedDetectedAt = DateTime.UtcNow
                });
            }
            if (Language() == "fr" && !OtherManagedLanguageBaselines().Any()) SetLanguage(baseline.OriginalLanguage);
            if (File.Exists(activeFile)) File.Delete(activeFile);
            return Inspect();
        }
        if (IsStandalone) {
            return RestoreStandalone(snapshot, baseline!);
        }
        var before = Path.Combine("transactions", Guid.NewGuid().ToString("N") + ".index.bin");
        DurableWrite(Stored(before), File.ReadAllBytes(index));
        Save(journalFile, new Journal(1, "restore", snapshot.BuildId, snapshot.IndexHash, baseline!.IndexHash, before, Language(), null, Read<Active>(activeFile), null, "steam"));
        try {
            RequireWritable();
            if (Value(Manifest(), "buildid") != snapshot.BuildId) throw new UserError("Steam 版本已变化，未恢复旧版索引");
            AtomicIndex(Stored(baseline.IndexFile), index, snapshot.IndexHash);
            if (!OtherManagedLanguageBaselines().Any()) SetLanguage(baseline.OriginalLanguage);
            File.Delete(activeFile); File.Delete(journalFile);
            return Inspect();
        } catch { RecoverInternal(); throw; }
    }

    private Snapshot RestoreStandalone(Snapshot snapshot, Baseline baseline) {
        var active = Read<Active>(activeFile);
        byte[] beforeIndexBytes = GgpkArchive.ReadIndexBytes(ggpkPath, out var currentLoc, validateBundleIndex: false);
        if (Program.Hash(beforeIndexBytes) != snapshot.IndexHash) throw new UserError("恢复前 Content.ggpk 索引发生变化，未执行恢复");
        bool canTailRestore;
        using (var probe = GgpkArchive.OpenReadShared(ggpkPath)) {
            canTailRestore = CanUsePristineTail(probe, currentLoc, active, baseline);
        }
        var before = Path.Combine("transactions", Guid.NewGuid().ToString("N") + ".index.bin");
        DurableWrite(Stored(before), beforeIndexBytes);
        Save(journalFile, new Journal(
            1, "restore", snapshot.BuildId, snapshot.IndexHash, baseline.IndexHash, before, Language(), null, active, null,
            "standalone",
            currentLoc.Header.FileLength,
            canTailRestore ? active!.OrigGgpkLength : null,
            currentLoc.RootBundles2EntryOffsetPosition,
            currentLoc.Bundles2.Offset,
            canTailRestore ? active!.OrigBundles2Offset : null));
        try {
            RequireWritable();
            using (var rw = GgpkArchive.OpenReadWriteExclusive(ggpkPath)) {
                var liveLoc = GgpkArchive.LocateIndex(rw);
                if (liveLoc.Header.FileLength != currentLoc.Header.FileLength ||
                    liveLoc.Bundles2.Offset != currentLoc.Bundles2.Offset ||
                    liveLoc.RootBundles2EntryOffsetPosition != currentLoc.RootBundles2EntryOffsetPosition) {
                    throw new UserError("恢复期间 Content.ggpk 发生外部变化，未执行恢复");
                }
                if (canTailRestore) {
                    GgpkArchive.WriteRootBundles2Update(rw, liveLoc.Root, liveLoc.RootBundles2EntryIndex, active!.Bundles2Offset!.Value, active.OrigBundles2Offset!.Value);
                    rw.SetLength(active.OrigGgpkLength!.Value);
                    rw.Flush(true);
                } else {
                    byte[] baselineBytes = File.ReadAllBytes(Stored(baseline.IndexFile));
                    GgpkArchive.AppendRestore(rw, liveLoc, baselineBytes);
                }
            }
            if (!OtherManagedLanguageBaselines().Any()) SetLanguage(baseline.OriginalLanguage);
            if (File.Exists(activeFile)) File.Delete(activeFile);
            File.Delete(journalFile);
            return Inspect();
        } catch { RecoverInternal(); throw; }
    }

    public Snapshot Recover() { using var guard = Lock(); RequireWritable(); PrepareStorage(); RecoverInternal(); return Inspect(); }
    private void RecoverInternal() {
        var journal = Read<Journal>(journalFile); if (journal == null) return;
        RequireWritable();
        if (journal.Version != 1) throw new UserError("本机汉化事务记录损坏，请保留诊断并修复");
        if (IsStandalone) {
            RecoverStandaloneInternal(journal);
            return;
        }
        var build = Value(Manifest(), "buildid");
        var current = Hash(index);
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
        byte[] currentBytes = GgpkArchive.ReadIndexBytes(ggpkPath, out var currentLoc, validateBundleIndex: false);
        string currentHash = Program.Hash(currentBytes);
        var baseline = Read<Baseline>(baselineFile);

        // Case 1: Interrupted during pure append BEFORE Root["Bundles2"] pointer was flipped (also repairs torn Root.Hash if needed).
        if (journal.BeforeBundles2Offset is > 0 && journal.GgpkBeforeLength is > 0 &&
            currentLoc.Bundles2.Offset == journal.BeforeBundles2Offset.Value && currentHash == journal.BeforeHash &&
            currentLoc.Header.FileLength >= journal.GgpkBeforeLength.Value) {
            bool rootHashMismatch;
            using (var probe = GgpkArchive.OpenReadShared(ggpkPath)) {
                byte[] expectedRootHash = GgpkArchive.ComputeDirectoryHashFromStream(probe, currentLoc.Root);
                rootHashMismatch = !currentLoc.Root.Hash.AsSpan().SequenceEqual(expectedRootHash);
            }
            if (currentLoc.Header.FileLength > journal.GgpkBeforeLength.Value || rootHashMismatch) {
                using var rw = GgpkArchive.OpenReadWriteExclusive(ggpkPath);
                var liveLoc = GgpkArchive.LocateIndex(rw);
                if (liveLoc.Bundles2.Offset != journal.BeforeBundles2Offset.Value)
                    throw new UserError("事务回滚前 Content.ggpk 发生变化，已停止操作");
                if (rootHashMismatch) {
                    GgpkArchive.WriteRootBundles2Update(rw, liveLoc.Root, liveLoc.RootBundles2EntryIndex, liveLoc.Bundles2.Offset, liveLoc.Bundles2.Offset, liveLoc.Bundles2.Hash);
                }
                if (rw.Length > journal.GgpkBeforeLength.Value) {
                    rw.SetLength(journal.GgpkBeforeLength.Value);
                    rw.Flush(true);
                }
            }
            SetLanguage(journal.BeforeLanguage);
            if (journal.BeforeActive != null) Save(activeFile, journal.BeforeActive); else if (File.Exists(activeFile)) File.Delete(activeFile);
            File.Delete(journalFile);
            return;
        }

        // Case 2: Tail-managed apply/switch/restore interrupted after flipping pointer to OrigBundles2Offset or AfterHash.
        if (journal.OrigBundles2Offset is > 0 && journal.OrigGgpkLength is > 0 && journal.RootBundles2EntryOffset is > 0 &&
            currentLoc.RootBundles2EntryOffsetPosition == journal.RootBundles2EntryOffset.Value &&
            baseline != null && ValidBaseline(baseline, journal.BuildId) &&
            (currentLoc.Bundles2.Offset == journal.OrigBundles2Offset.Value || currentHash == journal.AfterHash)) {
            using (var rw = GgpkArchive.OpenReadWriteExclusive(ggpkPath)) {
                var liveLoc = GgpkArchive.LocateIndex(rw);
                if (liveLoc.RootBundles2EntryOffsetPosition != journal.RootBundles2EntryOffset.Value)
                    throw new UserError("事务回滚前 Content.ggpk 根目录发生变化，已停止操作");
                string origHash = GgpkArchive.HashIndexAtBundles2(rw, journal.OrigBundles2Offset.Value, out _, validateBundleIndex: false);
                if (origHash != baseline.IndexHash)
                    throw new UserError("原始基线节点校验失败，未修改 Content.ggpk；请运行 PackCheck.exe 修复");
                byte[] expectedRootHash = GgpkArchive.ComputeDirectoryHashFromStream(rw, liveLoc.Root, liveLoc.RootBundles2EntryIndex, GgpkArchive.ReadEntryHash(rw, journal.OrigBundles2Offset.Value));
                if (liveLoc.Bundles2.Offset != journal.OrigBundles2Offset.Value || !liveLoc.Root.Hash.AsSpan().SequenceEqual(expectedRootHash)) {
                    GgpkArchive.WriteRootBundles2Update(rw, liveLoc.Root, liveLoc.RootBundles2EntryIndex, liveLoc.Bundles2.Offset, journal.OrigBundles2Offset.Value);
                }
                if (rw.Length > journal.OrigGgpkLength.Value) {
                    rw.SetLength(journal.OrigGgpkLength.Value);
                    rw.Flush(true);
                }
            }
            if (!OtherManagedLanguageBaselines().Any()) SetLanguage(baseline.OriginalLanguage);
            if (File.Exists(activeFile)) File.Delete(activeFile);
            File.Delete(journalFile);
            return;
        }

        // Case 3: Non-tail append interrupted after pointer flip (currentHash == AfterHash) while original BeforeBundles2Offset is still intact.
        if (journal.BeforeBundles2Offset is > 0 && journal.GgpkBeforeLength is > 0 && journal.RootBundles2EntryOffset is > 0 &&
            currentLoc.RootBundles2EntryOffsetPosition == journal.RootBundles2EntryOffset.Value && currentHash == journal.AfterHash) {
            using (var rw = GgpkArchive.OpenReadWriteExclusive(ggpkPath)) {
                var liveLoc = GgpkArchive.LocateIndex(rw);
                string beforeOrigHash = GgpkArchive.HashIndexAtBundles2(rw, journal.BeforeBundles2Offset.Value, out _, validateBundleIndex: false);
                if (beforeOrigHash != journal.BeforeHash)
                    throw new UserError("事务回滚前备份节点校验失败，请运行 PackCheck.exe 修复");
                GgpkArchive.WriteRootBundles2Update(rw, liveLoc.Root, liveLoc.RootBundles2EntryIndex, liveLoc.Bundles2.Offset, journal.BeforeBundles2Offset.Value);
                if (rw.Length > journal.GgpkBeforeLength.Value) {
                    rw.SetLength(journal.GgpkBeforeLength.Value);
                    rw.Flush(true);
                }
            }
            SetLanguage(journal.BeforeLanguage);
            if (journal.BeforeActive != null) Save(activeFile, journal.BeforeActive); else if (File.Exists(activeFile)) File.Delete(activeFile);
            File.Delete(journalFile);
            return;
        }

        // Case 4: External modification (official launcher update or PackCheck repair) occurred while journal was pending.
        RetireVerifiedJournal(journal, StandaloneBuildId(currentHash, baseline, Read<Active>(activeFile)), currentHash, currentBytes);
    }

    private void RetireVerifiedJournal(Journal journal, string build, string current, byte[]? currentIndexBytes = null) {
        // Steam or the standalone patcher/PackCheck can replace the patched index while a transaction is pending.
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
                : "当前游戏索引仍含受管补丁或无法核实旧事务，请先使用 Steam 验证游戏文件完整性");
        var archived = Path.Combine(storage, "transactions", "interrupted-" + Guid.NewGuid().ToString("N") + ".json");
        Directory.CreateDirectory(Path.GetDirectoryName(archived)!);
        RequireOrdinaryPath(archived);
        RequireWritable();
        if (IsStandalone) {
            byte[] verifyBytes = GgpkArchive.ReadIndexBytes(ggpkPath, out _, validateBundleIndex: false);
            if (Program.Hash(verifyBytes) != current)
                throw new UserError("Content.ggpk 索引已变化，请等待更新完成后重试");
        } else if (Value(Manifest(), "buildid") != build || Hash(index) != current) {
            throw new UserError("Steam 版本或索引已变化，请等待更新完成后重试");
        }
        if (!IsStandalone) {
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
        return new { passed = true, cases = 18 + WorkflowSelfTest(Path.Combine(root, "workflow")) + installationCases + recoveryCases + standaloneCases,
            installationCases, recoveryCases, standaloneCases };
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

        // 1. Apply simplified -> readback CN text, language=fr, Merkle directory hashes in sync (Bundles2 + Root), ggdh preserved.
        GgpkArchive.ReadIndexBytes(ggpkFile, out var origLoc);
        Program.Apply(request, tx);
        var snap1 = tx.Inspect();
        if (!snap1.Applied || snap1.Mode != "simplified" || snap1.ClientKind != "standalone" || DisplayText() != "电球" || tx.Language() != "fr")
            throw new InvalidDataException("Standalone simplified apply failed");
        using (var s = GgpkArchive.OpenReadShared(ggpkFile)) {
            GgpkArchive.VerifyAllDirectoryHashes(s);
            var loc1 = GgpkArchive.LocateIndex(s);
            if (loc1.Bundles2.Hash.AsSpan().SequenceEqual(origLoc.Bundles2.Hash)) throw new InvalidDataException("Standalone apply left stale Bundles2 Merkle hash");
            if (loc1.Root.Hash.AsSpan().SequenceEqual(origLoc.Root.Hash)) throw new InvalidDataException("Standalone apply left stale Root Merkle hash");
            if (!GgpkArchive.TryFindFile(s, loc1.Bundles2, "ggdh", out _)) throw new InvalidDataException("Standalone apply dropped ggdh");
        }
        long lengthAfterFirstApply = new FileInfo(ggpkFile).Length;

        // 2. Repeat apply -> unchanged, no rewrite.
        File.WriteAllText(ini, originalConfig);
        var repeated = JsonSerializer.SerializeToNode(Program.Apply(request, tx), Json)!;
        if (repeated["unchanged"]?.GetValue<bool>() != true || tx.Language() != "fr" || new FileInfo(ggpkFile).Length != lengthAfterFirstApply)
            throw new InvalidDataException("Standalone repeated apply rewrote GGPK or failed to restore fr");

        // 3. Switch to traditional -> TW text, tail reused (no uncontrolled bloat), Merkle directory hashes in sync.
        request["mode"] = "traditional"; request["entries"] = new JsonArray();
        Program.Apply(request, tx);
        if (!tx.Inspect().Applied || tx.Inspect().Mode != "traditional" || DisplayText() != "電球")
            throw new InvalidDataException("Standalone switch to traditional failed");
        using (var s = GgpkArchive.OpenReadShared(ggpkFile)) GgpkArchive.VerifyAllDirectoryHashes(s);
        long lengthAfterTraditional = new FileInfo(ggpkFile).Length;
        if (lengthAfterTraditional > lengthAfterFirstApply + 4096)
            throw new InvalidDataException("Standalone mode switch bloated Content.ggpk instead of reusing tail");

        // 4. Restore -> bit-for-bit identical original Content.ggpk & restored language=en.
        tx.Restore();
        if (tx.Inspect().Applied || !File.ReadAllBytes(ggpkFile).AsSpan().SequenceEqual(originalGgpk) || File.ReadAllText(ini) != originalConfig)
            throw new InvalidDataException("Standalone restore did not produce bit-for-bit pristine GGPK and original config");

        // 5. Exclusive lock check blocks RequireWritable when another handle holds Content.ggpk open.
        using (var holder = new FileStream(ggpkFile, FileMode.Open, FileAccess.Read, FileShare.Read)) {
            bool locked = false;
            try { tx.RequireWritable(); } catch (UserError err) when (err.ReasonCode == "ggpk_locked") { locked = true; }
            if (!locked) throw new InvalidDataException("Standalone RequireWritable accepted locked Content.ggpk");
        }

        // 6. WAL crash recovery A: interrupted during append BEFORE pointer flip (trailing garbage bytes after L0 + torn Root.Hash).
        request["mode"] = "simplified"; request["entries"] = simplifiedEntries.DeepClone();
        Program.Apply(request, tx);
        var baseline = Read<Baseline>(tx.baselineFile)!;
        tx.Restore();
        using (var appendGarbage = new FileStream(ggpkFile, FileMode.Append, FileAccess.Write, FileShare.None)) appendGarbage.Write(new byte[1234]);
        using (var tearRoot = GgpkArchive.OpenReadWriteExclusive(ggpkFile)) {
            tearRoot.Position = origLoc.Root.Offset + 16;
            tearRoot.Write(new byte[32]);
            tearRoot.Flush(true);
        }
        Save(tx.journalFile, new Journal(1, "apply", baseline.BuildId, baseline.IndexHash, new string('a', 64), baseline.IndexFile, "en", "crash-append", null, null,
            "standalone", originalGgpk.Length, originalGgpk.Length, origLoc.RootBundles2EntryOffsetPosition, origLoc.Bundles2.Offset, origLoc.Bundles2.Offset));
        tx.Recover();
        if (tx.Inspect().RecoveryNeeded || !File.ReadAllBytes(ggpkFile).AsSpan().SequenceEqual(originalGgpk))
            throw new InvalidDataException("Standalone pre-flip WAL crash recovery failed to restore Root hash and truncate partial append");

        // 7. WAL crash recovery B: interrupted AFTER pointer flip before journal deleted.
        Program.Apply(request, tx);
        var afterApplyActive = Read<Active>(tx.activeFile)!;
        Save(tx.journalFile, new Journal(1, "apply", baseline.BuildId, baseline.IndexHash, afterApplyActive.OutputHash, baseline.IndexFile, "en", afterApplyActive.Generation, null, afterApplyActive,
            "standalone", originalGgpk.Length, originalGgpk.Length, origLoc.RootBundles2EntryOffsetPosition, origLoc.Bundles2.Offset, origLoc.Bundles2.Offset));
        tx.Recover();
        if (tx.Inspect().Applied || tx.Inspect().RecoveryNeeded || !File.ReadAllBytes(ggpkFile).AsSpan().SequenceEqual(originalGgpk) || File.ReadAllText(ini) != originalConfig)
            throw new InvalidDataException("Standalone post-flip WAL crash recovery failed to restore pristine GGPK");

        // 8. External PackCheck / official launcher clean restore while applied ->
        //    Inspect detects external revert, retry Apply is blocked with zero GGPK growth & cleans stale active,
        //    Restore safely cleans language=fr without truncating/modifying official GGPK data.
        Program.Apply(request, tx);
        long ggpkSizeBeforeLauncher = new FileInfo(ggpkFile).Length;
        // Simulate official launcher rewriting Content.ggpk: mark helper tail FREE, append official _.index.bin + official Bundles2 PDIR + trailing FREE.
        using (var rw = GgpkArchive.OpenReadWriteExclusive(ggpkFile)) {
            var patchedLoc = GgpkArchive.LocateIndex(rw);
            long tailFreeLen = patchedLoc.Header.FileLength - originalGgpk.Length;
            rw.Position = originalGgpk.Length;
            Span<byte> freeHdr = stackalloc byte[16];
            BinaryPrimitives.WriteUInt32LittleEndian(freeHdr, checked((uint)tailFreeLen));
            BinaryPrimitives.WriteInt32LittleEndian(freeHdr.Slice(4, 4), GgpkArchive.TagFree);
            BinaryPrimitives.WriteInt64LittleEndian(freeHdr.Slice(8, 8), patchedLoc.Header.FirstFreeOffset);
            rw.Write(freeHdr);
            rw.Position = 20;
            Span<byte> firstFreePtr = stackalloc byte[8];
            BinaryPrimitives.WriteInt64LittleEndian(firstFreePtr, originalGgpk.Length);
            rw.Write(firstFreePtr);
            GgpkArchive.AppendRestore(rw, patchedLoc, indexEnvelope);
            long extraFreeOffset = rw.Length;
            rw.Position = extraFreeOffset;
            byte[] trailingFree = new byte[128];
            BinaryPrimitives.WriteUInt32LittleEndian(trailingFree, (uint)trailingFree.Length);
            BinaryPrimitives.WriteInt32LittleEndian(trailingFree.AsSpan(4, 4), GgpkArchive.TagFree);
            BinaryPrimitives.WriteInt64LittleEndian(trailingFree.AsSpan(8, 8), 0);
            rw.Write(trailingFree);
            rw.Flush(true);
        }
        byte[] launcherRestoredGgpk = File.ReadAllBytes(ggpkFile);
        if (launcherRestoredGgpk.Length <= ggpkSizeBeforeLauncher)
            throw new InvalidDataException("Simulated launcher restore did not extend GGPK");
        var afterLauncherSnap = tx.Inspect();
        if (afterLauncherSnap.Applied || !afterLauncherSnap.ExternalRevertDetected || afterLauncherSnap.ExternalRevertCode != StandaloneRevertReasonCode)
            throw new InvalidDataException("Standalone failed to detect official launcher same-version revert");
        bool revertBlocked = false;
        try { Program.Apply(request, tx); }
        catch (UserError err) when (err.ReasonCode == StandaloneRevertReasonCode) { revertBlocked = true; }
        if (!revertBlocked)
            throw new InvalidDataException("Standalone retry apply was not blocked after official launcher revert");
        if (!File.ReadAllBytes(ggpkFile).AsSpan().SequenceEqual(launcherRestoredGgpk))
            throw new InvalidDataException("Blocked standalone retry mutated or grew Content.ggpk");
        if (File.Exists(tx.activeFile))
            throw new InvalidDataException("Blocked standalone retry left stale transaction-active.json");
        // Second retry must still block with zero GGPK growth even after stale active file was deleted.
        bool secondRevertBlocked = false;
        try { Program.Apply(request, tx); }
        catch (UserError err) when (err.ReasonCode == StandaloneRevertReasonCode) { secondRevertBlocked = true; }
        if (!secondRevertBlocked || !File.ReadAllBytes(ggpkFile).AsSpan().SequenceEqual(launcherRestoredGgpk))
            throw new InvalidDataException("Second standalone retry after stale cleanup was not blocked");
        // Restore after launcher revert must restore language=en without truncating or touching official GGPK bytes.
        tx.Restore();
        if (File.ReadAllText(ini) != originalConfig || !File.ReadAllBytes(ggpkFile).AsSpan().SequenceEqual(launcherRestoredGgpk))
            throw new InvalidDataException("Standalone restore after external launcher revert altered GGPK or failed to restore language");
        // After official update to a NEW version (new indexHash), baseline resets and apply works again.
        byte[] updatedOfficialGgpk = GgpkArchive.BuildSyntheticGgpk(FixtureIndex("official-3-30-next"), [("fixture.bundle.bin", bundleEnvelope)]);
        File.WriteAllBytes(ggpkFile, updatedOfficialGgpk);
        var newVerSnap = tx.Inspect();
        if (newVerSnap.ExternalRevertDetected)
            throw new InvalidDataException("New official version inherited old version external revert flag");

        // 9. External official update while pending journal -> retires/archives journal and preserves new official GGPK.
        File.WriteAllBytes(ggpkFile, originalGgpk);
        File.WriteAllText(ini, originalConfig);
        var retireStore = Path.Combine(root, "retire-journal-cache");
        var retireTx = new GameTransaction(game, retireStore, ini, () => true);
        request["storageRoot"] = retireStore;
        Program.Apply(request, retireTx);
        var retireBaseline = Read<Baseline>(retireTx.baselineFile)!;
        var activeForRetire = Read<Active>(retireTx.activeFile)!;
        Save(retireTx.journalFile, new Journal(1, "apply", retireBaseline.BuildId, retireBaseline.IndexHash, activeForRetire.OutputHash, retireBaseline.IndexFile, "en", activeForRetire.Generation, null, activeForRetire,
            "standalone", originalGgpk.Length, originalGgpk.Length, origLoc.RootBundles2EntryOffsetPosition, origLoc.Bundles2.Offset, origLoc.Bundles2.Offset));
        byte[] newOfficialGgpk = GgpkArchive.BuildSyntheticGgpk(FixtureIndex("official-3-30-1"), [("fixture.bundle.bin", bundleEnvelope)]);
        File.WriteAllBytes(ggpkFile, newOfficialGgpk);
        retireTx.Recover();
        if (retireTx.Inspect().RecoveryNeeded || !File.ReadAllBytes(ggpkFile).AsSpan().SequenceEqual(newOfficialGgpk) || retireTx.Language() != "en")
            throw new InvalidDataException("Standalone failed to retire stale journal after clean official update");

        // 10. Rebase after external update modifies unrelated resource in _.index.bin while keeping PoEHelper/<gen>/.
        File.WriteAllBytes(ggpkFile, originalGgpk);
        var rebaseTx2 = new GameTransaction(game, Path.Combine(root, "rebase-cache-2"), ini, () => true);
        request["storageRoot"] = Path.Combine(root, "rebase-cache-2");
        Program.Apply(request, rebaseTx2);
        byte[] livePatchedIndex = GgpkArchive.ReadIndexBytes(ggpkFile, out _);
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
        // Append hybrid _.index.bin keeping existing PoEHelper/<gen> untouched in Bundles2.
        using (var rw = GgpkArchive.OpenReadWriteExclusive(ggpkFile)) {
            var locBeforeHybrid = GgpkArchive.LocateIndex(rw);
            rw.Position = rw.Length;
            long newIdxOff = rw.Position;
            byte[] idxHash = SHA256.HashData(liveHybridIndex);
            string idxName = "_.index.bin";
            uint idxRecLen = checked((uint)(44 + (idxName.Length + 1) * 2 + liveHybridIndex.Length));
            Span<byte> fh = stackalloc byte[44];
            BinaryPrimitives.WriteUInt32LittleEndian(fh, idxRecLen);
            BinaryPrimitives.WriteInt32LittleEndian(fh.Slice(4, 4), GgpkArchive.TagFile);
            BinaryPrimitives.WriteInt32LittleEndian(fh.Slice(8, 4), idxName.Length + 1);
            idxHash.CopyTo(fh.Slice(12, 32));
            rw.Write(fh);
            rw.Write(Encoding.Unicode.GetBytes(idxName + "\0"));
            rw.Write(liveHybridIndex);
            long newB2Off = rw.Position;
            int cnt = locBeforeHybrid.Bundles2.Entries.Length;
            uint b2Len = checked((uint)(48 + ("Bundles2".Length + 1) * 2 + cnt * 12));
            Span<byte> dh = stackalloc byte[48];
            BinaryPrimitives.WriteUInt32LittleEndian(dh, b2Len);
            BinaryPrimitives.WriteInt32LittleEndian(dh.Slice(4, 4), GgpkArchive.TagPdir);
            BinaryPrimitives.WriteInt32LittleEndian(dh.Slice(8, 4), "Bundles2".Length + 1);
            BinaryPrimitives.WriteInt32LittleEndian(dh.Slice(12, 4), cnt);
            byte[] hybridBundles2Hash = GgpkArchive.ComputeDirectoryHashFromStream(
                rw,
                locBeforeHybrid.Bundles2,
                GgpkArchive.FindEntryIndex(locBeforeHybrid.Bundles2, GgpkArchive.IndexFileNameHash),
                idxHash);
            rw.Position = newB2Off;
            hybridBundles2Hash.CopyTo(dh.Slice(16, 32));
            rw.Write(dh);
            rw.Write(Encoding.Unicode.GetBytes("Bundles2\0"));
            Span<byte> eb = stackalloc byte[12];
            foreach (var e in locBeforeHybrid.Bundles2.Entries) {
                BinaryPrimitives.WriteUInt32LittleEndian(eb, e.NameHash);
                BinaryPrimitives.WriteInt64LittleEndian(eb.Slice(4, 8), e.NameHash == GgpkArchive.IndexFileNameHash ? newIdxOff : e.Offset);
                rw.Write(eb);
            }
            rw.Flush(true);
            GgpkArchive.WriteRootBundles2Update(rw, locBeforeHybrid.Root, locBeforeHybrid.RootBundles2EntryIndex, locBeforeHybrid.Bundles2.Offset, newB2Off, hybridBundles2Hash);
        }
        if (rebaseTx2.Inspect().Applied) throw new InvalidDataException("Standalone hybrid update retained stale applied status");
        Program.Apply(request, rebaseTx2);
        using (var s = GgpkArchive.OpenReadShared(ggpkFile)) GgpkArchive.VerifyAllDirectoryHashes(s);
        if (DisplayText() != "電球") throw new InvalidDataException("Standalone changed English source received stale CN translation");
        rebaseTx2.Restore();
        using (var s = GgpkArchive.OpenReadShared(ggpkFile)) GgpkArchive.VerifyAllDirectoryHashes(s);
        using (var restoredAfterHybrid = Program.Open(game)) {
            restoredAfterHybrid.TryGetFile("data/clientstrings.datc64", out var english);
            if (new DatTable(english!.Read().ToArray(), clientStringsSchema, 2).ReadText("ModeFixture", "Text") != "Nova")
                throw new InvalidDataException("Standalone rebase restore overwrote unrelated official resource update");
        }

        // 11. Simulated PackCheck freeing OrigBundles2Offset while applied -> status still applied, Restore falls back to AppendRestore with valid Merkle hashes.
        File.WriteAllBytes(ggpkFile, originalGgpk);
        File.WriteAllText(ini, originalConfig);
        var packCheckStore = Path.Combine(root, "packcheck-sim-cache");
        var packCheckTx = new GameTransaction(game, packCheckStore, ini, () => true);
        request["storageRoot"] = packCheckStore;
        request["mode"] = "simplified";
        request["entries"] = simplifiedEntries.DeepClone();
        Program.Apply(request, packCheckTx);
        using (var rw = GgpkArchive.OpenReadWriteExclusive(ggpkFile)) {
            GgpkArchive.VerifyAllDirectoryHashes(rw);
            // Overwrite orphaned OrigBundles2Offset tag to FREE (simulating PackCheck freeing orphans).
            rw.Position = origLoc.Bundles2.Offset + 4;
            Span<byte> freeTag = stackalloc byte[4];
            BinaryPrimitives.WriteInt32LittleEndian(freeTag, GgpkArchive.TagFree);
            rw.Write(freeTag);
            rw.Flush(true);
        }
        if (!packCheckTx.Inspect().Applied)
            throw new InvalidDataException("Standalone lost applied status after simulated PackCheck orphan cleanup");
        packCheckTx.Restore();
        if (packCheckTx.Inspect().Applied || File.ReadAllText(ini) != originalConfig)
            throw new InvalidDataException("Standalone AppendRestore after simulated PackCheck failed");
        using (var s = GgpkArchive.OpenReadShared(ggpkFile)) {
            GgpkArchive.VerifyAllDirectoryHashes(s);
            var afterRestoreLoc = GgpkArchive.LocateIndex(s);
            if (!afterRestoreLoc.Bundles2.Hash.AsSpan().SequenceEqual(origLoc.Bundles2.Hash) ||
                !afterRestoreLoc.Root.Hash.AsSpan().SequenceEqual(origLoc.Root.Hash))
                throw new InvalidDataException("Standalone AppendRestore did not restore exact original Bundles2 and Root Merkle hashes");
        }

        // 12. Legacy f0c35a6c compatibility: stale Bundles2.Hash from older patch still recognized & restores cleanly (both tail and non-tail).
        File.WriteAllBytes(ggpkFile, originalGgpk);
        File.WriteAllText(ini, originalConfig);
        var legacyPatchStore = Path.Combine(root, "legacy-hash-cache");
        var legacyPatchTx = new GameTransaction(game, legacyPatchStore, ini, () => true);
        request["storageRoot"] = legacyPatchStore;
        Program.Apply(request, legacyPatchTx);
        using (var rw = GgpkArchive.OpenReadWriteExclusive(ggpkFile)) {
            var cur = GgpkArchive.LocateIndex(rw);
            rw.Position = cur.Bundles2.Offset + 16;
            rw.Write(origLoc.Bundles2.Hash);
            rw.Position = cur.Root.Offset + 16;
            rw.Write(origLoc.Root.Hash);
            rw.Flush(true);
        }
        if (!legacyPatchTx.Inspect().Applied)
            throw new InvalidDataException("Legacy stale-hash standalone patch was not recognized as applied");
        legacyPatchTx.Restore();
        if (legacyPatchTx.Inspect().Applied || !File.ReadAllBytes(ggpkFile).AsSpan().SequenceEqual(originalGgpk))
            throw new InvalidDataException("Legacy stale-hash standalone patch failed bit-for-bit tail restore");
        Program.Apply(request, legacyPatchTx);
        using (var rw = GgpkArchive.OpenReadWriteExclusive(ggpkFile)) {
            var cur = GgpkArchive.LocateIndex(rw);
            rw.Position = cur.Bundles2.Offset + 16;
            rw.Write(origLoc.Bundles2.Hash);
            rw.Position = cur.Root.Offset + 16;
            rw.Write(origLoc.Root.Hash);
            rw.Position = origLoc.Bundles2.Offset + 4;
            Span<byte> freeTag = stackalloc byte[4];
            BinaryPrimitives.WriteInt32LittleEndian(freeTag, GgpkArchive.TagFree);
            rw.Write(freeTag);
            rw.Flush(true);
        }
        legacyPatchTx.Restore();
        using (var s = GgpkArchive.OpenReadShared(ggpkFile)) {
            GgpkArchive.VerifyAllDirectoryHashes(s);
            var restoredLegacyLoc = GgpkArchive.LocateIndex(s);
            if (!restoredLegacyLoc.Bundles2.Hash.AsSpan().SequenceEqual(origLoc.Bundles2.Hash) ||
                !restoredLegacyLoc.Root.Hash.AsSpan().SequenceEqual(origLoc.Root.Hash))
                throw new InvalidDataException("Legacy stale-hash non-tail AppendRestore did not restore Merkle hashes");
        }

        // 13. Dual-install isolation: Steam + Standalone sharing ONE production_Config.ini.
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

        return 13;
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
