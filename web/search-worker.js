// Never fetch a recording here. The page routes each ID to its original
// source (including browser-only IndexedDB) and sends one Blob at a time.
'use strict';
importScripts('./search-areas.js', './search-engine.js');
self.onmessage = async ({ data: { blob, query, options, map } }) => {
  try {
    const data = await new Response(blob).json();
    if (data.map !== map || !Array.isArray(data.frames)) throw new Error('Unexpected replay');
    self.postMessage(MatchEngine.search(data, query, options));
  } catch {
    self.postMessage({ error: true });
  }
};
