import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mainJsPath = fs.existsSync(path.resolve(__dirname, '../src/main.js'))
  ? path.resolve(__dirname, '../src/main.js')
  : 'c:/mama 1st project/src/main.js';

const htmlPath = fs.existsSync(path.resolve(__dirname, '../index.html'))
  ? path.resolve(__dirname, '../index.html')
  : 'c:/mama 1st project/index.html';

const mainJs = fs.readFileSync(mainJsPath, 'utf8');
const html = fs.readFileSync(htmlPath, 'utf8');

const regex = /getElementById\(['"]([^'"]+)['"]\)/g;
let match;
const ids = new Set();
while ((match = regex.exec(mainJs)) !== null) {
  ids.add(match[1]);
}

const missing = [];
for (const id of ids) {
  if (!html.includes(`id="${id}"`) && !html.includes(`id='${id}'`)) {
    missing.push(id);
  }
}

console.log('Total unique IDs in main.js:', ids.size);
console.log('Missing in index.html:', missing.length);
if (missing.length > 0) {
  console.log('Missing IDs:', missing);
}
