import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { once } from 'node:events';
import { spliceUpgrade } from '../src/server/machines/proxy.js';

/** A desktop that answers `reply` and then echoes; resolves to what the browser side received and whether it was closed. */
async function run(reply: string, after = 'ping') {
  const desktop = net.createServer((s) => {
    s.once('data', () => s.write(reply));
    s.on('data', (d) => d.toString() === after && s.write(`echo:${after}`));
  });
  desktop.listen(0, '127.0.0.1');
  await once(desktop, 'listening');
  const front = net.createServer((browserSide) => {
    const up = net.connect((desktop.address() as net.AddressInfo).port, '127.0.0.1');
    up.on('connect', () => up.write('GET / HTTP/1.1\r\nUpgrade: websocket\r\n\r\n'));
    spliceUpgrade(up, browserSide);
  });
  front.listen(0, '127.0.0.1');
  await once(front, 'listening');
  const client = net.connect((front.address() as net.AddressInfo).port, '127.0.0.1');
  let got = '';
  client.on('data', (d) => {
    got += d.toString();
    if (got.includes('101') && !got.includes('echo')) client.write(after);
  });
  const closed = new Promise<boolean>((r) => {
    client.on('close', () => r(true));
    setTimeout(() => r(false), 500);
  });
  const wasClosed = await closed;
  client.destroy();
  front.close();
  desktop.close();
  return { got, wasClosed };
}

test('a desktop that switches protocols is spliced through', async () => {
  const r = await run('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\n');
  assert.match(r.got, /^HTTP\/1\.1 101/);
  assert.match(r.got, /echo:ping/);
  assert.equal(r.wasClosed, false);
});

test("a desktop that doesn't switch gets a 502 and the browser's connection closed, never kept spliced", async () => {
  const r = await run('HTTP/1.1 404 Not Found\r\nServer: nginx\r\nContent-Length: 3\r\nConnection: keep-alive\r\n\r\nno!');
  assert.match(r.got, /^HTTP\/1\.1 502 Bad Gateway/);
  assert.doesNotMatch(r.got, /nginx/);
  assert.equal(r.wasClosed, true);
});
