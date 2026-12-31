// Read-only, local VPK v2 / Source 2 binary KV3 v5 subset for a map's PHYS block.
// The rest of the game directory is neither loaded into memory nor sent over the network.
(function (root) {
  'use strict';
  const MiB = 1024 * 1024;
  const maxBlock = 96 * MiB;
  const decoder = new TextDecoder();
  const view = b => new DataView(b.buffer, b.byteOffset, b.byteLength);
  const requireValid = (ok, part = 'format') => { if (!ok) throw new Error(part); };
  const canonical = name => typeof name === 'string' && /^(?:de|cs|ar)_[a-z0-9_]{1,52}$/.test(name);

  async function readMap(file, map) {
    requireValid(canonical(map) && file.name?.toLowerCase() === map + '.vpk', 'mismatch');
    async function read(start, length) {
      requireValid(start >= 0 && length > 0 && length <= maxBlock && start + length <= file.size);
      const b = new Uint8Array(await file.slice(start, start + length).arrayBuffer());
      requireValid(b.length === length);
      return b;
    }
    const header = view(await read(0, 28));
    requireValid(header.getUint32(0, true) === 0x55aa1234 && header.getUint32(4, true) === 2, 'vpk');
    const n = header.getUint32(8, true);
    requireValid(n <= 8 * MiB);
    const tree = await read(28, n), v = view(tree);
    let p = 0;
    function word() {
      const e = tree.indexOf(0, p);
      requireValid(e >= p && e - p <= 2048);
      const value = decoder.decode(tree.subarray(p, e));
      p = e + 1;
      return value;
    }
    for (let ext; (ext = word());) {
      for (let path; (path = word());) {
        for (let name; (name = word());) {
          requireValid(p + 18 <= tree.length && v.getUint16(p + 16, true) === 65535);
          const preload = v.getUint16(p + 4, true);
          if (ext === 'vmdl_c' && path === 'maps/' + map && name === 'world_physics') {
            requireValid(preload === 0 && v.getUint16(p + 6, true) === 0x7fff);
            const start = 28 + n + v.getUint32(p + 8, true), size = v.getUint32(p + 12, true);
            requireValid(start + size <= file.size && size >= 16);
            const res = view(await read(start, 16));
            const table = 8 + res.getUint32(8, true), count = res.getUint32(12, true);
            requireValid(res.getUint16(4, true) === 12 && table >= 16 && count <= 128 && table + count * 12 <= size);
            const blocks = view(await read(start + table, count * 12));
            for (let i = 0; i < count * 12; i += 12) {
              if (blocks.getUint32(i, false) !== 0x50485953) continue;
              const offset = table + i + 4 + blocks.getUint32(i + 4, true);
              const length = blocks.getUint32(i + 8, true);
              requireValid(offset >= table + count * 12 && length >= 120 && length <= maxBlock && offset + length <= size);
              return read(start + offset, length);
            }
            throw new Error('physics');
          }
          p += 18 + preload;
        }
      }
    }
    throw new Error('mismatch');
  }

  // v5 separates the string/typed-array pool, the object/value lanes, and the
  // binary payload. Keep geometry as subarrays instead of millions of JS objects.
  function decode(bytes, zstd) {
    requireValid(bytes.length >= 120 && bytes.length <= maxBlock);
    const h = view(bytes), u32 = offset => h.getUint32(offset, true);
    requireValid(u32(0) === 0x4b563305, 'version');
    const method = u32(20);
    requireValid((method === 2 || method === 0) && u32(24) === 0, 'compression');
    const sizeA = u32(72), sizeB = u32(80), nBlobs = u32(56), blobBytes = u32(60);
    requireValid(sizeA + sizeB === u32(48) && sizeA + sizeB <= 64 * MiB &&
      blobBytes <= 256 * MiB && nBlobs <= 500000, 'size');
    let at = 120;
    function unpack(length, packed) {
      const span = method === 0 ? length : packed;
      requireValid(span > 0 && at + span <= bytes.length);
      const data = bytes.subarray(at, at += span);
      if (method === 0) return data;
      requireValid(data.length >= 8 && view(data).getUint32(0, true) === 0xfd2fb528, 'compression');
      // No external dictionaries or concatenated frames. Check advertised
      // sizes before giving the decoder a fixed-size output buffer.
      const flags = data[4], single = !!(flags & 32), sizeFlag = flags >> 6;
      const sizeBytes = sizeFlag ? 1 << sizeFlag : Number(single);
      requireValid(!(flags & 27) && sizeBytes <= 4 && (single || (data[5] >> 3) <= 18), 'compression');
      let pos = single ? 5 : 6;
      if (sizeBytes) {
        const d = view(data), n = sizeBytes === 1 ? data[pos] : sizeBytes === 2
          ? d.getUint16(pos,true) + 256 : d.getUint32(pos,true);
        requireValid(n === length, 'size');
        pos += sizeBytes;
      }
      let last = false;
      while (!last) {
        requireValid(pos + 3 <= data.length, 'compression');
        const b = data[pos] | (data[pos+1] << 8) | (data[pos+2] << 16), type = (b >> 1) & 3;
        requireValid(type !== 3 && (b >> 3) <= 131072, 'compression');
        pos += 3 + (type === 1 ? 1 : b >> 3);
        last = !!(b & 1);
      }
      requireValid(pos + (flags & 4) === data.length, 'compression');
      const result = zstd.decompress(data, new Uint8Array(length));
      requireValid(result.length === length, 'compression');
      return result;
    }
    function lanes(data, counts, start) {
      const d = view(data);
      let end = start;
      const lane = (width, count) => {
        if (count) end = Math.ceil(end / width) * width;
        const pos = end;
        end += count * width;
        requireValid(end <= data.length);
        return { p: pos, end };
      };
      return { d, byte: lane(1, counts[0]), short: lane(2, counts[1]),
        int: lane(4, counts[2]), long: lane(8, counts[3]), end };
    }
    const strings = unpack(sizeA, u32(76));
    const aux = lanes(strings, [u32(28), u32(64), u32(32), u32(36)], 0);
    const objects = unpack(sizeB, u32(84));
    const lengthsEnd = u32(108) * 4;
    const main = lanes(objects, [u32(88), u32(92), u32(96), u32(100)], lengthsEnd);
    const take = (lane, width) => {
      const pos = lane.p;
      lane.p += width;
      requireValid(lane.p <= lane.end);
      return pos;
    };
    const int = lane => lane.d.getInt32(take(lane.int, 4), true);
    const byte = lane => lane.d.getUint8(take(lane.byte, 1));
    const stringCount = int(aux), names = [];
    requireValid(stringCount >= 0 && stringCount <= 50000);
    for (let i = 0; i < stringCount; i++) {
      const end = strings.indexOf(0, aux.byte.p);
      requireValid(end >= aux.byte.p && end < aux.byte.end);
      names.push(decoder.decode(strings.subarray(aux.byte.p, end)));
      aux.byte.p = end + 1;
    }
    let typeAt = main.end, lengthAt = 0, blobAt = 0;
    const typesEnd = typeAt + u32(40), trailer = typesEnd + 4 * nBlobs;
    requireValid(trailer + 4 === objects.length && main.d.getUint32(trailer, true) === 0xffeedd00);
    const blob = nBlobs ? unpack(blobBytes, bytes.length - at - 4) : null;
    requireValid(!nBlobs || u32(at) === 0xffeedd00);
    let blobSizeAt = typesEnd, budget = 6000000;
    function nextType() {
      const t = objects[typeAt++];
      if (t & 128) typeAt++;
      if (t & 64) typeAt++;
      requireValid(typeAt <= typesEnd);
      return t & 63;
    }
    function read(t, lane, depth) {
      requireValid(depth < 48 && --budget >= 0);
      const d = lane.d;
      switch (t) {
        case 1: return null;
        case 2: return !!byte(lane);
        case 3: case 4: return d.getUint32(take(lane.long, 8), true);
        case 5: return d.getFloat64(take(lane.long, 8), true);
        case 6: return names[int(main)] ?? '';
        case 7: {
          requireValid(blobSizeAt < trailer);
          const size = main.d.getUint32(blobSizeAt, true);
          blobSizeAt += 4;
          requireValid(blobAt + size <= blobBytes);
          return blob.subarray(blobAt, blobAt += size);
        }
        case 9: {
          requireValid(lengthAt < lengthsEnd);
          const n = main.d.getUint32(lengthAt, true);
          lengthAt += 4;
          requireValid(n <= 10000);
          const entry = Object.create(null);
          for (let i = 0; i < n; i++) {
            const type = nextType(), key = names[int(main)];
            requireValid(key !== undefined);
            entry[key] = read(type, main, depth + 1);
          }
          return entry;
        }
        case 8: case 10: case 24: case 25: {
          const n = t === 8 || t === 10 ? int(main) : byte(main);
          requireValid(n >= 0 && n <= 6000000);
          const type = t === 8 ? 0 : nextType();
          const source = t === 25 ? aux : main;
          if (type === 23) return new Uint8Array(source.d.buffer, source.d.byteOffset + take(source.byte, n), n);
          if (type === 11 || type === 12 || type === 19) {
            const words = take(source.int, n * 4);
            const constructor = type === 19 ? Float32Array : type === 11 ? Int32Array : Uint32Array;
            return new constructor(source.d.buffer, source.d.byteOffset + words, n);
          }
          requireValid(n >= 0 && n <= 500000 && n <= budget);
          const arr = new Array(n);
          for (let i = 0; i < n; i++) arr[i] = read(type || nextType(), source, depth + 1);
          return arr;
        }
        case 11: return int(lane);
        case 12: return int(lane) >>> 0;
        case 13: case 14: return t === 13;
        case 15: case 17: case 26: return 0;
        case 16: case 18: case 27: return 1;
        case 19: return d.getFloat32(take(lane.int, 4), true);
        case 20: return d.getInt16(take(lane.short, 2), true);
        case 21: return d.getUint16(take(lane.short, 2), true);
        case 22: return d.getInt8(take(lane.byte, 1));
        case 23: return byte(lane);
        default: throw new Error('version');
      }
    }
    const data = read(nextType(), main, 0);
    requireValid(typeAt === typesEnd && lengthAt === lengthsEnd && blobAt === blobBytes && blobSizeAt === trailer);
    return data;
  }
  const api = { readMap, decode, canonical };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SceneMap = api;
})(globalThis);
