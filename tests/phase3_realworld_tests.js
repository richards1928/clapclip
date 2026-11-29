import fs from 'fs';
import path from 'path';
import { clipYoutubeVideo } from '../server/services/videoProcessor.js';
import { validateOutputVideo } from '../server/services/ffmpeg.js';
import { tempDir } from '../server/services/storage.js';

const testResults = [];

async function runTest(testName, description, videoId, start, end, title) {
  console.log(`\n========================================`);
  console.log(`Running: [${testName}] - ${description}`);
  console.log(`Target: videoId=${videoId}, range=${start}s-${end}s`);
  console.log(`========================================`);

  const startTime = Date.now();
  let resultRecord = {
    test: testName,
    description,
    videoId,
    range: `${start}s-${end}s`,
    expectedDuration: end - start,
    result: 'PENDING',
    outputValid: 'NO',
    outputDuration: null,
    outputSizeKb: null,
    strategy: null,
    cleanup: 'NO',
    durationMs: 0,
    error: null
  };

  try {
    const res = await clipYoutubeVideo({
      videoId,
      start,
      end,
      title
    });

    const elapsed = Date.now() - startTime;
    resultRecord.result = 'SUCCESS';
    resultRecord.strategy = res.strategyUsed;
    resultRecord.durationMs = elapsed;
    resultRecord.outputSizeKb = Math.round(res.clipSize / 1024);

    // Validate the generated output
    const validation = await validateOutputVideo(res.outputPath, end - start, res.jobId);
    resultRecord.outputValid = validation.valid ? 'YES' : 'NO';
    resultRecord.outputDuration = validation.durationSeconds ? `${validation.durationSeconds.toFixed(2)}s` : 'unknown';

    // Verify cleanup
    if (res.cleanup) {
      res.cleanup();
      const jobDirExists = fs.existsSync(res.jobDir);
      resultRecord.cleanup = !jobDirExists ? 'YES' : 'NO';
    }

    console.log(`[${testName}] COMPLETED: ${resultRecord.result}, Size: ${resultRecord.outputSizeKb}KB, Duration: ${resultRecord.outputDuration}, Strategy: ${res.strategyUsed}, Time: ${elapsed}ms`);

  } catch (err) {
    const elapsed = Date.now() - startTime;
    resultRecord.result = 'FAIL';
    resultRecord.durationMs = elapsed;
    resultRecord.error = `${err.code || 'ERROR'}: ${err.message}`;
    console.error(`[${testName}] FAILED:`, err.code, err.message);
  }

  testResults.push(resultRecord);
  return resultRecord;
}

