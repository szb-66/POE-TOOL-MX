using System.Buffers.Binary;
using System.Security.Cryptography;
using System.Text;
using LibBundle3;

namespace LocalizationHelper;

/// <summary>Safe, bounds-checked GGPK v3 reader and append-only WAL-friendly writer for standalone PoE installations.</summary>
internal static class GgpkArchive {
    internal const int TagGgpk = 0x4B504747; // "GGPK"
    internal const int TagPdir = 0x52494450; // "PDIR"
    internal const int TagFile = 0x454C4946; // "FILE"
    internal const int TagFree = 0x45455246; // "FREE"
    internal const uint SupportedVersion = 3;
    internal const int MaxIndexBytes = 512 * 1024 * 1024;
    private const int MaxDirectoryEntries = 500_000;
    private const int MaxNameChars = 1024;
    private const int MaxPathDepth = 16;

    internal readonly record struct DirEntry(uint NameHash, long Offset);
    internal sealed record Header(uint Version, long RootOffset, long FirstFreeOffset, long FileLength);
    internal sealed record DirectoryNode(long Offset, uint Length, string Name, byte[] Hash, long EntriesOffset, DirEntry[] Entries);
    internal sealed record FileNode(long Offset, uint Length, string Name, byte[] Hash, long DataOffset, int DataLength);
    internal sealed record IndexLocation(
        Header Header,
        DirectoryNode Root,
        int RootBundles2EntryIndex,
        long RootBundles2EntryOffsetPosition,
        DirectoryNode Bundles2,
        FileNode IndexFile);
    internal sealed record PatchWriteResult(
        long RootBundles2EntryOffsetPosition,
        long BeforeBundles2Offset,
        long NewBundles2Offset,
        long NewIndexRecordOffset,
        long NewIndexDataOffset,
        int NewIndexDataLength,
        long FinalGgpkLength);

    internal static readonly uint Bundles2NameHash = ComputeNameHash("Bundles2");
    internal static readonly uint IndexFileNameHash = ComputeNameHash("_.index.bin");
    internal static readonly uint PoeHelperNameHash = ComputeNameHash("PoEHelper");

    internal static uint ComputeNameHash(ReadOnlySpan<char> name) {
        if (name.Length > MaxNameChars) throw new InvalidDataException("GGPK entry name exceeds supported length");
        Span<char> lower = name.Length <= 256 ? stackalloc char[name.Length] : new char[name.Length];
        int written = name.ToLowerInvariant(lower);
        byte[] bytes = Encoding.Unicode.GetBytes(lower[..written].ToArray());
        return MurmurHash2(bytes, 0);
    }

    internal static uint MurmurHash2(ReadOnlySpan<byte> data, uint seed = 0) {
        const uint m = 0x5BD1E995u;
        const int r = 24;
        unchecked {
            uint h = seed ^ (uint)data.Length;
            int i = 0;
            while (i + 4 <= data.Length) {
                uint k = BinaryPrimitives.ReadUInt32LittleEndian(data.Slice(i, 4));
                k *= m;
                k ^= k >> r;
                k *= m;
                h = (h * m) ^ k;
                i += 4;
            }
            int remaining = data.Length - i;
            if (remaining > 0) {
                uint tail = 0;
                for (int b = 0; b < remaining; b++) tail |= (uint)data[i + b] << (b * 8);
                h = (h ^ tail) * m;
            }
            h ^= h >> 13;
            h *= m;
            h ^= h >> 15;
            return h;
        }
    }

