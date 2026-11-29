import fs from 'fs';
import path from 'path';
import https from 'https';
import dns from 'dns';
import { promisify } from 'util';

const lookupPromise = promisify(dns.lookup);

/**
 * Validates YouTube 11-character video ID format
 */
export function validateVideoId(v) {
  return typeof v === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(v);
}

/**
 * Parses HTTP Cookie header into key-value map
 */
export function parseCookies(cookieHeader) {
  const list = {};
  if (!cookieHeader) return list;
  cookieHeader.split(';').forEach(cookie => {
    const parts = cookie.split('=');
    list[parts.shift().trim()] = decodeURI(parts.join('='));
  });
  return list;
}

/**
 * SSRF private IP check for DNS resolution
 */
export async function isPrivateIP(hostname) {
  try {
    const { address } = await lookupPromise(hostname);
    const parts = address.split('.').map(Number);
    if (parts.length === 4) {
      // 127.0.0.0/8
      if (parts[0] === 127 || parts[0] === 10) return true;
      // 172.16.0.0/12
      if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
      // 192.168.0.0/16
      if (parts[0] === 192 && parts[1] === 168) return true;
      // 169.254.0.0/16
      if (parts[0] === 169 && parts[1] === 254) return true;
    }
    return false;
  } catch (e) {
    return true; // Block on lookup failures
  }
}

/**
 * Recursively downloads a file with SSRF checks and redirects handling
 */
export function downloadFile(urlStr, dest) {
  return new Promise(async (resolve, reject) => {
    try {
      const parsedUrl = new URL(urlStr);
      if (parsedUrl.protocol !== 'https:') {
        reject(new Error('SSRF Protection: Only HTTPS protocol is allowed'));
        return;
      }

      // Restrict domain to GitHub release hosts and trusted sources
      const allowedHostSuffixes = ['github.com', 'githubusercontent.com', 'amazonaws.com'];
      const isAllowedHost = allowedHostSuffixes.some(suffix =>
        parsedUrl.hostname === suffix || parsedUrl.hostname.endsWith('.' + suffix)
      );

      if (!isAllowedHost) {
        reject(new Error(`Security Allowlist Validation: Domain ${parsedUrl.hostname} is not allowed`));
        return;
      }

      if (await isPrivateIP(parsedUrl.hostname)) {
        reject(new Error('SSRF Protection: Access to private network range is blocked'));
        return;
      }

      const dir = path.dirname(dest);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }

      const file = fs.createWriteStream(dest);

      const request = https.get(urlStr, (response) => {
        // Handle redirect status codes (3xx)
        if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
          file.close();
          fs.unlink(dest, () => { });
          downloadFile(response.headers.location, dest).then(resolve).catch(reject);
          return;
        }

        if (response.statusCode !== 200) {
          file.close();
          fs.unlink(dest, () => { });
          reject(new Error(`Failed to download: server returned status code ${response.statusCode}`));
          return;
        }

        response.pipe(file);

        file.on('finish', () => {
          file.close(() => {
            resolve();
          });
        });
      });

      request.on('error', (err) => {
        file.close();
        fs.unlink(dest, () => { });
        reject(err);
      });
    } catch (err) {
      reject(err);
    }
  });
}
