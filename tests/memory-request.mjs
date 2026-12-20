// Real Node HTTP request/response objects backed only by an in-memory Duplex.
import { IncomingMessage, ServerResponse } from 'node:http';
import { Duplex } from 'node:stream';

function decodeChunked(buffer) {
  const output = []; let offset = 0;
  while (offset < buffer.length) {
    const end = buffer.indexOf('\r\n', offset);
    if (end < 0) throw new Error('Incomplete synthetic chunk header');
    const length = parseInt(buffer.subarray(offset, end).toString().split(';')[0], 16);
    if (!length) break;
    offset = end + 2;
    output.push(buffer.subarray(offset, offset + length));
    offset += length + 2;
  }
  return Buffer.concat(output);
}

export function memoryRequest(app, url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const socket = new Duplex({ writableHighWaterMark: 16 * 1024 * 1024,
      read() {}, write(chunk, _, done) { chunks.push(Buffer.from(chunk)); done(); } });
    socket.remoteAddress = '127.0.0.1';
    socket.setTimeout = socket.setNoDelay = socket.setKeepAlive = () => socket;
    const req = new IncomingMessage(socket);
    req.url = url; req.method = method; req.httpVersion = '1.1';
    req.httpVersionMajor = 1; req.httpVersionMinor = 1;
    req.headers = { host: 'localhost:4000', connection: 'close', ...headers };
    let rawBody;
    if (body !== undefined) {
      rawBody = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
      req.headers['content-type'] ||= 'application/json';
      req.headers['content-length'] = String(rawBody.length);
    }
    const res = new ServerResponse(req); res.assignSocket(socket);
    const timer = setTimeout(() => reject(new Error(`In-memory Express response timed out: ${url}`)), 5000);
    res.on('error', reject);
    res.on('finish', () => {
      clearTimeout(timer);
      const wire = Buffer.concat(chunks); const offset = wire.indexOf('\r\n\r\n');
      let payload = offset < 0 ? Buffer.alloc(0) : wire.subarray(offset + 4);
      const resultHeaders = { ...res.getHeaders() };
      if (resultHeaders['transfer-encoding'] === 'chunked') payload = decodeChunked(payload);
      const text = payload.toString('utf8');
      resolve({ status: res.statusCode, headers: resultHeaders, body: text,
        json() { return JSON.parse(text); } });
      socket.destroy();
    });
    app.handle(req, res);
    if (rawBody) req.push(rawBody);
    req.complete = true; // Match Node's HTTP parser after the complete synthetic body.
    req.push(null);
  });
}
