// Write-ahead log: one record per line, each guarded by a CRC. A crash in the
// middle of a write leaves a torn last line, which is detected and cut off.
import fs from 'node:fs';
import { crc32 } from 'node:zlib';

const encode = (records) => records.map((r) => {
  const body = JSON.stringify(r);
  return `${crc32(body).toString(16).padStart(8, '0')} ${body}\n`;
}).join('');

export class Wal {
  constructor(file) {
    this.file = file;
    this.records = [];
    let good = 0;
    if (fs.existsSync(file)) {
      const raw = fs.readFileSync(file);
      for (let at = 0; ;) {
        const end = raw.indexOf(10, at);
        if (end < 0) break;
        const line = raw.toString('utf8', at, end);
        const body = line.slice(9);
        if (parseInt(line.slice(0, 8), 16) !== crc32(body)) break;
        this.records.push(JSON.parse(body));
        at = good = end + 1;
      }
      if (good < raw.length) fs.truncateSync(file, good);
    }
    this.fd = fs.openSync(file, 'a');
  }

  append(records) {
    fs.writeSync(this.fd, encode(records));
    fs.fsyncSync(this.fd);
  }

  // Replace the log with its compacted form. The rename is atomic, so a crash
  // leaves either the old file or the new one, never half of each.
  rewrite(records) {
    const tmp = `${this.file}.tmp`;
    const fd = fs.openSync(tmp, 'w');
    fs.writeSync(fd, encode(records));
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fs.closeSync(this.fd);
    fs.renameSync(tmp, this.file);
    this.fd = fs.openSync(this.file, 'a');
  }

  close() {
    fs.closeSync(this.fd);
  }
}
