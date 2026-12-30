import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Read-only scan of the media tree used by storage stats.
 *
 * Counts every regular file recursively. Symlinks and directory junctions are
 * deliberately skipped: following them could escape MEDIA_DIR or loop. The old
 * top-level-only scan under-reported the real footprint by gigabytes once the
 * character, ref, MV and long-video subdirectories grew.
 */
export interface MediaTreeFile {
  /** Path relative to the media root, always with forward slashes. */
  relativePath: string;
  size: number;
  topLevel: boolean;
}

export interface MediaTreeScan {
  files: MediaTreeFile[];
  bytes: number;
  fileCount: number;
}

const EMPTY_SCAN: MediaTreeScan = { files: [], bytes: 0, fileCount: 0 };

export async function scanMediaTree(root: string): Promise<MediaTreeScan> {
  const files: MediaTreeFile[] = [];
  let bytes = 0;
  const directories: string[] = [''];

  while (directories.length > 0) {
    const relativeDirectory = directories.pop() as string;
    let entries;
    try {
      entries = await fs.readdir(path.join(root, relativeDirectory), { withFileTypes: true });
    } catch (error) {
      if (relativeDirectory === '' && (error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { ...EMPTY_SCAN, files: [] };
      }
      throw error;
    }

    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const relativePath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        directories.push(relativePath);
        continue;
      }
      if (!entry.isFile()) continue;
      const stat = await fs.stat(path.join(root, relativePath));
      files.push({ relativePath, size: stat.size, topLevel: !relativeDirectory });
      bytes += stat.size;
    }
  }

  files.sort((left, right) => left.relativePath.localeCompare(right.relativePath));
  return { files, bytes, fileCount: files.length };
}

/**
 * Only result files produced by this app's own save path are eligible for
 * orphan cleanup: `image-<gen>-<index>-<ts>.<ext>` (and the older shorter
 * timestamp form) plus `.post` variants produced by post-processing.
 *
 * Anything else at the top level (manual exports, sheets, unknown uploads) is
 * "unknown": it still counts toward storage usage but is never deleted
 * automatically. Recursive statistics do NOT imply recursive cleanup.
 */
export function isCleanableOrphanName(name: string): boolean {
  if (!name || name !== path.posix.basename(name)) return false;
  return /^(?:image|video|audio|file)-\d+-\d+(?:-\d+)?(?:(?:\.(?:mp4|mov|webm))?\.post)?\.(?:png|jpe?g|webp|mp4|mov|webm|mp3|wav|m4a|flac)$/i.test(name);
}

/** Normalise a `media_assets.local_path` value to the scan's relative-path form. */
export function normalizeMediaLocalPath(value: string): string {
  return value.replace(/\\/g, '/').replace(/^(?:\.\/)?media\//, '').replace(/^\/+/, '');
}

/**
 * Top-level, generated-name files that no media asset references. Unknown
 * files are excluded by isCleanableOrphanName, so this list is the complete
 * cleanup candidate set.
 */
export function classifyCleanableOrphans(
  scan: MediaTreeScan,
  referencedLocalPaths: Iterable<string>,
): string[] {
  const referenced = new Set<string>();
  for (const value of referencedLocalPaths) {
    if (!value) continue;
    referenced.add(normalizeMediaLocalPath(value));
  }
  return scan.files
    .filter(
      (file) =>
        file.topLevel &&
        isCleanableOrphanName(file.relativePath) &&
        !referenced.has(file.relativePath),
    )
    .map((file) => file.relativePath);
}
