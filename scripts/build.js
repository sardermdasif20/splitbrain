// Copies the browser version (simulator only) into dist/, ready for any static
// host such as GitHub Pages. No bundling: the files are plain ES modules.
import fs from 'node:fs';

fs.rmSync('dist', { recursive: true, force: true });
fs.cpSync('web', 'dist', { recursive: true });
fs.cpSync('src/core', 'dist/core', { recursive: true });
console.log('Built dist/');
