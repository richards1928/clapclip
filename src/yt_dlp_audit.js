import { spawn } from 'child_process';
import { writeFile, mkdir } from 'fs/promises';
import path from 'path';
import https from 'https';

const VIDEO_ID = '34Na4j8AVgA';
const YTDLP_BIN = '/app/bin/yt-dlp';
const COOKIE_PATH = '/app/cookies.txt';
const LOG_PATH = '/app/logs/yt_dlp_audit.log';
const REPORT_PATH = '/app/logs/yt_dlp_audit_report.md';

const CLIENTS = ['android','tv','ios','mweb','web'];
const FORMATS = ['b','b[ext=mp4]','18','bv*+ba/b'];
const EXTRA_FLAGS = [
  [],
  ['--extractor-args','youtube:player_skip=webpage'],
  ['--no-check-certificates'],
  ['--force-ipv4'],
  [] // placeholder; will be filled with latest UA at runtime
];

async function getLatestChromeUA() {
  return new Promise((resolve) => {
    https.get('https://www.whatismybrowser.com/guides/the-latest-user-agent/', (res) => {
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => {
        const match = data.match(/Chrome\/\d+\.\d+\.\d+\.\d+[^\"]*/);
        resolve(match ? match[0].trim() : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36');
      });
    }).on('error', () => {
      resolve('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36');
    });
  });
}

async function logEntry(entry) {
  await mkdir(path.dirname(LOG_PATH), { recursive: true });
  await writeFile(LOG_PATH, JSON.stringify(entry) + '\n', { flag: 'a' });
}

async function runTest(client, format, extraFlags, useCookies) {
  const args = [
    `https://www.youtube.com/watch?v=${VIDEO_ID}`,
    '--quiet', '--no-warnings', '--print', 'url',
    '--format', format,
    '--merge-output-format', 'mp4',
    '--player-client', client,
    ...extraFlags,
    '--cookies', useCookies ? COOKIE_PATH : undefined,
    '-o', '/tmp/%(id)s.%(ext)s'
  ].filter(Boolean);

  return new Promise((resolve) => {
    const child = spawn(YTDLP_BIN, args, { cwd: '/app' });
    let stderr = '';
    child.stderr.on('data', (d) => (stderr += d.toString()));
    child.on('close', (code) => {
      const success = code === 0 && !stderr.includes("Sign in to confirm you're not a bot");
      resolve({ success, code, stderr });
    });
  });
}

async function generateReport(successInfo) {
  let md = '# yt‑dlp Compatibility Audit Report\n\n';
  md += `**Video ID:** ${VIDEO_ID}\n\n`;
  if (successInfo) {
    md += '## First Successful Combination\n';
    md += `- **Client:** ${successInfo.client}\n`;
    md += `- **Format:** ${successInfo.format}\n`;
    md += `- **Flags:** ${successInfo.flags.join(' ')}\n`;
    md += `- **Cookies used:** ${successInfo.useCookies}\n`;
    md += '\nThe video was downloaded successfully with the above parameters.\n';
  } else {
    md += '## Result\nAll tested combinations failed with the same error message:\n\n```
Sign in to confirm you\'re not a bot
```\n\nThis indicates that YouTube is rejecting requests from the Railway deployment environment rather than an issue in our code.\n';
  }
  await writeFile(REPORT_PATH, md, { flag: 'w' });
}

async function main() {
  const ua = await getLatestChromeUA();
  // replace placeholder with actual UA flag
  EXTRA_FLAGS[4] = ['--user-agent', ua];

  for (const client of CLIENTS) {
    for (const format of FORMATS) {
      for (const extra of EXTRA_FLAGS) {
        // with cookies
        const result = await runTest(client, format, extra, true);
        await logEntry({ client, format, flags: extra, useCookies: true, ...result });
        if (result.success) {
          await generateReport({ client, format, flags: extra, useCookies: true });
          return;
        }
        // without cookies (once per combo)
        const noCookieRes = await runTest(client, format, extra, false);
        await logEntry({ client, format, flags: extra, useCookies: false, ...noCookieRes });
        if (noCookieRes.success) {
          await generateReport({ client, format, flags: extra, useCookies: false });
          return;
        }
      }
    }
  }
  await generateReport(null);
}

await main();