async function runAllRealWorldTests() {
  console.log('Starting Real-World Local YouTube Video Processing Tests...\n');

  // Test A: Short video (Me at the zoo - jNQXAC9IVRw, ~19s)
  await runTest('Test A', 'Short video extraction', 'jNQXAC9IVRw', 1, 6, 'test_a_short_video');

  // Test B: Longer video (Rick Astley - dQw4w9WgXcQ, ~213s)
  await runTest('Test B', 'Longer video extraction', 'dQw4w9WgXcQ', 10, 15, 'test_b_longer_video');

  // Test C: Clip from beginning (0s to 5s)
  await runTest('Test C', 'Clip from beginning (0s - 5s)', 'jNQXAC9IVRw', 0, 5, 'test_c_beginning');

  // Test D: Clip from middle (45s to 50s)
  await runTest('Test D', 'Clip from middle (45s - 50s)', 'dQw4w9WgXcQ', 45, 50, 'test_d_middle');

  // Test E: Clip near end (13s to 18s of 19s video)
  await runTest('Test E', 'Clip near end (13s - 18s)', 'jNQXAC9IVRw', 13, 18, 'test_e_end');

  // Test F: Very short clip (2.5s)
  await runTest('Test F', 'Short clip (2.5s duration)', 'jNQXAC9IVRw', 2.0, 4.5, 'test_f_short_clip');

  // Test G: Longer clip (25s)
  await runTest('Test G', 'Long clip (25s duration)', 'dQw4w9WgXcQ', 15, 40, 'test_g_long_clip');

  // Test H: Timestamp near keyframe boundary (fractional 3.3s to 8.7s)
  await runTest('Test H', 'Fractional keyframe boundary (3.3s - 8.7s)', 'jNQXAC9IVRw', 3.3, 8.7, 'test_h_keyframe');

  // Test I: Concurrent process safety (2 simultaneous jobs)
  console.log(`\n========================================`);
  console.log(`Running: [Test I] - Two simultaneous downloads (Concurrent process safety)`);
  console.log(`========================================`);
  const concurrentStart = Date.now();
  try {
    const [job1, job2] = await Promise.all([
      clipYoutubeVideo({ videoId: 'jNQXAC9IVRw', start: 2, end: 7, title: 'concurrent_job_1' }),
      clipYoutubeVideo({ videoId: 'dQw4w9WgXcQ', start: 20, end: 25, title: 'concurrent_job_2' })
    ]);

    const concurrentElapsed = Date.now() - concurrentStart;

    // Validate job 1
    const v1 = await validateOutputVideo(job1.outputPath, 5, job1.jobId);
    // Validate job 2
    const v2 = await validateOutputVideo(job2.outputPath, 5, job2.jobId);

    // Verify isolation: different directories
    const distinctDirs = job1.jobDir !== job2.jobDir;

    // Clean up both
    job1.cleanup();
    job2.cleanup();

    const cleanup1 = !fs.existsSync(job1.jobDir);
    const cleanup2 = !fs.existsSync(job2.jobDir);

    testResults.push({
      test: 'Test I',
      description: 'Two simultaneous downloads',
      videoId: 'jNQXAC9IVRw & dQw4w9WgXcQ',
      range: '2s-7s & 20s-25s',
      expectedDuration: 5,
      result: distinctDirs && v1.valid && v2.valid ? 'SUCCESS' : 'FAIL',
      outputValid: v1.valid && v2.valid ? 'YES' : 'NO',
      outputDuration: `Job1: ${v1.durationSeconds.toFixed(2)}s, Job2: ${v2.durationSeconds.toFixed(2)}s`,
      outputSizeKb: `Job1: ${Math.round(job1.clipSize / 1024)}KB, Job2: ${Math.round(job2.clipSize / 1024)}KB`,
      strategy: `${job1.strategyUsed} & ${job2.strategyUsed}`,
      cleanup: cleanup1 && cleanup2 ? 'YES' : 'NO',
      durationMs: concurrentElapsed,
      error: null
    });

    console.log(`[Test I] COMPLETED: Simultaneous jobs succeeded with distinct dirs: ${distinctDirs}, Cleanup: ${cleanup1 && cleanup2}`);
  } catch (err) {
    testResults.push({
      test: 'Test I',
      description: 'Two simultaneous downloads',
      videoId: 'multiple',
      range: 'concurrent',
      expectedDuration: 5,
      result: 'FAIL',
      outputValid: 'NO',
      outputDuration: null,
      outputSizeKb: null,
      strategy: null,
      cleanup: 'NO',
      durationMs: Date.now() - concurrentStart,
      error: err.message
    });
    console.error('[Test I] FAILED:', err.message);
  }

  // Print Summary Table
  console.log('\n\n========================================================================================');
  console.log('REAL-WORLD LOCAL TESTS SUMMARY TABLE:');
  console.log('========================================================================================');
  console.log('| Test | Video | Range | Result | Output Valid | Output Duration | Strategy | Cleanup | Execution Time |');
  console.log('|---|---|---|---|---|---|---|---|---|');
  for (const r of testResults) {
    console.log(`| ${r.test} | ${r.videoId} | ${r.range} | ${r.result} | ${r.outputValid} | ${r.outputDuration || 'N/A'} | ${r.strategy || 'N/A'} | ${r.cleanup} | ${r.durationMs}ms |`);
  }

  // Output JSON for reporting
  fs.writeFileSync(path.resolve(tempDir, 'realworld_results.json'), JSON.stringify(testResults, null, 2));
}

runAllRealWorldTests().catch((err) => {
  console.error('Real-World Test Suite Error:', err);
  process.exit(1);
});
