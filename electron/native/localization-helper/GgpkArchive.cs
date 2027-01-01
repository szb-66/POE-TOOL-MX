using System.Buffers.Binary;
using System.Runtime.Intrinsics;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using LibBundle3;
using LibBundledGGPK3;
using LibGGPK3;
using GgpkDirectoryRecord = LibGGPK3.Records.DirectoryRecord;
using GgpkFileRecord = LibGGPK3.Records.FileRecord;
using GgpkTreeNode = LibGGPK3.Records.TreeNode;

namespace LocalizationHelper;

/// <summary>
/// Safe standalone Content.ggpk v3 adapter powered by unmodified upstream LibGGPK3/LibBundledGGPK3 v2.7.5 public APIs.
/// </summary>
internal static class GgpkArchive {
    internal const int TagGgpk = 0x4B504747; // "GGPK"
    internal const int TagPdir = 0x52494450; // "PDIR"
    internal const int TagFile = 0x454C4946; // "FILE"
    internal const int TagFree = 0x45455246; // "FREE"
    internal const uint SupportedVersion = 3;
    internal const int MaxIndexBytes = 512 * 1024 * 1024;
    private static readonly Regex SafeGenerationRegex = new(@"^[A-Za-z0-9_-]{1,80}$", RegexOptions.CultureInvariant);

    internal static uint ComputeNameHash(ReadOnlySpan<char> name) => GgpkTreeNode.GetNameHash(name);

