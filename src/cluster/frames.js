// Newline-delimited JSON over TCP.
export function onFrames(socket, handle) {
  let rest = '';
  socket.setEncoding('utf8');
  socket.setNoDelay(true);
  socket.on('data', (chunk) => {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop();
    for (const line of lines) if (line) handle(JSON.parse(line));
  });
  socket.on('error', () => {}); // 'close' always follows
}

export const frame = (m) => `${JSON.stringify(m)}\n`;
