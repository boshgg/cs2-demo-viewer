'use strict';

let parser;
let busy = false;

async function loadParser(edge) {
  if (typeof self.parseBrowserDemo === 'function') return self.parseBrowserDemo;
  importScripts(new URL('offline-go.js', self.location.href).href);
  const go = new Go();
  const response = (edge && !self.navigator?.serviceWorker?.controller && await self.ViewerEdge?.asset(edge,'offline-parser.wasm','high')) ||
    await fetch(new URL('offline-parser.wasm', self.location.href));
  if (!response.ok) throw new Error('无法载入离线解析器，请重新打开 Viewer 后重试。');
  const source = response.headers.get('content-type')?.split(';')[0] === 'application/wasm' && WebAssembly.instantiateStreaming
    ? await WebAssembly.instantiateStreaming(response, go.importObject)
    : await WebAssembly.instantiate(await response.arrayBuffer(), go.importObject);
  // go.run installs the entry point synchronously; main then waits for requests.
  const runtime = go.run(source.instance);
  runtime.catch(() => { parser = null; });
  if (typeof self.parseBrowserDemo !== 'function') throw new Error('初始化离线解析器失败。');
  return self.parseBrowserDemo;
}

function chunkReader(file) {
  const reader = new FileReaderSync();
  const readAhead = 512 * 1024;
  let start = -1, bytes = new Uint8Array();
  return (offset, length) => {
    const end = Math.min(file.size, offset + length);
    if (start < 0 || offset < start || end > start + bytes.length) {
      start = offset;
      bytes = new Uint8Array(reader.readAsArrayBuffer(file.slice(offset, Math.max(offset + readAhead, end))));
    }
    return bytes.subarray(offset - start, end - start);
  };
}

self.onmessage = async ({ data }) => {
  if (busy) {
    self.postMessage({ type: 'error', id: data?.id, error: '另一个录像正在解析。' });
    return;
  }
  busy = true;
  try {
    const { type, file, id, member } = data;
    if (!(file instanceof Blob) || !['list', 'fingerprint', 'parse', 'evidence', 'derive', 'tactics'].includes(type)) throw new Error('无效的离线录像请求。');
    const name = data.name || file.name || '';
    const archive = /\.zip$/i.test(file.name || name);
    if (type === 'list' && !archive) throw new Error('请选择含有 Demo 的 ZIP 文件。');
    if (['parse','evidence','derive','tactics'].includes(type) && (typeof id !== 'string' || !id)) throw new Error('缺少录像 ID。');
    const parse = await (parser ??= loadParser(data.edge));
    const fields = {};
    const metadata = {};
    const jsonBytes = data.encoding === 'json-bytes' && (type === 'parse' || type === 'derive');
    const decoder = new TextDecoder();
    let lastProgress = -1;
    const error = parse({
      archive, list: type === 'list', fingerprint: type === 'fingerprint', evidence: type === 'evidence', derived:type === 'derive' ? data.part : '', id: id || '', member: member || '', name,
      tactics: type === 'tactics' ? data.query : undefined,
      team: data.team || '', playerId: data.playerId || '',
      size: file.size, read: chunkReader(file),
      send(key, bytes) { fields[key] = jsonBytes ? bytes : JSON.parse(decoder.decode(bytes)); },
      metadata(name, map, movementVersion, viewVersion) { Object.assign(metadata, {name, map, movementVersion, viewVersion}); },
      progress(value) {
        const percent = Math.min(100, Math.floor(value * 100));
        if (percent > lastProgress) {
          lastProgress = percent;
          self.postMessage({ type: 'progress', id, progress: percent / 100 });
        }
      },
    });
    if (error) throw new Error(error);
    if (jsonBytes && type === 'parse') {
      // Keep index construction off the UI thread. Existing installations
      // without this helper can also create offsets on their first replay.
      try {
        if (!self.ReplayParts) importScripts(new URL('playback.js',self.location.href).href);
        metadata.playbackRanges = await self.ReplayParts.indexBlob(fields.replay);
      } catch { /* The underlying replay remains complete. */ }
    }
    if (type === 'list' || type === 'fingerprint') self.postMessage({ type, members: fields.members });
    else if (type === 'evidence' || type === 'tactics') self.postMessage({ type, id, ...fields });
    else self.postMessage({ type: type === 'derive' ? type : 'result', id, ...metadata, ...fields },
      jsonBytes ? Object.values(fields).map(bytes => bytes.buffer) : []);
  } catch (error) {
    if (typeof self.parseBrowserDemo !== 'function') parser = null;
    self.postMessage({ type: 'error', id: data?.id, error: error.message || String(error) });
  } finally {
    busy = false;
  }
};