    internal static FileStream OpenReadShared(string ggpkPath) {
        PathSafety.RequireOrdinaryPath(ggpkPath);
        return new FileStream(ggpkPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
    }

    internal static FileStream OpenReadWriteExclusive(string ggpkPath) {
        PathSafety.RequireOrdinaryPath(ggpkPath);
        return new FileStream(ggpkPath, FileMode.Open, FileAccess.ReadWrite, FileShare.None, 128 * 1024, FileOptions.RandomAccess);
    }

    internal static void ProbeExclusiveAccess(string ggpkPath) {
        PathSafety.RequireOrdinaryPath(ggpkPath);
        try {
            using var _ = new FileStream(ggpkPath, FileMode.Open, FileAccess.ReadWrite, FileShare.None);
        } catch (IOException error) {
            int win32 = error.HResult & 0xFFFF;
            if (win32 is 0x0020 or 0x0021) {
                throw new UserError("Content.ggpk 正被其他程序占用（例如游戏、官网更新器或 PackCheck），请关闭相关程序后重试", "ggpk_locked");
            }
            throw;
        }
    }

    internal static GGPK OpenGgpk(Stream stream) {
        if (!stream.CanSeek || stream.Length < 28) {
            throw new InvalidDataException("GGPK file is truncated");
        }
        GGPK ggpk;
        try {
            stream.Position = 0;
            ggpk = new GGPK(stream, leaveOpen: true);
        } catch (Exception error) when (error is GGPKBrokenException or EndOfStreamException or InvalidCastException or ArgumentOutOfRangeException or OverflowException) {
            throw new InvalidDataException("GGPK container header or root directory is invalid", error);
        }
        if (ggpk.Version != SupportedVersion) {
            uint version = ggpk.Version;
            ggpk.Dispose();
            throw new InvalidDataException($"GGPK version {version} is not supported");
        }
        return ggpk;
    }

    internal static (GgpkDirectoryRecord Bundles2, GgpkFileRecord IndexFile) LocateBundles2AndIndex(GGPK ggpk) {
        GgpkDirectoryRecord? bundles2;
        GgpkFileRecord? indexFile;
        try {
            bundles2 = ggpk.Root["Bundles2"] as GgpkDirectoryRecord;
        } catch (Exception error) when (error is GGPKBrokenException or EndOfStreamException or InvalidCastException) {
            throw new InvalidDataException("GGPK failed to read Bundles2 directory", error);
        }
        if (bundles2 == null || !string.Equals(bundles2.Name, "Bundles2", StringComparison.OrdinalIgnoreCase)) {
            throw new InvalidDataException("GGPK missing Bundles2 directory");
        }
        try {
            indexFile = bundles2["_.index.bin"] as GgpkFileRecord;
        } catch (Exception error) when (error is GGPKBrokenException or EndOfStreamException or InvalidCastException) {
            throw new InvalidDataException("GGPK failed to read Bundles2/_.index.bin", error);
        }
        if (indexFile == null || !string.Equals(indexFile.Name, "_.index.bin", StringComparison.OrdinalIgnoreCase)) {
            throw new InvalidDataException("GGPK missing Bundles2/_.index.bin");
        }
        if (indexFile.DataLength < 0 || indexFile.DataLength > MaxIndexBytes) {
            throw new InvalidDataException("GGPK _.index.bin exceeds supported size");
        }
        return (bundles2, indexFile);
    }

    internal static byte[] HashToBytes(Vector256<byte> hash) {
        byte[] result = new byte[32];
        Vector256.CopyTo(hash, result);
        return result;
    }

    internal static byte[] ReadAndVerifyFileBytes(GgpkFileRecord file) {
        byte[] data;
        try {
            data = file.Read();
        } catch (Exception error) when (error is EndOfStreamException or ArgumentOutOfRangeException) {
            throw new InvalidDataException($"GGPK file read truncated for {file.Name}", error);
        }
        Span<byte> expectedHash = stackalloc byte[32];
        Vector256.CopyTo(file.Hash, expectedHash);
        byte[] actualHash = SHA256.HashData(data);
        if (!actualHash.AsSpan().SequenceEqual(expectedHash)) {
            throw new InvalidDataException($"GGPK SHA-256 mismatch for {file.Name}");
        }
        return data;
    }

    internal static byte[] ReadIndexBytes(string ggpkPath, bool validateBundleIndex = true) {
        using var stream = OpenReadShared(ggpkPath);
        using var ggpk = OpenGgpk(stream);
        var (_, indexFile) = LocateBundles2AndIndex(ggpk);
        byte[] bytes = ReadAndVerifyFileBytes(indexFile);
        if (validateBundleIndex) NativeBundleValidation.ValidateCompressedIndex(bytes);
        return bytes;
    }

    internal static Stream OpenBundleStream(string ggpkPath, string relativeBundlePath) {
        NativeBundleValidation.ValidateRelative(relativeBundlePath);
        var stream = OpenReadShared(ggpkPath);
        try {
            using var ggpk = OpenGgpk(stream);
            var (bundles2, _) = LocateBundles2AndIndex(ggpk);
            GgpkTreeNode? node;
            try {
                if (!bundles2.TryFindNode(relativeBundlePath, out node) || node is not GgpkFileRecord file) {
                    throw new InvalidDataException($"GGPK bundle not found: {relativeBundlePath}");
                }
                SubReadStream slice;
                try {
                    slice = new SubReadStream(stream, file.DataOffset, file.DataLength, ownsInner: true);
                } catch (ArgumentOutOfRangeException error) {
                    throw new InvalidDataException($"GGPK file read truncated for {relativeBundlePath}", error);
                }
                try {
                    NativeBundleValidation.ValidateEnvelope(slice);
                    slice.Position = 0;
                    return slice;
                } catch {
                    slice.Dispose();
                    throw;
                }
            } catch (Exception error) when (error is GGPKBrokenException or EndOfStreamException or InvalidCastException or OverflowException) {
                throw new InvalidDataException($"GGPK failed to locate bundle {relativeBundlePath}", error);
            }
        } catch {
            stream.Dispose();
            throw;
        }
    }

    internal static bool HasManagedGeneration(string ggpkPath, string generation) {
        if (!SafeGenerationRegex.IsMatch(generation)) return false;
        using var stream = OpenReadShared(ggpkPath);
        using var ggpk = OpenGgpk(stream);
        var (bundles2, _) = LocateBundles2AndIndex(ggpk);
        return bundles2.TryFindNode($"PoEHelper/{generation}", out var node) && node is GgpkDirectoryRecord;
    }

    private static void RemoveManagedGenerationNode(GgpkDirectoryRecord bundles2, string generation) {
        if (!SafeGenerationRegex.IsMatch(generation)) return;
        if (bundles2["PoEHelper"] is not GgpkDirectoryRecord poeHelper) return;
        if (poeHelper[generation] is GgpkTreeNode genNode) {
            genNode.Remove();
        }
        if (poeHelper.Count == 0) {
            poeHelper.Remove();
        }
    }

    /// <summary>
    /// Applies managed bundles and candidate _.index.bin through upstream LibGGPK3 v2.7.5 public APIs.
    /// Writes new managed bundles and flushes BEFORE replacing _.index.bin; removes previous generation only AFTER commit.
    /// </summary>
    internal static void ApplyPatch(
        string ggpkPath,
        string expectedCurrentIndexHash,
        string generation,
        IReadOnlyList<(string RelativeUnderGen, byte[] Bytes)> bundleFiles,
        byte[] candidateIndexBytes,
        IEnumerable<string>? previousGenerationsToRemove = null,
        Action? beforeIndexWrite = null) {
        if (!SafeGenerationRegex.IsMatch(generation)) {
            throw new UserError("补丁事务标识无效");
        }
        using var rw = OpenReadWriteExclusive(ggpkPath);
        using var ggpk = OpenGgpk(rw);
        var (bundles2, indexFile) = LocateBundles2AndIndex(ggpk);
        byte[] liveIndexBytes = ReadAndVerifyFileBytes(indexFile);
        if (Program.Hash(liveIndexBytes) != expectedCurrentIndexHash) {
            throw new UserError("提交前 Content.ggpk 索引发生变化，未提交索引");
        }

        foreach (var (relative, bytes) in bundleFiles) {
            NativeBundleValidation.ValidateRelative(relative);
            string targetPath = $"PoEHelper/{generation}/{relative}";
            bundles2.FindOrAddFile(targetPath, out var bundleRecord, bytes.Length);
            bundleRecord.Write(bytes);
        }
        ggpk.Flush();
        rw.Flush(true);

        beforeIndexWrite?.Invoke();

        indexFile.Write(candidateIndexBytes);
        ggpk.Flush();
        rw.Flush(true);

        if (previousGenerationsToRemove != null) {
            var distinctGenerations = previousGenerationsToRemove
                .Where(g => !string.IsNullOrWhiteSpace(g) &&
                    SafeGenerationRegex.IsMatch(g) &&
                    !string.Equals(g, generation, StringComparison.OrdinalIgnoreCase))
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToArray();
            if (distinctGenerations.Length > 0) {
                bool removedAny = false;
                foreach (string prevGen in distinctGenerations) {
                    if (!ManagedPatchIndex.ReferencesAnyGeneration(candidateIndexBytes, [prevGen])) {
                        RemoveManagedGenerationNode(bundles2, prevGen);
                        removedAny = true;
                    }
                }
                if (removedAny) {
                    ggpk.Flush();
                    rw.Flush(true);
                }
            }
        }
    }

    /// <summary>
    /// Restores a verified _.index.bin via upstream LibGGPK3 v2.7.5 public APIs and removes unreferenced managed generations.
    /// </summary>
    internal static void RestoreIndex(
        string ggpkPath,
        string expectedCurrentIndexHash,
        byte[] targetIndexBytes,
        IEnumerable<string> generationsToRemove) {
        using var rw = OpenReadWriteExclusive(ggpkPath);
        using var ggpk = OpenGgpk(rw);
        var (bundles2, indexFile) = LocateBundles2AndIndex(ggpk);
        byte[] liveIndexBytes = ReadAndVerifyFileBytes(indexFile);
        if (Program.Hash(liveIndexBytes) != expectedCurrentIndexHash) {
            throw new UserError("恢复前 Content.ggpk 索引发生变化，未执行恢复");
        }

        indexFile.Write(targetIndexBytes);
        ggpk.Flush();
        rw.Flush(true);

        var distinctGenerations = generationsToRemove
            .Where(g => !string.IsNullOrWhiteSpace(g) && SafeGenerationRegex.IsMatch(g))
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToArray();
        if (distinctGenerations.Length > 0) {
            foreach (string gen in distinctGenerations) {
                if (!ManagedPatchIndex.ReferencesAnyGeneration(targetIndexBytes, [gen])) {
                    RemoveManagedGenerationNode(bundles2, gen);
                }
            }
            ggpk.Flush();
            rw.Flush(true);
        }
    }

    /// <summary>
    /// Removes an unreferenced managed generation after a pre-commit interrupted write without touching _.index.bin.
    /// </summary>
    internal static void RemoveUnreferencedGeneration(string ggpkPath, string expectedCurrentIndexHash, string generation) {
        if (!SafeGenerationRegex.IsMatch(generation)) return;
        using var rw = OpenReadWriteExclusive(ggpkPath);
        using var ggpk = OpenGgpk(rw);
        var (bundles2, indexFile) = LocateBundles2AndIndex(ggpk);
        byte[] liveIndexBytes = ReadAndVerifyFileBytes(indexFile);
        if (Program.Hash(liveIndexBytes) != expectedCurrentIndexHash) {
            throw new UserError("事务回滚前 Content.ggpk 索引发生变化，已停止操作");
        }
        if (ManagedPatchIndex.ReferencesAnyGeneration(liveIndexBytes, [generation])) {
            throw new UserError("目标受管补丁仍被当前索引引用，拒绝清理");
        }
        RemoveManagedGenerationNode(bundles2, generation);
        ggpk.Flush();
        rw.Flush(true);
    }

    /// <summary>
    /// Verifies live Content.ggpk readback using upstream LibBundledGGPK3.BundledGGPK on a fresh read-only stream.
    /// </summary>
    internal static void VerifyBundledReadback(
        string ggpkPath,
        string expectedIndexHash,
        IReadOnlyDictionary<string, byte[]>? expectedOutputs = null) {
        using var stream = OpenReadShared(ggpkPath);
        if (!stream.CanSeek || stream.Length < 28) {
            throw new InvalidDataException("GGPK file is truncated");
        }
        BundledGGPK bundled;
        try {
            bundled = new BundledGGPK(stream, leaveOpen: true, parsePathsInIndex: false);
        } catch (DirectoryNotFoundException error) {
            throw new InvalidDataException("GGPK missing Bundles2 directory", error);
        } catch (FileNotFoundException error) {
            throw new InvalidDataException("GGPK missing Bundles2/_.index.bin", error);
        } catch (Exception error) when (error is GGPKBrokenException or EndOfStreamException or InvalidCastException or ArgumentOutOfRangeException or OverflowException) {
            throw new InvalidDataException("GGPK container header or root directory is invalid", error);
        }
        using var _ = bundled;
        if (bundled.Version != SupportedVersion) {
            throw new InvalidDataException($"GGPK version {bundled.Version} is not supported");
        }
        var (_, indexFile) = LocateBundles2AndIndex(bundled);
        byte[] liveIndex = ReadAndVerifyFileBytes(indexFile);
        if (Program.Hash(liveIndex) != expectedIndexHash) {
            throw new InvalidDataException("Candidate readback mismatch");
        }
        if (expectedOutputs != null) {
            foreach (var pair in expectedOutputs) {
                if (!bundled.Index.TryGetFile(pair.Key, out var record) ||
                    !record.Read().Span.SequenceEqual(pair.Value)) {
                    throw new InvalidDataException("Candidate readback mismatch");
                }
            }
        }
    }

    // --- Synthetic GGPK v3 builder (for isolated self-tests with no real game install) ---

    private sealed class DirBuilder(string name) {
        public string Name { get; } = name;
        public Dictionary<string, DirBuilder> Subdirs { get; } = new(StringComparer.OrdinalIgnoreCase);
        public Dictionary<string, byte[]> Files { get; } = new(StringComparer.OrdinalIgnoreCase);
    }

    private static (long Offset, byte[] Hash) WriteFileRecord(Stream stream, string name, ReadOnlySpan<byte> data) {
        long offset = stream.Position;
        byte[] hash = SHA256.HashData(data);
        uint length = checked((uint)(44L + ((long)name.Length + 1L) * 2L + data.Length));
        Span<byte> head = stackalloc byte[44];
        BinaryPrimitives.WriteUInt32LittleEndian(head, length);
        BinaryPrimitives.WriteInt32LittleEndian(head.Slice(4, 4), TagFile);
        BinaryPrimitives.WriteInt32LittleEndian(head.Slice(8, 4), name.Length + 1);
        hash.CopyTo(head.Slice(12, 32));
        stream.Write(head);
        WriteUtf16NullTerminated(stream, name);
        stream.Write(data);
        return (offset, hash);
    }

    private static (long Offset, byte[] Hash) WriteDirectoryRecord(Stream stream, string name, List<(uint NameHash, long Offset, byte[] ChildHash)> children) {
        children.Sort(static (a, b) => a.NameHash.CompareTo(b.NameHash));
        byte[] combined = new byte[children.Count * 32];
        for (int i = 0; i < children.Count; i++) {
            children[i].ChildHash.CopyTo(combined, i * 32);
        }
        byte[] hash = SHA256.HashData(combined);
        long offset = stream.Position;
        uint length = checked((uint)(48L + ((long)name.Length + 1L) * 2L + (long)children.Count * 12L));
        Span<byte> head = stackalloc byte[48];
        BinaryPrimitives.WriteUInt32LittleEndian(head, length);
        BinaryPrimitives.WriteInt32LittleEndian(head.Slice(4, 4), TagPdir);
        BinaryPrimitives.WriteInt32LittleEndian(head.Slice(8, 4), name.Length + 1);
        BinaryPrimitives.WriteInt32LittleEndian(head.Slice(12, 4), children.Count);
        hash.CopyTo(head.Slice(16, 32));
        stream.Write(head);
        WriteUtf16NullTerminated(stream, name);
        Span<byte> entryBuf = stackalloc byte[12];
        foreach (var child in children) {
            BinaryPrimitives.WriteUInt32LittleEndian(entryBuf, child.NameHash);
            BinaryPrimitives.WriteInt64LittleEndian(entryBuf.Slice(4, 8), child.Offset);
            stream.Write(entryBuf);
        }
        return (offset, hash);
    }

    private static void WriteUtf16NullTerminated(Stream stream, string text) {
        if (text.Length > 0) stream.Write(Encoding.Unicode.GetBytes(text));
        Span<byte> nul = stackalloc byte[2];
        nul[0] = 0; nul[1] = 0;
        stream.Write(nul);
    }

    private static (long Offset, byte[] Hash) WriteDirectoryTree(Stream stream, DirBuilder builder) {
        var entries = new List<(uint NameHash, long Offset, byte[] ChildHash)>(builder.Subdirs.Count + builder.Files.Count);
        foreach (var sub in builder.Subdirs.Values) {
            var (subOffset, subHash) = WriteDirectoryTree(stream, sub);
            entries.Add((ComputeNameHash(sub.Name), subOffset, subHash));
        }
        foreach (var pair in builder.Files) {
            var (fileOffset, fileHash) = WriteFileRecord(stream, pair.Key, pair.Value);
            entries.Add((ComputeNameHash(pair.Key), fileOffset, fileHash));
        }
        return WriteDirectoryRecord(stream, builder.Name, entries);
    }

    /// <summary>Builds a minimal, spec-compliant GGPK v3 container (including ggdh and FREE chain) for self-tests.</summary>
    internal static byte[] BuildSyntheticGgpk(byte[] indexBytes, IReadOnlyList<(string RelativePath, byte[] Bytes)>? bundles = null) {
        using var ms = new MemoryStream();
        ms.Write(new byte[28]);
        long firstFreeOffset = ms.Position;
        byte[] free1 = new byte[50];
        BinaryPrimitives.WriteUInt32LittleEndian(free1, (uint)free1.Length);
        BinaryPrimitives.WriteInt32LittleEndian(free1.AsSpan(4, 4), TagFree);
        ms.Write(free1);

        var (gatewayOffset, gatewayHash) = WriteFileRecord(ms, "gateway_list.txt", Encoding.UTF8.GetBytes("Singapore\n"));
        var bundles2Builder = new DirBuilder("Bundles2");
        bundles2Builder.Files["_.index.bin"] = indexBytes;
        bundles2Builder.Files["ggdh"] = new byte[32];
        if (bundles != null) {
            foreach (var (rel, data) in bundles) {
                NativeBundleValidation.ValidateRelative(rel);
                string[] parts = rel.Split('/');
                var cur = bundles2Builder;
                for (int i = 0; i < parts.Length - 1; i++) {
                    if (!cur.Subdirs.TryGetValue(parts[i], out var next)) {
                        next = new DirBuilder(parts[i]);
                        cur.Subdirs[parts[i]] = next;
                    }
                    cur = next;
                }
                cur.Files[parts[^1]] = data;
            }
        }
        var (bundles2Offset, bundles2Hash) = WriteDirectoryTree(ms, bundles2Builder);
        var rootEntries = new List<(uint NameHash, long Offset, byte[] ChildHash)> {
            (ComputeNameHash("gateway_list.txt"), gatewayOffset, gatewayHash),
            (ComputeNameHash("Bundles2"), bundles2Offset, bundles2Hash)
        };
        var (rootOffset, _) = WriteDirectoryRecord(ms, "", rootEntries);

        long tailFreeOffset = ms.Position;
        byte[] freeTail = new byte[64];
        BinaryPrimitives.WriteUInt32LittleEndian(freeTail, (uint)freeTail.Length);
        BinaryPrimitives.WriteInt32LittleEndian(freeTail.AsSpan(4, 4), TagFree);
        BinaryPrimitives.WriteInt64LittleEndian(freeTail.AsSpan(8, 8), 0);
        ms.Write(freeTail);

        ms.Position = firstFreeOffset + 8;
        Span<byte> nextPtr = stackalloc byte[8];
        BinaryPrimitives.WriteInt64LittleEndian(nextPtr, tailFreeOffset);
        ms.Write(nextPtr);

        ms.Position = 0;
        Span<byte> header = stackalloc byte[28];
        BinaryPrimitives.WriteUInt32LittleEndian(header, 28);
        BinaryPrimitives.WriteInt32LittleEndian(header.Slice(4, 4), TagGgpk);
        BinaryPrimitives.WriteUInt32LittleEndian(header.Slice(8, 4), SupportedVersion);
        BinaryPrimitives.WriteInt64LittleEndian(header.Slice(12, 8), rootOffset);
        BinaryPrimitives.WriteInt64LittleEndian(header.Slice(20, 8), firstFreeOffset);
        ms.Write(header);
        return ms.ToArray();
    }

    internal static int SelfTest(string directory) {
        var root = Path.Combine(Path.GetFullPath(directory), "ggpk-validation-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try {
            if (ComputeNameHash("Bundles2") != 0xa28a8828u ||
                ComputeNameHash("_.index.bin") != 0xcf569b5fu ||
                ComputeNameHash("gateway_list.txt") != 0x0a05986fu ||
                ComputeNameHash("Art") != 0x29bc203eu ||
                ComputeNameHash("D3D12") != 0xd9a10b90u) {
                throw new InvalidDataException("GGPK MurmurHash2 self-test mismatch");
            }

            byte[] emptyIndex = NativeBundleValidation.BuildEmptyIndexEnvelope();
            byte[] ggpkBytes = BuildSyntheticGgpk(emptyIndex, [("fixture.bundle.bin", NativeBundleValidation.BuildRawEnvelope([1, 2, 3, 4]))]);
            string ggpkPath = Path.Combine(root, "Content.ggpk");
            File.WriteAllBytes(ggpkPath, ggpkBytes);

            byte[] readBack = ReadIndexBytes(ggpkPath);
            if (!readBack.AsSpan().SequenceEqual(emptyIndex)) throw new InvalidDataException("GGPK synthetic index readback mismatch");
            using (var bundleStream = OpenBundleStream(ggpkPath, "fixture.bundle.bin")) {
                if (bundleStream.Length <= 60) throw new InvalidDataException("GGPK bundle stream invalid");
            }

            // Reject truncated GGPK (< 28 bytes).
            string truncatedPath = Path.Combine(root, "truncated.ggpk");
            File.WriteAllBytes(truncatedPath, ggpkBytes[..12]);
            bool rejected = false;
            try { ReadIndexBytes(truncatedPath); } catch (InvalidDataException err) when (err.Message == "GGPK file is truncated") { rejected = true; }
            if (!rejected) throw new InvalidDataException("GGPK accepted truncated file");

            // Reject invalid GGPK magic header.
            string badHeaderPath = Path.Combine(root, "bad-header.ggpk");
            byte[] badHeaderBytes = (byte[])ggpkBytes.Clone();
            badHeaderBytes[4] ^= 0xFF;
            File.WriteAllBytes(badHeaderPath, badHeaderBytes);
            rejected = false;
            try { ReadIndexBytes(badHeaderPath); } catch (InvalidDataException err) when (err.Message.StartsWith("GGPK container header", StringComparison.Ordinal)) { rejected = true; }
            if (!rejected) throw new InvalidDataException("GGPK accepted corrupted header");

            // Reject missing bundle referenced by path.
            rejected = false;
            try { using var _ = OpenBundleStream(ggpkPath, "missing.bundle.bin"); } catch (InvalidDataException err) when (err.Message.StartsWith("GGPK bundle not found:", StringComparison.Ordinal)) { rejected = true; }
            if (!rejected) throw new InvalidDataException("GGPK accepted missing bundle path");

            // Reject unsupported version != 3.
            string badVer = Path.Combine(root, "bad-ver.ggpk");
            byte[] badVerBytes = (byte[])ggpkBytes.Clone();
            BinaryPrimitives.WriteUInt32LittleEndian(badVerBytes.AsSpan(8, 4), 4);
            File.WriteAllBytes(badVer, badVerBytes);
            rejected = false;
            try { ReadIndexBytes(badVer); } catch (InvalidDataException err) when (err.Message.StartsWith("GGPK version ", StringComparison.Ordinal)) { rejected = true; }
            if (!rejected) throw new InvalidDataException("GGPK accepted version 4");

            // Reject tampered _.index.bin data (FILE SHA-256 mismatch).
            long indexDataOffset;
            byte[] origRootHash;
            byte[] origBundles2Hash;
            using (var s = OpenReadShared(ggpkPath))
            using (var g = OpenGgpk(s)) {
                var (b2, idx) = LocateBundles2AndIndex(g);
                indexDataOffset = idx.DataOffset;
                origRootHash = HashToBytes(g.Root.Hash);
                origBundles2Hash = HashToBytes(b2.Hash);
            }
            string tampered = Path.Combine(root, "tampered.ggpk");
            byte[] tamperedBytes = (byte[])ggpkBytes.Clone();
            tamperedBytes[indexDataOffset] ^= 0xFF;
            File.WriteAllBytes(tampered, tamperedBytes);
            rejected = false;
            try { ReadIndexBytes(tampered); } catch (InvalidDataException) { rejected = true; }
            if (!rejected) throw new InvalidDataException("GGPK accepted tampered index bytes");

            // ApplyPatch via LibGGPK3 v2.7.5 public API: writes managed bundle, preserves ggdh & Root/Bundles2 hashes, readback via BundledGGPK.
            byte[] patchBundle = NativeBundleValidation.BuildRawEnvelope([9, 8, 7]);
            ApplyPatch(ggpkPath, Program.Hash(emptyIndex), "g-test1", [("0.bundle.bin", patchBundle)], emptyIndex);
            VerifyBundledReadback(ggpkPath, Program.Hash(emptyIndex));
            using (var s = OpenReadShared(ggpkPath))
            using (var g = OpenGgpk(s)) {
                var (b2, _) = LocateBundles2AndIndex(g);
                byte[] afterRootHash = HashToBytes(g.Root.Hash);
                byte[] afterBundles2Hash = HashToBytes(b2.Hash);
                if (!afterRootHash.AsSpan().SequenceEqual(origRootHash) || !afterBundles2Hash.AsSpan().SequenceEqual(origBundles2Hash))
                    throw new InvalidDataException("LibGGPK3 public API unexpectedly altered Root/Bundles2 hash");
                if (!b2.TryFindNode("ggdh", out var ggdhNode) || ggdhNode is not GgpkFileRecord ggdh || ggdh.DataLength != 32)
                    throw new InvalidDataException("LibGGPK3 ApplyPatch lost ggdh entry");
                if (!b2.TryFindNode("PoEHelper/g-test1/0.bundle.bin", out var managedNode) || managedNode is not GgpkFileRecord mf)
                    throw new InvalidDataException("LibGGPK3 ApplyPatch missing managed bundle");
                if (!ReadAndVerifyFileBytes(mf).AsSpan().SequenceEqual(patchBundle))
                    throw new InvalidDataException("LibGGPK3 ApplyPatch managed bundle payload mismatch");
            }

            // RestoreIndex via LibGGPK3 public API: removes PoEHelper/g-test1 and empty PoEHelper directory, preserves pristine index & ggdh.
            RestoreIndex(ggpkPath, Program.Hash(emptyIndex), emptyIndex, ["g-test1"]);
            VerifyBundledReadback(ggpkPath, Program.Hash(emptyIndex));
            using (var s = OpenReadShared(ggpkPath))
            using (var g = OpenGgpk(s)) {
                var (b2, _) = LocateBundles2AndIndex(g);
                if (b2["PoEHelper"] != null)
                    throw new InvalidDataException("LibGGPK3 RestoreIndex left empty PoEHelper directory");
                if (!b2.TryFindNode("ggdh", out _))
                    throw new InvalidDataException("LibGGPK3 RestoreIndex lost ggdh");
            }

            return 10;
        } finally {
            if (Directory.Exists(root) && Path.GetFileName(root).StartsWith("ggpk-validation-", StringComparison.Ordinal)) {
                if (OperatingSystem.IsWindows()) Microsoft.VisualBasic.FileIO.FileSystem.DeleteDirectory(root, Microsoft.VisualBasic.FileIO.UIOption.OnlyErrorDialogs, Microsoft.VisualBasic.FileIO.RecycleOption.SendToRecycleBin);
                else Directory.Delete(root, true);
            }
        }
    }
}

/// <summary>Read-only, bounded view over a byte range inside a larger file stream.</summary>
internal sealed class SubReadStream : Stream {
    private readonly Stream inner;
    private readonly long start;
    private readonly long length;
    private readonly bool ownsInner;
    private long position;

