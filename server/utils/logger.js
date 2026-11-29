import { spawn as originalSpawn } from 'child_process';
import { logAuditEvent } from '../../src/auditLogger.js';

/**
 * Production spawn wrapper with logging
 */
export function loggedSpawn(command, args, options) {
  const isYtdlp = command.includes('yt-dlp');
  const isFfmpeg = command.includes('ffmpeg');

  if (isYtdlp) {
    console.log(`[YT-DLP INVOCATION] ${command} ${args.join(' ')}`);
  } else if (isFfmpeg) {
    console.log(`[FFMPEG INVOCATION] ${command} ${args.join(' ')}`);
  } else {
    console.log(`[SPAWN INVOCATION] ${command} ${args.join(' ')}`);
  }

  const child = originalSpawn(command, args, options);

  child.on('error', (err) => {
    console.error(`[SPAWN ERROR] Failed to start/run process:`, err.stack || err.message);
  });

  child.on('close', (code) => {
    if (isYtdlp) {
      console.log(`[YT-DLP EXIT] exited with code ${code}`);
    } else if (isFfmpeg) {
      console.log(`[FFMPEG EXIT] exited with code ${code}`);
    } else {
      console.log(`[SPAWN EXIT] exited with code ${code}`);
    }
  });

  return child;
}

/**
 * Route timing and error wrapper middleware
 */
export function requestLogger(req, res, next) {
  const start = Date.now();
  const requestId = Math.random().toString(36).slice(2, 10);
  req.requestId = requestId;

  console.log(`[API START] [${requestId}] ${req.method} ${req.originalUrl || req.url}`);

  const cleanup = () => {
    const duration = Date.now() - start;
    console.log(`[API END] [${requestId}] ${req.method} ${req.originalUrl || req.url} - Status: ${res.statusCode} - Duration: ${duration}ms`);
  };

  res.on('finish', cleanup);
  res.on('close', cleanup);

  next();
}

export { logAuditEvent };
