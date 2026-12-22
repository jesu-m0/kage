// Reading an upstream response into memory without trusting it: a cap on the size and on the time.
// Without them a link that turns out to be an endless MPEG-TS stream (usual in M3U lists, where the
// url doesn't say what is behind) would fill the server's memory.

const fail = (message, code) => Object.assign(new Error(message), { code });

// `accept(bytes)` looks at the beginning as soon as there are 64 bytes (or the end) and may refuse
// the rest.
async function readBody(res, { maxBytes, timeoutMs, accept }) {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  let accepted = !accept;
  let late = false;
  const timer = setTimeout(() => { late = true; reader.cancel().catch(() => {}); }, timeoutMs);
  const check = () => {
    if (!accept(Buffer.concat(chunks))) throw fail('not what was expected', 'not_expected');
    accepted = true;
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (late) throw fail('the response took too long', 'timeout');
      if (done) break;
      chunks.push(Buffer.from(value));
      size += value.length;
      if (size > maxBytes) throw fail('the response is too big', 'too_big');
      if (!accepted && size >= 64) check();
    }
    if (!accepted) check();
    return Buffer.concat(chunks);
  } catch (e) {
    reader.cancel().catch(() => {});
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// An HLS playlist, or an error if the response is anything else.
async function readPlaylist(res, timeoutMs) {
  const isPlaylist = (bytes) => bytes.toString('utf8').trimStart().startsWith('#EXTM3U');
  return (await readBody(res, { maxBytes: 5 * 1024 * 1024, timeoutMs, accept: isPlaylist })).toString('utf8');
}

module.exports = { readBody, readPlaylist };
