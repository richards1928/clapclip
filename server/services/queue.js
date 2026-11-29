/**
 * In-memory concurrency queue for processing upload jobs
 * (Concurrency limit: 2, Max queue size: 10)
 */

let activeUploads = 0;
const MAX_CONCURRENT_UPLOADS = 2;
const MAX_QUEUE_SIZE = 10;
const uploadQueue = [];

function processUploadQueue() {
  if (activeUploads >= MAX_CONCURRENT_UPLOADS || uploadQueue.length === 0) {
    return;
  }
  const nextJob = uploadQueue.shift();
  activeUploads++;
  nextJob().finally(() => {
    activeUploads--;
    processUploadQueue();
  });
}

/**
 * Enqueues a job for execution. Returns true if queued, false if queue is full.
 */
export function enqueueUploadJob(jobFn) {
  if (uploadQueue.length >= MAX_QUEUE_SIZE) {
    return false;
  }
  uploadQueue.push(jobFn);
  processUploadQueue();
  return true;
}

export function getQueueStatus() {
  return {
    active: activeUploads,
    queued: uploadQueue.length,
    maxConcurrent: MAX_CONCURRENT_UPLOADS,
    maxQueueSize: MAX_QUEUE_SIZE
  };
}