    public SubReadStream(Stream inner, long start, long length, bool ownsInner) {
        if (start < 0 || length < 0 || start + length > inner.Length) throw new ArgumentOutOfRangeException(nameof(length));
        this.inner = inner;
        this.start = start;
        this.length = length;
        this.ownsInner = ownsInner;
    }

    public override bool CanRead => true;
    public override bool CanSeek => true;
    public override bool CanWrite => false;
    public override long Length => length;
    public override long Position {
        get => position;
        set {
            if (value < 0 || value > length) throw new ArgumentOutOfRangeException(nameof(value));
            position = value;
        }
    }

    public override int Read(byte[] buffer, int offset, int count) => Read(buffer.AsSpan(offset, count));

    public override int Read(Span<byte> buffer) {
        long remaining = length - position;
        if (remaining <= 0) return 0;
        int toRead = (int)Math.Min(buffer.Length, remaining);
        inner.Position = start + position;
        int read = inner.Read(buffer[..toRead]);
        position += read;
        return read;
    }

    public override long Seek(long offset, SeekOrigin origin) {
        long target = origin switch {
            SeekOrigin.Begin => offset,
            SeekOrigin.Current => position + offset,
            SeekOrigin.End => length + offset,
            _ => throw new ArgumentOutOfRangeException(nameof(origin))
        };
        if (target < 0 || target > length) throw new IOException("Seek out of SubReadStream bounds");
        position = target;
        return position;
    }

