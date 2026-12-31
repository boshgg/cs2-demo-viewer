// Static scene preprocessing. Source/Hammer units, right-handed and Z up throughout.
(function (root) {
  'use strict';
  const fail = () => { throw new Error('geometry'); };
  const check = ok => { if (!ok) fail(); };
  const usable = tags => !tags.some(tag => /(?:clip|sky|window|ladder|blocksound|blocklight|trigger|passbullets)/i.test(tag));
  const floats = (bytes, type) => bytes.byteOffset % 4
    ? new type(new Uint8Array(bytes).buffer) : new type(bytes.buffer, bytes.byteOffset, bytes.length / 4);
  const extent = 131072;

  // A hull stores one directed half-edge per face corner. The first edge in
  // each face and the "next" links give the perimeter, including sloped faces.
  function triangulate(h, base, indices, start) {
    const e = h.m_Edges, faces = h.m_Faces, count = h.m_VertexPositions.length / 12;
    let out = start;
    for (let f = 0; f < faces.length; f++) {
      const first = faces[f];
      let link = first, a, b, n = 0;
      do {
        const p = 4 * link, c = e[p + 2];
        check(e[p + 3] === f && c < count && ++n <= 256);
        if (n === 1) a = c;
        if (n > 2) {
          indices[out++] = base + a;
          indices[out++] = base + b;
          indices[out++] = base + c;
        }
        b = c;
        link = e[p];
      } while (link !== first);
      check(n >= 3);
    }
    check(out - start === (e.length / 4 - 2 * faces.length) * 3);
    return out;
  }

  function prepare(data) {
    const attrs = data.m_collisionAttributes;
    check(Array.isArray(attrs) && Array.isArray(data.m_parts) && !data.m_bindPose?.length);
    const draw = attrs.map(a => usable(a.m_InteractAsStrings || a.m_PhysicsTagStrings || []));
    const sources = [];
    let vertexCount = 0, triangleCount = 0;
    for (const part of data.m_parts) {
      const shape = part.m_rnShape;
      for (const item of [...shape.m_meshes, ...shape.m_hulls]) {
        if (!draw[item.m_nCollisionAttributeIndex]) continue;
        const hull = item.m_Hull, mesh = item.m_Mesh;
        const v = hull ? hull.m_VertexPositions : mesh.m_Vertices;
        const n = hull ? hull.m_Edges.length / 4 - 2 * hull.m_Faces.length : mesh.m_Triangles.length / 12;
        check(v instanceof Uint8Array && v.length % 12 === 0 && Number.isInteger(n) && n >= 0);
        triangleCount += n;
        vertexCount += v.length / 12;
        sources.push({ item, v, n });
      }
    }
    check(triangleCount && triangleCount <= 5000000 && vertexCount <= 6000000);
    const positions = new Float32Array(vertexCount * 3), indices = new Uint32Array(triangleCount * 3);
    const surfaces = new Uint8Array(vertexCount).fill(255);
    // Adjacent faces can share a point but use different materials. Split
    // just those seams, without moving any vertex or exploding the whole mesh.
    const seams = new Map();
    function vertex(id,tone) {
      if (surfaces[id] === 255) surfaces[id] = tone;
      if (surfaces[id] === tone) return id;
      const key = id*16 + tone;
      if (!seams.has(key)) {
        check(seams.size < 1500000);
        seams.set(key,vertexCount+seams.size);
      }
      return seams.get(key);
    }
    // Material slots give the flat, untextured renderer a consistent tonal
    // distinction between ground, cover and structural parts.
    const tones = Array.from(data.m_surfacePropertyHashes, id => (id >>> 12) % 16);
    let base = 0, at = 0;
    for (const { item, v, n } of sources) {
      const verts = floats(v, Float32Array);
      positions.set(verts, 3 * base);
      const tone = tones[item.m_nSurfacePropertyIndex] ?? 0;
      if (item.m_Hull) {
        surfaces.fill(tone, base, base + verts.length / 3);
        at = triangulate(item.m_Hull, base, indices, at);
      } else {
        const mesh = item.m_Mesh, tris = floats(mesh.m_Triangles, Uint32Array);
        const mats = mesh.m_Materials;
        check(tris.length === n * 3);
        for (let t = 0; t < tris.length; t += 3) {
          const a = tris[t], b = tris[t + 1], c = tris[t + 2];
          check(Math.max(a,b,c) < verts.length / 3);
          const material = tones[mats[t / 3]] ?? tone;
          indices[at++] = vertex(a+base,material);
          indices[at++] = vertex(b+base,material);
          indices[at++] = vertex(c+base,material);
        }
      }
      base += verts.length / 3;
    }
    for (let i = 0; i < positions.length; i++) check(Math.abs(positions[i]) <= extent);
    check(at === indices.length);
    if (!seams.size) return partition(positions, indices, surfaces);
    const coords = new Float32Array(3*(vertexCount+seams.size)), material = new Uint8Array(vertexCount+seams.size);
    coords.set(positions);
    material.set(surfaces);
    for (const [key,id] of seams) {
      const src = (key >>> 4)*3;
      coords[3*id] = positions[src];
      coords[3*id+1] = positions[src+1];
      coords[3*id+2] = positions[src+2];
      material[id] = key & 15;
    }
    return partition(coords, indices, material);
  }

  // Batch nearby faces. Keep the original vertices and triangles (no snapping
  // walls or stairs to a voxel grid). Isolate very large faces so that one
  // ground plane doesn't force its whole neighbourhood into every draw call.
  function partition(positions, indices, surfaces) {
    const cells = new Map(), chunks = [], membership = new Uint32Array(indices.length / 3);
    const p = positions;
    for (let i = 0; i < indices.length; i += 3) {
      const a = 3 * indices[i], b = 3 * indices[i+1], c = 3 * indices[i+2];
      const x0 = Math.min(p[a],p[b],p[c]), x1 = Math.max(p[a],p[b],p[c]);
      const y0 = Math.min(p[a+1],p[b+1],p[c+1]), y1 = Math.max(p[a+1],p[b+1],p[c+1]);
      const z0 = Math.min(p[a+2],p[b+2],p[c+2]), z1 = Math.max(p[a+2],p[b+2],p[c+2]);
      const cell = Math.max(x1-x0,y1-y0,z1-z0) > 480 ? 1536 : 256;
      const key = (cell > 256 ? 2**34 : 0) + (512 + Math.floor((x0+x1)/(2*cell))) * 2048**2
        + (512 + Math.floor((y0+y1)/(2*cell))) * 2048 + 512 + Math.floor((z0+z1)/(2*cell));
      let id = cells.get(key);
      if (id === undefined) {
        id = chunks.length;
        check(id < 64000);
        chunks.push({ x0,y0,z0,x1,y1,z1, count:0, start:0 });
        cells.set(key, id);
      }
      const g = chunks[id];
      if (x0 < g.x0) g.x0=x0;
      if (x1 > g.x1) g.x1=x1;
      if (y0 < g.y0) g.y0=y0;
      if (y1 > g.y1) g.y1=y1;
      if (z0 < g.z0) g.z0=z0;
      if (z1 > g.z1) g.z1=z1;
      g.count += 3;
      membership[i/3] = id;
    }
    const cursor = new Uint32Array(chunks.length), sorted = new Uint32Array(indices.length);
    let total = 0;
    for (let i = 0; i < chunks.length; i++) {
      cursor[i] = chunks[i].start = total;
      total += chunks[i].count;
    }
    for (let i = 0; i < indices.length; i += 3) {
      const id = membership[i/3], dest = cursor[id];
      sorted[dest] = indices[i];
      sorted[dest+1] = indices[i+1];
      sorted[dest+2] = indices[i+2];
      cursor[id] += 3;
    }
    return { positions, indices:sorted, surfaces, chunks };
  }

  // Segment/triangle distance for the third-person camera boom. A bounded ray
  // against exactly the same world geometry prevents orbiting through a wall.
  function obstruction(mesh, eye, direction, distance) {
    const [x,y,z] = eye, [dx,dy,dz] = direction;
    const { positions:p, indices:ids, chunks } = mesh;
    const ix = 1/(dx || 1e-15), iy = 1/(dy || 1e-15), iz = 1/(dz || 1e-15);
    for (const g of chunks) {
      const ax = (g.x0-x)*ix, bx = (g.x1-x)*ix, ay = (g.y0-y)*iy, by = (g.y1-y)*iy, az = (g.z0-z)*iz, bz = (g.z1-z)*iz;
      if (Math.max(0,Math.min(ax,bx),Math.min(ay,by),Math.min(az,bz)) >
          Math.min(distance,Math.max(ax,bx),Math.max(ay,by),Math.max(az,bz))) continue;
      const end = g.start + g.count;
      for (let i = g.start; i < end; i += 3) {
        const a = ids[i]*3, b = ids[i+1]*3, c = ids[i+2]*3;
        const ux = p[b]-p[a], uy = p[b+1]-p[a+1], uz = p[b+2]-p[a+2];
        const vx = p[c]-p[a], vy = p[c+1]-p[a+1], vz = p[c+2]-p[a+2];
        const px = dy*vz-dz*vy, py = dz*vx-dx*vz, pz = dx*vy-dy*vx;
        const det = ux*px + uy*py + uz*pz;
        if (Math.abs(det) < 1e-7) continue;
        const tx = x-p[a], ty = y-p[a+1], tz = z-p[a+2];
        const u = (tx*px+ty*py+tz*pz)/det;
        if (u < 0 || u > 1) continue;
        const qx = ty*uz-tz*uy, qy = tz*ux-tx*uz, qz = tx*uy-ty*ux;
        const v = (dx*qx+dy*qy+dz*qz)/det;
        if (v < 0 || u+v > 1) continue;
        const t = (vx*qx+vy*qy+vz*qz)/det;
        if (t > 0.001 && t < distance) distance = t;
      }
    }
    return distance;
  }

  const api = { prepare, partition, obstruction };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SceneGeometry = api;
})(globalThis);
