using System.Runtime.InteropServices;

namespace LocalizationHelper;

internal enum ReparseKind {
    None,
    Allowed,
    Link,
    UnsupportedReparsePoint
}

/// <summary>Inspects Windows reparse points via FindFirstFileW so safe non-redirecting tags (e.g. WOF) are allowed while links and unknown virtual-drive redirects stay blocked.</summary>
internal static partial class PathSafety {
    internal const uint IoReparseTagWof = 0x80000017u;
    internal const uint IoReparseTagMountPoint = 0xA0000003u;
    internal const uint IoReparseTagSymlink = 0xA000000Cu;

    private static readonly IntPtr InvalidHandleValue = new(-1);

    [StructLayout(LayoutKind.Sequential)]
    private unsafe struct Win32FindData {
        public uint dwFileAttributes;
        public uint ftCreationTimeLow;
        public uint ftCreationTimeHigh;
        public uint ftLastAccessTimeLow;
        public uint ftLastAccessTimeHigh;
        public uint ftLastWriteTimeLow;
        public uint ftLastWriteTimeHigh;
        public uint nFileSizeHigh;
        public uint nFileSizeLow;
        public uint dwReserved0;
        public uint dwReserved1;
        public fixed char cFileName[260];
        public fixed char cAlternateFileName[14];
    }

    [LibraryImport("kernel32.dll", EntryPoint = "FindFirstFileW", StringMarshalling = StringMarshalling.Utf16)]
    private static unsafe partial IntPtr FindFirstFileW(string lpFileName, Win32FindData* lpFindFileData);

    [LibraryImport("kernel32.dll", EntryPoint = "FindClose")]
    private static partial int FindClose(IntPtr hFindFile);

    internal static ReparseKind ClassifyReparseTag(uint tag) => tag switch {
        IoReparseTagWof => ReparseKind.Allowed,
        IoReparseTagSymlink or IoReparseTagMountPoint => ReparseKind.Link,
        _ => ReparseKind.UnsupportedReparsePoint
    };

    internal static unsafe bool TryReadReparseTag(string fullPath, out uint reparseTag) {
        reparseTag = 0;
        if (!OperatingSystem.IsWindows()) return false;
        string trimmed = Path.TrimEndingDirectorySeparator(Path.GetFullPath(fullPath));
        if (string.IsNullOrEmpty(trimmed) || trimmed.EndsWith(':')) return false;
        string queryPath = trimmed.Length >= 248 && !trimmed.StartsWith(@"\\?\", StringComparison.Ordinal)
            ? (trimmed.StartsWith(@"\\", StringComparison.Ordinal) ? @"\\?\UNC\" + trimmed[2..] : @"\\?\" + trimmed)
            : trimmed;
        Win32FindData data = default;
        IntPtr handle = FindFirstFileW(queryPath, &data);
        if (handle == InvalidHandleValue) return false;
        try {
            if ((data.dwFileAttributes & (uint)FileAttributes.ReparsePoint) == 0) return false;
            reparseTag = data.dwReserved0;
            return true;
        } finally {
            _ = FindClose(handle);
        }
    }

    internal static void RequireOrdinaryPath(string path, bool marketMode = false) {
        string full = Path.GetFullPath(path);
        for (FileSystemInfo? current = File.Exists(full) ? new FileInfo(full) : new DirectoryInfo(full);
             current != null;
             current = current is FileInfo file ? file.Directory : ((DirectoryInfo)current).Parent) {
            if (!current.Exists || (current.Attributes & FileAttributes.ReparsePoint) == 0) continue;
            ReparseKind kind = ReparseKind.Link;
            if (OperatingSystem.IsWindows()) {
                bool isRoot = current is DirectoryInfo dir && dir.Parent == null;
                if (isRoot) {
                    kind = ReparseKind.UnsupportedReparsePoint;
                } else if (TryReadReparseTag(current.FullName, out uint tag)) {
                    kind = ClassifyReparseTag(tag);
                } else {
                    kind = ReparseKind.UnsupportedReparsePoint;
                }
            }
            if (kind == ReparseKind.Allowed) continue;
            ThrowBlockedReparseError(kind, marketMode);
        }
    }

    internal static void ThrowBlockedReparseError(ReparseKind kind, bool marketMode = false) {
        if (kind == ReparseKind.Link) {
            throw new UserError(
                marketMode
                    ? "市集组件不支持符号链接或目录联接路径"
                    : "游戏或缓存路径包含符号链接或目录联接，为防止误改原盘文件已阻止操作；请将游戏安装到普通本地磁盘目录",
                "reparse_link_unsupported");
        }
        throw new UserError(
            marketMode
                ? "市集组件不支持该目录的重解析路径"
                : "游戏或缓存路径包含不受支持的虚拟盘或云盘重解析点，无法安全替换；请将游戏安装到普通本地磁盘目录",
            "reparse_point_unsupported");
    }
}