    public override void Flush() { }
    public override void SetLength(long value) => throw new NotSupportedException();
    public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();

    protected override void Dispose(bool disposing) {
        if (disposing && ownsInner) inner.Dispose();
        base.Dispose(disposing);
    }
}

internal sealed class GgpkReadOnlyBundleFactory(string ggpkPath) : IBundleFactory {
    public Bundle GetBundle(LibBundle3.Records.BundleRecord record) => new(GgpkArchive.OpenBundleStream(ggpkPath, record.Path), false, record);
    public Stream CreateBundle(string path) => throw new InvalidOperationException("Read-only GGPK scan");
    public bool DeleteBundle(string path) => throw new InvalidOperationException("Read-only GGPK scan");
}

internal sealed class GgpkStageBundleFactory(string ggpkPath, string stage, string prefix) : IBundleFactory {
    private string Safe(string relative) {
        if (!relative.StartsWith(prefix, StringComparison.Ordinal) || relative.Contains("..") || relative.Contains('\\'))
            throw new InvalidDataException("Invalid managed bundle path");
        return Path.Combine(stage, relative.Replace('/', Path.DirectorySeparatorChar));
    }
    public Bundle GetBundle(LibBundle3.Records.BundleRecord record) => record.Path.StartsWith(prefix, StringComparison.Ordinal)
        ? new(NativeBundleValidation.OpenRead(Safe(record.Path)), false, record)
        : new(GgpkArchive.OpenBundleStream(ggpkPath, record.Path), false, record);
    public Stream CreateBundle(string path) {
        string target = Safe(path);
        Directory.CreateDirectory(Path.GetDirectoryName(target)!);
        return File.Create(target);
    }
    public bool DeleteBundle(string path) => throw new InvalidOperationException("Candidate bundle deletion disabled");
}
