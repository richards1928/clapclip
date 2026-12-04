import { spawn, execFile } from 'child_process';
import { AppError, ErrorCodes } from './errors.js';

/**
 * Safely kills a child process and all its descendants (process tree)
 */
export function killProcessTree(childProc) {
  if (!childProc || childProc.killed || !childProc.pid) {
    return;
  }

  const pid = childProc.pid;

  if (process.platform === 'win32') {
    const safePid = Number(pid);
    if (!Number.isInteger(safePid) || safePid <= 0) return;
    try {
      execFile('taskkill', ['/pid', String(safePid), '/T', '/F'], (err) => {
        if (err && !childProc.killed) {
          try { childProc.kill('SIGKILL'); } catch (e) { /* ignore */ }
        }
      });
    } catch (e) {
      try { childProc.kill('SIGKILL'); } catch (e2) { /* ignore */ }
    }
  } else {
    try {
      // Try killing process group first if detached
      process.kill(-pid, 'SIGKILL');
    } catch (e) {
      try {
        childProc.kill('SIGKILL');
      } catch (e2) {
        /* ignore */
      }
    }
  }
}

/**
 * Executes a binary safely with strict array arguments, timeout, cancellation, and logging
 */
export function executeProcess({
  binary,
  args = [],
  options = {},
  timeoutMs = 0,
  jobId = 'unknown',
  operation = 'process',
  req = null,
  onActivity = null,
  onProgress = null,
  timeoutErrorCode = ErrorCodes.YTDLP_TIMEOUT,
  failedErrorCode = ErrorCodes.YTDLP_FAILED
}) {
  return new Promise((resolve, reject) => {
    const startTime = Date.now();
    let isSettled = false;
    let timer = null;

    // Mask sensitive arguments in log output (e.g. cookie file paths, tokens)
    const sanitizedArgs = args.map((arg, idx) => {
      const prev = args[idx - 1];
      if (prev === '--cookies') return '[PROTECTED_COOKIE_PATH]';
      return arg;
    });

    console.log(`[JOB:${jobId}] [${operation}] Spawning: ${binary} ${sanitizedArgs.join(' ')}`);

    const child = spawn(binary, args, {
      ...options,
      shell: false // ABSOLUTE RULE: Never use shell execution
    });

    let stdoutData = '';
    let stderrData = '';
    const MAX_LOG_CHARS = 512 * 1024; // Keep tail bounded for multi-hour jobs
    const preserveFullStdout = operation === 'yt-dlp-precheck';

    if (child.stdout) {
      child.stdout.on('data', (chunk) => {
        const text = chunk.toString();
        stdoutData += text;
        if (!preserveFullStdout && stdoutData.length > MAX_LOG_CHARS) {
          stdoutData = stdoutData.slice(-MAX_LOG_CHARS);
        }
        if (typeof onProgress === 'function') {
          try { onProgress(text); } catch (e) { /* ignore */ }
        }
        if (typeof onActivity === 'function') {
          try { onActivity(); } catch (e) { /* ignore */ }
        }
      });
    }

    if (child.stderr) {
      child.stderr.on('data', (chunk) => {
        const text = chunk.toString();
        stderrData += text;
        if (stderrData.length > MAX_LOG_CHARS) {
          stderrData = stderrData.slice(-MAX_LOG_CHARS);
        }
        if (typeof onProgress === 'function') {
          try { onProgress(text); } catch (e) { /* ignore */ }
        }
        if (typeof onActivity === 'function') {
          try { onActivity(); } catch (e) { /* ignore */ }
        }
      });
    }

    // Client disconnection handler
    const handleClientClose = () => {
      if (!isSettled) {
        console.warn(`[JOB:${jobId}] [${operation}] Client connection closed. Terminating process PID ${child.pid}...`);
        killProcessTree(child);
      }
    };

    if (req) {
      req.on('close', handleClientClose);
    }

    // Timeout handler
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        if (!isSettled) {
          isSettled = true;
          const duration = Date.now() - startTime;
          console.error(`[JOB:${jobId}] [${operation}] TIMEOUT after ${duration}ms (limit: ${timeoutMs}ms). Terminating process PID ${child.pid}...`);
          killProcessTree(child);

          if (req) req.off('close', handleClientClose);

          reject(new AppError(
            timeoutErrorCode,
            504,
            `Operation timed out after ${Math.round(timeoutMs / 1000)} seconds.`,
            stderrData || `Process killed after ${duration}ms timeout`
          ));
        }
      }, timeoutMs);
    }

    child.on('error', (err) => {
      if (isSettled) return;
      isSettled = true;
      if (timer) clearTimeout(timer);
      if (req) req.off('close', handleClientClose);

      const duration = Date.now() - startTime;
      console.error(`[JOB:${jobId}] [${operation}] Process spawn error after ${duration}ms:`, err);

      reject(new AppError(
        failedErrorCode,
        500,
        `Failed to start ${operation} process.`,
        err.message
      ));
    });

    child.on('close', (code, signal) => {
      if (isSettled) return;
      isSettled = true;
      if (timer) clearTimeout(timer);
      if (req) req.off('close', handleClientClose);

      const duration = Date.now() - startTime;
      console.log(`[JOB:${jobId}] [${operation}] Exited with code ${code}, signal ${signal} in ${duration}ms`);

      if (code === 0) {
        resolve({
          stdout: stdoutData,
          stderr: stderrData,
          exitCode: code,
          signal,
          durationMs: duration
        });
      } else {
        reject(new AppError(
          failedErrorCode,
          500,
          `${operation} process failed with exit code ${code}`,
          stderrData,
          false
        ));
      }
    });
  });
}
