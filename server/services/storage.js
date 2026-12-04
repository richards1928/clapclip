import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { AppError, ErrorCodes } from '../utils/errors.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../../');

/**
 * Resolves the persistent data directory (DATA_DIR env, default ./data)
 */
export function getDataDir() {
  const dir = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.resolve(rootDir, 'data');
  if (!fs.existsSync(dir)) {
    try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { /* ignore */ }
  }
  return dir;
}

/**
 * Asserts that DATA_DIR is physically writable by the current process.
 * If not writable (e.g. Railway volume mounted as root with container running as node user),
 * logs a clear actionable message and exits.
 */
export function assertDataDirWritable() {
  const dir = getDataDir();
  try {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const probeFile = path.join(dir, `.probe_writable_${Date.now()}_${Math.random().toString(36).slice(2)}`);
    fs.writeFileSync(probeFile, 'ok', { encoding: 'utf8' });
    fs.unlinkSync(probeFile);
  } catch (err) {
    console.error('FATAL: DATA_DIR not writable — set RAILWAY_RUN_UID=0 or fix volume permissions');
    console.error(`Storage error details: ${err.message} (Target path: ${dir})`);
    process.exit(1);
  }
}

/**
 * Resolves the temporary processing directory inside DATA_DIR
 */
export function getTempDir() {
  const dir = path.join(getDataDir(), 'temp');
  if (!fs.existsSync(dir)) {
    try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { /* ignore */ }
  }
  return dir;
}

export const tempDir = getTempDir();

const DEFAULT_MIN_FREE_DISK_BYTES = 500 * 1024 * 1024; // 500 MB minimum

/**
 * Ensures the temporary working root directory exists
 */
export function ensureTempDir() {
  if (!fs.existsSync(tempDir)) {
    fs.mkdirSync(tempDir, { recursive: true });
  }
  return tempDir;
}

/**
 * Checks available free disk space on the drive hosting the temp directory
 */
export async function checkDiskSpace(targetPath = tempDir, minBytes = DEFAULT_MIN_FREE_DISK_BYTES) {
  try {
    ensureTempDir();
    const stats = await fs.promises.statfs(targetPath);
    const freeBytes = Number(stats.bavail) * Number(stats.bsize);
    const totalBytes = Number(stats.blocks) * Number(stats.bsize);

    if (freeBytes < minBytes) {
      const freeMb = Math.round(freeBytes / (1024 * 1024));
      const minMb = Math.round(minBytes / (1024 * 1024));
      throw new AppError(
        ErrorCodes.DISK_SPACE_INSUFFICIENT,
        507,
        `Insufficient server disk space. Free: ${freeMb}MB, required: ${minMb}MB.`,
        `Available: ${freeBytes} bytes, Minimum required: ${minBytes} bytes`
      );
    }

    return {
      available: true,
      freeBytes,
      totalBytes,
      freeMb: Math.round(freeBytes / (1024 * 1024))
    };
  } catch (err) {
    if (err instanceof AppError) throw err;
    console.warn(`[StorageService] Disk space check warning: ${err.message}`);
    // If statfs fails due to permissions or platform quirk, do not completely block processing unless confirmed
    return { available: true, freeBytes: null };
  }
}

/**
 * Creates an isolated, collision-proof directory for a processing job
 */
export function createJobDirectory(jobId) {
  if (!jobId || typeof jobId !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(jobId)) {
    throw new Error('Invalid jobId for job directory creation: contains disallowed characters');
  }

  const jobDir = path.resolve(tempDir, `job-${jobId}`);

  // Path traversal assertion: directory MUST reside strictly within tempDir
  const relative = path.relative(tempDir, jobDir);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Path traversal detected in job directory creation');
  }

  if (!fs.existsSync(jobDir)) {
    fs.mkdirSync(jobDir, { recursive: true });
  }

  return jobDir;
}

/**
 * Returns isolated source and output paths within a job directory
 */
export function getJobPaths(jobId, title = 'clip') {
  const jobDir = createJobDirectory(jobId);
  const safeTitle = ((title || 'clip').replace(/[^a-zA-Z0-9_-]/g, '_').replace(/^[_-]+/, '').slice(0, 80).toLowerCase()) || 'clip';

  return {
    jobDir,
    sourcePath: path.join(jobDir, 'source.mp4'),
    outputPath: path.join(jobDir, `${safeTitle}.mp4`)
  };
}

/**
 * Cleans up an isolated job directory and all its contents
 */
export function cleanupJobDirectory(jobId) {
  if (!jobId) return false;

  try {
    const safeJobId = String(jobId).replace(/[^a-zA-Z0-9_-]/g, '');
    const jobDir = path.resolve(tempDir, `job-${safeJobId}`);

    // Verify path is inside tempDir
    const relative = path.relative(tempDir, jobDir);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      console.warn(`[StorageService] Prevented illegal cleanup outside tempDir: ${jobDir}`);
      return false;
    }

    if (fs.existsSync(jobDir)) {
      fs.rmSync(jobDir, { recursive: true, force: true });
      return true;
    }
  } catch (err) {
    console.warn(`[StorageService] Could not clean up job directory for ${jobId}: ${err.message}`);
  }
  return false;
}

/**
 * Legacy helper for single-file temporary paths (maintained for backward compatibility)
 */
export function getTempFilePath(prefix, title = 'clip', ext = 'mp4') {
  ensureTempDir();
  const safeTitle = (title || 'clip').replace(/[^a-z0-9_-]/gi, '_').toLowerCase();
  const timestamp = Date.now();
  const randomSuffix = Math.random().toString(36).slice(2, 8);
  return path.join(tempDir, `${prefix}_${safeTitle}_${timestamp}_${randomSuffix}.${ext}`);
}

/**
 * Safely unlinks a file without throwing uncaught exceptions
 */
export function safeUnlink(filePath) {
  if (filePath && fs.existsSync(filePath)) {
    try {
      fs.unlinkSync(filePath);
      return true;
    } catch (err) {
      console.warn(`[StorageService] Could not unlink temporary file: ${filePath}`, err.message);
      return false;
    }
  }
  return false;
}