    internal static FileStream OpenReadShared(string ggpkPath) {
        PathSafety.RequireOrdinaryPath(ggpkPath);
        return new FileStream(ggpkPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
    }

    internal static FileStream OpenReadWriteExclusive(string ggpkPath) {
        PathSafety.RequireOrdinaryPath(ggpkPath);
        return new FileStream(ggpkPath, FileMode.Open, FileAccess.ReadWrite, FileShare.None, 128 * 1024, FileOptions.WriteThrough);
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

    private static void Require(bool condition, string message) {
        if (!condition) throw new InvalidDataException("GGPK " + message);
    }

    internal static Header ReadHeader(Stream stream) {
        Require(stream.CanSeek && stream.Length >= 28, "file is truncated");
        stream.Position = 0;
        Span<byte> header = stackalloc byte[28];
        stream.ReadExactly(header);
        uint length = BinaryPrimitives.ReadUInt32LittleEndian(header);
        int tag = BinaryPrimitives.ReadInt32LittleEndian(header.Slice(4, 4));
        uint version = BinaryPrimitives.ReadUInt32LittleEndian(header.Slice(8, 4));
        long rootOffset = BinaryPrimitives.ReadInt64LittleEndian(header.Slice(12, 8));
        long freeOffset = BinaryPrimitives.ReadInt64LittleEndian(header.Slice(20, 8));
        Require(tag == TagGgpk && length == 28, "header tag or length invalid");
        Require(version == SupportedVersion, $"version {version} is not supported");
        Require(rootOffset >= 28 && rootOffset < stream.Length, "root offset out of bounds");
        Require(freeOffset == 0 || (freeOffset >= 28 && freeOffset < stream.Length), "free list offset out of bounds");
        return new Header(version, rootOffset, freeOffset, stream.Length);
    }

    internal static DirectoryNode ReadDirectory(Stream stream, long offset) {
        Require(offset >= 28 && offset + 48 <= stream.Length, "directory offset out of bounds");
        stream.Position = offset;
        Span<byte> head = stackalloc byte[48];
        stream.ReadExactly(head);
        uint length = BinaryPrimitives.ReadUInt32LittleEndian(head);
        int tag = BinaryPrimitives.ReadInt32LittleEndian(head.Slice(4, 4));
        int nameLength = BinaryPrimitives.ReadInt32LittleEndian(head.Slice(8, 4));
        int entryCount = BinaryPrimitives.ReadInt32LittleEndian(head.Slice(12, 4));
        Require(tag == TagPdir, "record is not PDIR");
        Require(nameLength >= 1 && nameLength <= MaxNameChars + 1, "directory name length invalid");
        Require(entryCount >= 0 && entryCount <= MaxDirectoryEntries, "directory entry count invalid");
        long expectedLength = 48L + (long)nameLength * 2L + (long)entryCount * 12L;
        Require(length == expectedLength && offset + expectedLength <= stream.Length, "directory record length mismatch");
        byte[] hash = head.Slice(16, 32).ToArray();
        byte[] nameBytes = new byte[nameLength * 2];
        stream.ReadExactly(nameBytes);
        Require(BinaryPrimitives.ReadUInt16LittleEndian(nameBytes.AsSpan((nameLength - 1) * 2, 2)) == 0, "directory name missing null terminator");
        string name = Encoding.Unicode.GetString(nameBytes, 0, (nameLength - 1) * 2);
        long entriesOffset = offset + 48L + (long)nameLength * 2L;
        byte[] entriesRaw = new byte[entryCount * 12];
        if (entriesRaw.Length > 0) stream.ReadExactly(entriesRaw);
        var entries = new DirEntry[entryCount];
        uint previousHash = 0;
        for (int i = 0; i < entryCount; i++) {
            uint nameHash = BinaryPrimitives.ReadUInt32LittleEndian(entriesRaw.AsSpan(i * 12, 4));
            long childOffset = BinaryPrimitives.ReadInt64LittleEndian(entriesRaw.AsSpan(i * 12 + 4, 8));
            Require(i == 0 || nameHash > previousHash, "directory entries are not strictly sorted");
            Require(childOffset >= 28 && childOffset < stream.Length, "directory child offset out of bounds");
            entries[i] = new DirEntry(nameHash, childOffset);
            previousHash = nameHash;
        }
        return new DirectoryNode(offset, length, name, hash, entriesOffset, entries);
    }

    internal static FileNode ReadFileHeader(Stream stream, long offset) {
        Require(offset >= 28 && offset + 44 <= stream.Length, "file offset out of bounds");
        stream.Position = offset;
        Span<byte> head = stackalloc byte[44];
        stream.ReadExactly(head);
        uint length = BinaryPrimitives.ReadUInt32LittleEndian(head);
        int tag = BinaryPrimitives.ReadInt32LittleEndian(head.Slice(4, 4));
        int nameLength = BinaryPrimitives.ReadInt32LittleEndian(head.Slice(8, 4));
        Require(tag == TagFile, "record is not FILE");
        Require(nameLength >= 1 && nameLength <= MaxNameChars + 1, "file name length invalid");
        long headerSize = 44L + (long)nameLength * 2L;
        Require(length >= headerSize && offset + length <= stream.Length, "file record length out of bounds");
        byte[] hash = head.Slice(12, 32).ToArray();
        byte[] nameBytes = new byte[nameLength * 2];
        stream.ReadExactly(nameBytes);
        Require(BinaryPrimitives.ReadUInt16LittleEndian(nameBytes.AsSpan((nameLength - 1) * 2, 2)) == 0, "file name missing null terminator");
        string name = Encoding.Unicode.GetString(nameBytes, 0, (nameLength - 1) * 2);
        long dataLengthLong = length - headerSize;
        Require(dataLengthLong >= 0 && dataLengthLong <= int.MaxValue, "file data length exceeds supported limit");
        return new FileNode(offset, length, name, hash, offset + headerSize, (int)dataLengthLong);
    }

    internal static int FindEntryIndex(DirectoryNode directory, uint nameHash) {
        int lo = 0, hi = directory.Entries.Length - 1;
        while (lo <= hi) {
            int mid = lo + ((hi - lo) >> 1);
            uint candidate = directory.Entries[mid].NameHash;
            if (candidate == nameHash) return mid;
            if (candidate < nameHash) lo = mid + 1;
            else hi = mid - 1;
        }
        return -1;
    }

    internal static bool TryFindFile(Stream stream, DirectoryNode baseDirectory, string relativePath, out FileNode? file) {
        file = null;
        NativeBundleValidation.ValidateRelative(relativePath);
        string[] parts = relativePath.Split('/');
        if (parts.Length == 0 || parts.Length > MaxPathDepth) throw new InvalidDataException("GGPK path depth invalid");
        DirectoryNode current = baseDirectory;
        for (int i = 0; i < parts.Length - 1; i++) {
            uint hash = ComputeNameHash(parts[i]);
            int index = FindEntryIndex(current, hash);
            if (index < 0) return false;
            var next = ReadDirectory(stream, current.Entries[index].Offset);
            if (!string.Equals(next.Name, parts[i], StringComparison.OrdinalIgnoreCase)) return false;
            current = next;
        }
        string fileName = parts[^1];
        int fileIndex = FindEntryIndex(current, ComputeNameHash(fileName));
        if (fileIndex < 0) return false;
        var candidate = ReadFileHeader(stream, current.Entries[fileIndex].Offset);
        if (!string.Equals(candidate.Name, fileName, StringComparison.OrdinalIgnoreCase)) return false;
        file = candidate;
        return true;
    }

    internal static IndexLocation LocateIndex(Stream stream) {
        var header = ReadHeader(stream);
        var root = ReadDirectory(stream, header.RootOffset);
        int bundles2Idx = FindEntryIndex(root, Bundles2NameHash);
        Require(bundles2Idx >= 0, "missing Bundles2 directory");
        var bundles2 = ReadDirectory(stream, root.Entries[bundles2Idx].Offset);
        Require(string.Equals(bundles2.Name, "Bundles2", StringComparison.OrdinalIgnoreCase), "Bundles2 directory name mismatch");
        int indexIdx = FindEntryIndex(bundles2, IndexFileNameHash);
        Require(indexIdx >= 0, "missing Bundles2/_.index.bin");
        var indexFile = ReadFileHeader(stream, bundles2.Entries[indexIdx].Offset);
        Require(string.Equals(indexFile.Name, "_.index.bin", StringComparison.OrdinalIgnoreCase), "_.index.bin name mismatch");
        Require(indexFile.DataLength <= MaxIndexBytes, "_.index.bin exceeds supported size");
        long entryOffsetPos = root.EntriesOffset + (long)bundles2Idx * 12L + 4L;
        return new IndexLocation(header, root, bundles2Idx, entryOffsetPos, bundles2, indexFile);
    }

    internal static byte[] ReadFileBytes(Stream stream, FileNode file, bool verifySha256 = true) {
        byte[] data = new byte[file.DataLength];
        stream.Position = file.DataOffset;
        stream.ReadExactly(data);
        if (verifySha256) {
            byte[] actual = SHA256.HashData(data);
            Require(actual.AsSpan().SequenceEqual(file.Hash), $"SHA-256 mismatch for {file.Name}");
        }
        return data;
    }

    internal static byte[] ReadIndexBytes(string ggpkPath, out IndexLocation location, bool validateBundleIndex = true) {
        using var stream = OpenReadShared(ggpkPath);
        location = LocateIndex(stream);
        byte[] bytes = ReadFileBytes(stream, location.IndexFile, verifySha256: true);
        if (validateBundleIndex) NativeBundleValidation.ValidateCompressedIndex(bytes);
        return bytes;
    }

    internal static string HashIndexAtBundles2(Stream stream, long bundles2Offset, out FileNode indexFile, bool validateBundleIndex = true) {
        var bundles2 = ReadDirectory(stream, bundles2Offset);
        Require(string.Equals(bundles2.Name, "Bundles2", StringComparison.OrdinalIgnoreCase), "target Bundles2 directory name mismatch");
        int indexIdx = FindEntryIndex(bundles2, IndexFileNameHash);
        Require(indexIdx >= 0, "target Bundles2 missing _.index.bin");
        indexFile = ReadFileHeader(stream, bundles2.Entries[indexIdx].Offset);
        Require(string.Equals(indexFile.Name, "_.index.bin", StringComparison.OrdinalIgnoreCase), "target _.index.bin name mismatch");
        Require(indexFile.DataLength <= MaxIndexBytes, "target _.index.bin exceeds supported size");
        byte[] bytes = ReadFileBytes(stream, indexFile, verifySha256: true);
        if (validateBundleIndex) NativeBundleValidation.ValidateCompressedIndex(bytes);
        return Program.Hash(bytes);
    }

    internal static Stream OpenBundleStream(string ggpkPath, string relativeBundlePath) {
        var stream = OpenReadShared(ggpkPath);
        try {
            var loc = LocateIndex(stream);
            if (!TryFindFile(stream, loc.Bundles2, relativeBundlePath, out var file) || file == null) {
                throw new InvalidDataException($"GGPK bundle not found: {relativeBundlePath}");
            }
            var slice = new SubReadStream(stream, file.DataOffset, file.DataLength, ownsInner: true);
            try {
                NativeBundleValidation.ValidateEnvelope(slice);
                slice.Position = 0;
                return slice;
            } catch {
                slice.Dispose();
                throw;
            }
        } catch {
            stream.Dispose();
            throw;
        }
    }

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

    internal static byte[] ReadEntryHash(Stream stream, long offset) {
        Require(offset >= 28 && offset + 44 <= stream.Length, "entry offset out of bounds");
        stream.Position = offset;
        Span<byte> head = stackalloc byte[48];
        stream.ReadExactly(head[..44]);
        uint length = BinaryPrimitives.ReadUInt32LittleEndian(head);
        int tag = BinaryPrimitives.ReadInt32LittleEndian(head.Slice(4, 4));
        if (tag == TagFile) {
            Require(length >= 44 && offset + length <= stream.Length, "file record length out of bounds");
            return head.Slice(12, 32).ToArray();
        }
        if (tag == TagPdir) {
            Require(offset + 48 <= stream.Length, "directory offset out of bounds");
            stream.ReadExactly(head.Slice(44, 4));
            Require(length >= 48 && offset + length <= stream.Length, "directory record length out of bounds");
            return head.Slice(16, 32).ToArray();
        }
        throw new InvalidDataException("GGPK directory entry references unexpected record tag");
    }

    internal static byte[] ComputeDirectoryHash(IReadOnlyList<(uint NameHash, long Offset, byte[] ChildHash)> sortedChildren) {
        byte[] combined = new byte[sortedChildren.Count * 32];
        for (int i = 0; i < sortedChildren.Count; i++) {
            Require(sortedChildren[i].ChildHash.Length == 32, "directory child hash must be 32 bytes");
            sortedChildren[i].ChildHash.CopyTo(combined, i * 32);
        }
        return SHA256.HashData(combined);
    }

    internal static byte[] ComputeDirectoryHashFromStream(Stream stream, DirectoryNode directory, int replaceIndex = -1, byte[]? replaceChildHash = null) {
        byte[] combined = new byte[directory.Entries.Length * 32];
        for (int i = 0; i < directory.Entries.Length; i++) {
            byte[] childHash = i == replaceIndex && replaceChildHash != null
                ? replaceChildHash
                : ReadEntryHash(stream, directory.Entries[i].Offset);
            Require(childHash.Length == 32, "directory child hash must be 32 bytes");
            childHash.CopyTo(combined, i * 32);
        }
        return SHA256.HashData(combined);
    }

    internal static void VerifyAllDirectoryHashes(Stream stream) {
        var header = ReadHeader(stream);
        VerifyTreeNode(stream, header.RootOffset, 0);
    }

    private static byte[] VerifyTreeNode(Stream stream, long offset, int depth) {
        Require(depth <= MaxPathDepth, "directory tree depth exceeds supported limit");
        Require(offset >= 28 && offset + 44 <= stream.Length, "tree node offset out of bounds");
        stream.Position = offset;
        Span<byte> probe = stackalloc byte[8];
        stream.ReadExactly(probe);
        int tag = BinaryPrimitives.ReadInt32LittleEndian(probe.Slice(4, 4));
        if (tag == TagFile) {
            var file = ReadFileHeader(stream, offset);
            ReadFileBytes(stream, file, verifySha256: true);
            return file.Hash;
        }
        if (tag == TagPdir) {
            var dir = ReadDirectory(stream, offset);
            byte[] combined = new byte[dir.Entries.Length * 32];
            for (int i = 0; i < dir.Entries.Length; i++) {
                byte[] childHash = VerifyTreeNode(stream, dir.Entries[i].Offset, depth + 1);
                childHash.CopyTo(combined, i * 32);
            }
            byte[] expected = SHA256.HashData(combined);
            Require(expected.AsSpan().SequenceEqual(dir.Hash), $"directory Merkle hash mismatch for '{dir.Name}'");
            return dir.Hash;
        }
        throw new InvalidDataException("GGPK tree references non-FILE/PDIR record");
    }

    private static (long Offset, byte[] Hash) WriteDirectoryRecord(Stream stream, string name, List<(uint NameHash, long Offset, byte[] ChildHash)> children) {
        children.Sort(static (a, b) => a.NameHash.CompareTo(b.NameHash));
        for (int i = 1; i < children.Count; i++) {
            if (children[i].NameHash == children[i - 1].NameHash) {
                throw new InvalidDataException($"GGPK duplicate name hash in directory {name}");
            }
        }
        byte[] hash = ComputeDirectoryHash(children);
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

    internal static void WriteRootBundles2Update(
        FileStream stream,
        DirectoryNode root,
        int bundles2Index,
        long expectedCurrentOffset,
        long newBundles2Offset,
        byte[]? newBundles2Hash = null) {
        Require(bundles2Index >= 0 && bundles2Index < root.Entries.Length, "root Bundles2 entry index out of bounds");
        byte[] rootBytes = new byte[root.Length];
        stream.Position = root.Offset;
        stream.ReadExactly(rootBytes);
        int entryPosInRoot = checked((int)(root.EntriesOffset - root.Offset + (long)bundles2Index * 12L + 4L));
        long actual = BinaryPrimitives.ReadInt64LittleEndian(rootBytes.AsSpan(entryPosInRoot, 8));
        if (actual != expectedCurrentOffset) {
            throw new UserError("Content.ggpk 根目录指针在提交前发生变化，已停止写入以保护游戏文件");
        }
        byte[] targetBundles2Hash = newBundles2Hash ?? ReadEntryHash(stream, newBundles2Offset);
        byte[] newRootHash = ComputeDirectoryHashFromStream(stream, root, bundles2Index, targetBundles2Hash);
        newRootHash.CopyTo(rootBytes.AsSpan(16, 32));
        BinaryPrimitives.WriteInt64LittleEndian(rootBytes.AsSpan(entryPosInRoot, 8), newBundles2Offset);
        stream.Position = root.Offset;
        stream.Write(rootBytes);
        stream.Flush(true);
    }

    /// <summary>
    /// Pure EOF-append commit: appends PoEHelper/&lt;generation&gt;/*, new _.index.bin, and new Bundles2 PDIR with spec-compliant Merkle directory hash,
    /// flushes all appended bytes, then atomically updates Root PDIR (Merkle hash + Bundles2 offset) in one contiguous write.
    /// </summary>
    internal static PatchWriteResult AppendPatch(
        FileStream stream,
        IndexLocation currentLocation,
        string generation,
        IReadOnlyList<(string RelativeUnderGen, byte[] Bytes)> bundleFiles,
        byte[] candidateIndexBytes,
        Action? beforePointerFlip = null) {
        // Read unchanged Bundles2 sibling hashes before seeking to EOF for append.
        var existingSiblingHashes = new Dictionary<uint, byte[]>(currentLocation.Bundles2.Entries.Length);
        foreach (var entry in currentLocation.Bundles2.Entries) {
            if (entry.NameHash == IndexFileNameHash || entry.NameHash == PoeHelperNameHash) continue;
            existingSiblingHashes[entry.NameHash] = ReadEntryHash(stream, entry.Offset);
        }

        long startEof = stream.Length;
        stream.Position = startEof;

        var poeHelperDir = new DirBuilder("PoEHelper");
        var genDir = new DirBuilder(generation);
        poeHelperDir.Subdirs[generation] = genDir;
        foreach (var (relative, bytes) in bundleFiles) {
            NativeBundleValidation.ValidateRelative(relative);
            string[] segments = relative.Split('/');
            var dir = genDir;
            for (int i = 0; i < segments.Length - 1; i++) {
                if (!dir.Subdirs.TryGetValue(segments[i], out var child)) {
                    child = new DirBuilder(segments[i]);
                    dir.Subdirs[segments[i]] = child;
                }
                dir = child;
            }
            dir.Files[segments[^1]] = bytes;
        }

        var (poeHelperOffset, poeHelperHash) = WriteDirectoryTree(stream, poeHelperDir);
        var (newIndexOffset, newIndexHash) = WriteFileRecord(stream, "_.index.bin", candidateIndexBytes);
        long newIndexDataOffset = newIndexOffset + 44L + ("_.index.bin".Length + 1L) * 2L;

        // Build new Bundles2 PDIR with standard GGPK v3 Merkle hash while preserving ggdh and all other entries.
        var newEntries = new List<(uint NameHash, long Offset, byte[] ChildHash)>(currentLocation.Bundles2.Entries.Length + 1);
        bool replacedIndex = false, replacedPoeHelper = false;
        foreach (var entry in currentLocation.Bundles2.Entries) {
            if (entry.NameHash == IndexFileNameHash) {
                newEntries.Add((IndexFileNameHash, newIndexOffset, newIndexHash));
                replacedIndex = true;
            } else if (entry.NameHash == PoeHelperNameHash) {
                newEntries.Add((PoeHelperNameHash, poeHelperOffset, poeHelperHash));
                replacedPoeHelper = true;
            } else {
                newEntries.Add((entry.NameHash, entry.Offset, existingSiblingHashes[entry.NameHash]));
            }
        }
        Require(replacedIndex, "Bundles2 missing _.index.bin entry");
        if (!replacedPoeHelper) newEntries.Add((PoeHelperNameHash, poeHelperOffset, poeHelperHash));

        var (newBundles2Offset, newBundles2Hash) = WriteDirectoryRecord(stream, currentLocation.Bundles2.Name, newEntries);
        long finalLength = stream.Position;
        stream.Flush(true);

        beforePointerFlip?.Invoke();

        WriteRootBundles2Update(
            stream,
            currentLocation.Root,
            currentLocation.RootBundles2EntryIndex,
            currentLocation.Bundles2.Offset,
            newBundles2Offset,
            newBundles2Hash);
        return new PatchWriteResult(
            currentLocation.RootBundles2EntryOffsetPosition,
            currentLocation.Bundles2.Offset,
            newBundles2Offset,
            newIndexOffset,
            newIndexDataOffset,
            candidateIndexBytes.Length,
            finalLength);
    }

    /// <summary>
    /// Fallback append-only restore when Content.ggpk was externally extended or compacted after patching (cannot simply truncate to L0):
    /// appends the verified baseline _.index.bin and a clean Bundles2 PDIR (without PoEHelper) with recomputed Merkle hashes, then updates Root.
    /// </summary>
    internal static PatchWriteResult AppendRestore(FileStream stream, IndexLocation currentLocation, byte[] baselineIndexBytes) {
        var existingSiblingHashes = new Dictionary<uint, byte[]>(currentLocation.Bundles2.Entries.Length);
        foreach (var entry in currentLocation.Bundles2.Entries) {
            if (entry.NameHash == PoeHelperNameHash || entry.NameHash == IndexFileNameHash) continue;
            existingSiblingHashes[entry.NameHash] = ReadEntryHash(stream, entry.Offset);
        }

        stream.Position = stream.Length;
        var (newIndexOffset, newIndexHash) = WriteFileRecord(stream, "_.index.bin", baselineIndexBytes);
        long newIndexDataOffset = newIndexOffset + 44L + ("_.index.bin".Length + 1L) * 2L;

        var newEntries = new List<(uint NameHash, long Offset, byte[] ChildHash)>(currentLocation.Bundles2.Entries.Length);
        bool replacedIndex = false;
        foreach (var entry in currentLocation.Bundles2.Entries) {
            if (entry.NameHash == PoeHelperNameHash) continue;
            if (entry.NameHash == IndexFileNameHash) {
                newEntries.Add((IndexFileNameHash, newIndexOffset, newIndexHash));
                replacedIndex = true;
            } else {
                newEntries.Add((entry.NameHash, entry.Offset, existingSiblingHashes[entry.NameHash]));
            }
        }
        Require(replacedIndex, "Bundles2 missing _.index.bin entry");

        var (newBundles2Offset, newBundles2Hash) = WriteDirectoryRecord(stream, currentLocation.Bundles2.Name, newEntries);
        long finalLength = stream.Position;
        stream.Flush(true);
        WriteRootBundles2Update(
            stream,
            currentLocation.Root,
            currentLocation.RootBundles2EntryIndex,
            currentLocation.Bundles2.Offset,
            newBundles2Offset,
            newBundles2Hash);
        return new PatchWriteResult(
            currentLocation.RootBundles2EntryOffsetPosition,
            currentLocation.Bundles2.Offset,
            newBundles2Offset,
            newIndexOffset,
            newIndexDataOffset,
            baselineIndexBytes.Length,
            finalLength);
    }

    /// <summary>Builds a minimal, spec-compliant GGPK v3 container (including ggdh and trailing FREE record) for self-tests and regression fixtures.</summary>
    internal static byte[] BuildSyntheticGgpk(byte[] indexBytes, IReadOnlyList<(string RelativePath, byte[] Bytes)>? bundles = null) {
        using var ms = new MemoryStream();
        // Reserve 28-byte GGPK header.
        ms.Write(new byte[28]);
        // Small FREE record at offset 28 (just like real Content.ggpk).
        long firstFreeOffset = ms.Position;
        byte[] free1 = new byte[50];
        BinaryPrimitives.WriteUInt32LittleEndian(free1, (uint)free1.Length);
        BinaryPrimitives.WriteInt32LittleEndian(free1.AsSpan(4, 4), TagFree);
        // NextFreeOffset patched later.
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
            (Bundles2NameHash, bundles2Offset, bundles2Hash)
        };
        var (rootOffset, _) = WriteDirectoryRecord(ms, "", rootEntries);

        // Trailing FREE record (matches real Content.ggpk structure).
        long tailFreeOffset = ms.Position;
        byte[] freeTail = new byte[64];
        BinaryPrimitives.WriteUInt32LittleEndian(freeTail, (uint)freeTail.Length);
        BinaryPrimitives.WriteInt32LittleEndian(freeTail.AsSpan(4, 4), TagFree);
        BinaryPrimitives.WriteInt64LittleEndian(freeTail.AsSpan(8, 8), 0);
        ms.Write(freeTail);

        // Patch first FREE record's NextFreeOffset -> tailFreeOffset.
        ms.Position = firstFreeOffset + 8;
        Span<byte> nextPtr = stackalloc byte[8];
        BinaryPrimitives.WriteInt64LittleEndian(nextPtr, tailFreeOffset);
        ms.Write(nextPtr);

        // Write final 28-byte GGPK v3 header.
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
            // Verify NameHash matches real Content.ggpk v3 directory entries.
            if (ComputeNameHash("Bundles2") != 0xa28a8828u ||
                ComputeNameHash("_.index.bin") != 0xcf569b5fu ||
                ComputeNameHash("gateway_list.txt") != 0x0a05986fu ||
                ComputeNameHash("Art") != 0x29bc203eu ||
                ComputeNameHash("D3D12") != 0xd9a10b90u) {
                throw new InvalidDataException("GGPK MurmurHash2 self-test mismatch");
            }

            // Build valid synthetic GGPK v3 and verify readback + hash validation + reject tampered/bad version.
            byte[] emptyIndex = NativeBundleValidation.BuildEmptyIndexEnvelope();
            byte[] ggpkBytes = BuildSyntheticGgpk(emptyIndex, [("fixture.bundle.bin", NativeBundleValidation.BuildRawEnvelope([1, 2, 3, 4]))]);
            string ggpkPath = Path.Combine(root, "Content.ggpk");
            File.WriteAllBytes(ggpkPath, ggpkBytes);

            byte[] readBack = ReadIndexBytes(ggpkPath, out var loc);
            if (!readBack.AsSpan().SequenceEqual(emptyIndex)) throw new InvalidDataException("GGPK synthetic index readback mismatch");
            using (var bundleStream = OpenBundleStream(ggpkPath, "fixture.bundle.bin")) {
                if (bundleStream.Length <= 60) throw new InvalidDataException("GGPK bundle stream invalid");
            }

            // Reject unsupported version != 3.
            string badVer = Path.Combine(root, "bad-ver.ggpk");
            byte[] badVerBytes = (byte[])ggpkBytes.Clone();
            BinaryPrimitives.WriteUInt32LittleEndian(badVerBytes.AsSpan(8, 4), 4);
            File.WriteAllBytes(badVer, badVerBytes);
            bool rejected = false;
            try { ReadIndexBytes(badVer, out _); } catch (InvalidDataException) { rejected = true; }
            if (!rejected) throw new InvalidDataException("GGPK accepted version 4");

            // Reject tampered _.index.bin data (FILE SHA-256 mismatch).
            string tampered = Path.Combine(root, "tampered.ggpk");
            byte[] tamperedBytes = (byte[])ggpkBytes.Clone();
            tamperedBytes[loc.IndexFile.DataOffset] ^= 0xFF;
            File.WriteAllBytes(tampered, tamperedBytes);
            rejected = false;
            try { ReadIndexBytes(tampered, out _); } catch (InvalidDataException) { rejected = true; }
            if (!rejected) throw new InvalidDataException("GGPK accepted tampered index bytes");

            // Verify AppendPatch maintains spec-compliant Merkle directory hashes (Bundles2 + Root) and preserves ggdh,
            // then tail-restore returns bit-for-bit identical GGPK, and AppendRestore also produces spec-compliant Merkle hashes matching original.
            byte[] origBundles2Hash = loc.Bundles2.Hash.ToArray();
            byte[] origRootHash = loc.Root.Hash.ToArray();
            byte[] patchBundle = NativeBundleValidation.BuildRawEnvelope([9, 8, 7]);
            using (var rw = OpenReadWriteExclusive(ggpkPath)) {
                VerifyAllDirectoryHashes(rw);
                var curLoc = LocateIndex(rw);
                AppendPatch(rw, curLoc, "g-test1", [("0.bundle.bin", patchBundle)], emptyIndex);
            }
            using (var checkStream = OpenReadShared(ggpkPath)) {
                VerifyAllDirectoryHashes(checkStream);
                var patchedLoc = LocateIndex(checkStream);
                if (patchedLoc.Bundles2.Hash.AsSpan().SequenceEqual(origBundles2Hash))
                    throw new InvalidDataException("AppendPatch left stale Bundles2 Merkle hash");
                if (patchedLoc.Root.Hash.AsSpan().SequenceEqual(origRootHash))
                    throw new InvalidDataException("AppendPatch left stale Root Merkle hash");
                if (!TryFindFile(checkStream, patchedLoc.Bundles2, "ggdh", out var ggdhFile) || ggdhFile == null || ggdhFile.DataLength != 32)
                    throw new InvalidDataException("AppendPatch lost or mutated ggdh entry");
                if (!TryFindFile(checkStream, patchedLoc.Bundles2, "PoEHelper/g-test1/0.bundle.bin", out var managedFile) || managedFile == null)
                    throw new InvalidDataException("AppendPatch missing managed bundle");
                if (!ReadFileBytes(checkStream, managedFile).AsSpan().SequenceEqual(patchBundle))
                    throw new InvalidDataException("AppendPatch managed bundle payload mismatch");
            }
            // AppendRestore from patched state must restore exact original Bundles2 and Root Merkle hashes.
            string appendRestoreCopy = Path.Combine(root, "append-restore.ggpk");
            File.Copy(ggpkPath, appendRestoreCopy);
            using (var rw = OpenReadWriteExclusive(appendRestoreCopy)) {
                var patchedLoc = LocateIndex(rw);
                AppendRestore(rw, patchedLoc, emptyIndex);
            }
            using (var checkRestore = OpenReadShared(appendRestoreCopy)) {
                VerifyAllDirectoryHashes(checkRestore);
                var restoredLoc = LocateIndex(checkRestore);
                if (!restoredLoc.Bundles2.Hash.AsSpan().SequenceEqual(origBundles2Hash))
                    throw new InvalidDataException("AppendRestore did not restore original Bundles2 Merkle hash");
                if (!restoredLoc.Root.Hash.AsSpan().SequenceEqual(origRootHash))
                    throw new InvalidDataException("AppendRestore did not restore original Root Merkle hash");
                if (TryFindFile(checkRestore, restoredLoc.Bundles2, "PoEHelper/g-test1/0.bundle.bin", out _))
                    throw new InvalidDataException("AppendRestore retained PoEHelper entry");
            }
            using (var rw = OpenReadWriteExclusive(ggpkPath)) {
                var patchedLoc = LocateIndex(rw);
                WriteRootBundles2Update(rw, patchedLoc.Root, patchedLoc.RootBundles2EntryIndex, patchedLoc.Bundles2.Offset, loc.Bundles2.Offset);
                rw.SetLength(ggpkBytes.Length);
                rw.Flush(true);
            }
            if (!File.ReadAllBytes(ggpkPath).AsSpan().SequenceEqual(ggpkBytes))
                throw new InvalidDataException("GGPK tail restore did not return bit-for-bit identical bytes");

            return 8;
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
