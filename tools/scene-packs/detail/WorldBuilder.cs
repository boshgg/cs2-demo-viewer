using System.Numerics;
using System.Runtime.InteropServices;
using ValveResourceFormat;
using ValveResourceFormat.Blocks;
using ValveResourceFormat.ResourceTypes;
using ValveResourceFormat.Serialization.KeyValues;
using ValveKeyValue;

[StructLayout(LayoutKind.Sequential, Pack=1)]
readonly record struct Vertex(Vector3 Position, Vector2 Tex, Vector2 Light, uint Tint);

sealed class WorldBuilder(Source game, string map, string directory)
{
    readonly Materials tiles = new(game, directory);
    Vector2 lightScale = Vector2.One;
    long faces;
    int draws;
    static Vector3 LinearTint(Vector3 v)
    {
        if (v.LengthSquared() == 0) return Vector3.One;
        if (v.X>2 || v.Y>2 || v.Z>2) v /= 255;
        return Vector3.SquareRoot(Vector3.Clamp(v, Vector3.Zero, Vector3.One));
    }

    static void WriteCall(BinaryWriter output, Streams b, int id, MaterialView mat, KVObject call,
        Instance instance, Vector3 tint, Vector2 lightScale, ReadOnlySpan<byte> raw, int indexSize)
    {
        int first = call.GetInt32Property("m_nStartIndex");
        int count = call.GetInt32Property("m_nIndexCount");
        int baseVertex = call.GetInt32Property("m_nBaseVertex");
        var bytes = raw.Slice(indexSize * first, indexSize * count);
        int low = int.MaxValue, high = 0;
        var index = new int[count];
        var small = MemoryMarshal.Cast<byte, ushort>(bytes);
        var large = MemoryMarshal.Cast<byte, int>(bytes);
        for (int i=0; i<count; i++)
        {
            int ix = indexSize==2 ? small[i] : large[i];
            index[i] = ix;
            low = Math.Min(low, ix);
            high = Math.Max(high, ix);
        }
        int size = high-low+1;
        if (size<3 || low<0 || high+baseVertex>=b.Pos.Length)
            throw new InvalidDataException($"Invalid draw range {low}:{high}+{baseVertex} / {b.Pos.Length}");
        for(int i=0; i<count; i++) index[i] -= low;

        bool baked = Mesh.HasBakedLightingFromLightMap(call) && b.Light != null;
        var color = LinearTint(instance.Tint) * LinearTint(tint);
        var vertices = new Vertex[size];
        static uint Byte(float t) => (uint)Math.Clamp((int)(t*255+.5f),0,255);
        var rgb = Byte(color.X) | Byte(color.Y)<<8 | Byte(color.Z)<<16;
        uint flags = (mat.Overlay ? 1u : 0u) | (baked ? 2u : 0u) | (mat.Cutout ? 4u : 0u);
        for(int i=0; i<size; i++)
        {
            int k=baseVertex + low + i;
            var p = Vector3.Transform(b.Pos[k], instance.Pose);
            var uv = b.UV?[k] ?? Vector2.Zero;
            var light = baked ? b.Light![k] * lightScale : Vector2.Zero;
            vertices[i] = new Vertex(p, uv*mat.Scale+mat.Offset,light,rgb | flags<<24);
        }
        output.Write(size);
        output.Write(count);
        output.Write(id);
        output.Write(MemoryMarshal.AsBytes(vertices.AsSpan()));
        output.Write(MemoryMarshal.AsBytes(index.AsSpan()));
    }

    sealed class Streams
    {
        public Vector3[] Pos {get;}
        public Vector2[]? UV {get;}
        public Vector2[]? Light {get;}
        public Streams(IEnumerable<VBIB.OnDiskBufferData> inputs)
        {
            Pos=[];
            foreach (var input in inputs)
            foreach (var a in input.InputLayoutFields)
            {
                if (a.SemanticName=="POSITION") Pos=VBIB.GetVector3AttributeArray(input,a);
                if (a.SemanticName!="TEXCOORD") continue;
                if (a.SemanticIndex==0) UV=VBIB.GetVector2AttributeArray(input,a);
                if (a.SemanticIndex==3 || a.Format==DXGI_FORMAT.R16G16_UNORM && a.SemanticIndex!=0)
                    Light=VBIB.GetVector2AttributeArray(input,a);
            }
        }
    }

    void ModelCalls(BinaryWriter output, KVObject obj, bool aggregate)
    {
        var id = obj.GetStringProperty("m_renderableModel");
        using var file=game.Read(id);
        if (file?.DataBlock is not Model model) return;
        var fragments = aggregate ? Instance.Fragments(obj).ToLookup(a=>a.Draw,a=>a.Item) : null;
        var common = aggregate ? Array.Empty<Instance>() : [Instance.Placement(obj)];
        int drawIndex = 0;
        foreach(var piece in model.GetEmbeddedMeshesForLod(0))
        {
            var mesh=piece.Mesh;
            var buffers=mesh.VBIB;
            var streams=new Dictionary<string,Streams>();
            foreach (var sub in mesh.Data.GetArray("m_sceneObjects"))
            {
                var subColor = sub.GetSubCollection("m_vTintColor")?.ToVector3() ?? Vector3.One;
                foreach(var dc in sub.GetArray("m_drawCalls"))
                {
                    var instances=fragments?[drawIndex++] ?? common;
                    var material=tiles.Find(Mesh.GetMaterialName(dc));
                    int length = dc.GetInt32Property("m_nIndexCount");
                    if (material==null || length<3 || length%3!=0 || !instances.Any()) continue;
                    var tint = dc.GetSubCollection("m_vTintColor")?.ToVector3() ?? Vector3.One;
                    var ib = buffers.IndexBuffers[dc.GetSubCollection("m_indexBuffer").GetInt32Property("m_hBuffer")];
                    // Many static batches split position, UV and lightmap into
                    // separate bindings. The indices address all of them together.
                    var bindings=dc.GetArray("m_vertexBuffers");
                    if (bindings.Any(a=>a.GetInt32Property("m_nBindOffsetBytes",0)!=0))
                        throw new InvalidDataException("Unsupported stream base");
                    var ids=bindings.Select(a=>a.GetInt32Property("m_hBuffer")).ToArray();
                    var key=string.Join(",",ids);
                    if (!streams.TryGetValue(key, out var b))
                        streams.Add(key,b=new Streams(ids.Select(i=>buffers.VertexBuffers[i])));
                    if(b.Pos.Length==0)continue;
                    foreach(var instance in instances)
                    {
                        WriteCall(output,b,material.Index,material,dc,instance,tint*subColor,lightScale,
                            ib.Data,(int)ib.ElementSizeInBytes);
                        faces+=length/3;
                        draws++;
                    }
                }
            }
        }
    }

    public void Build()
    {
        using(var world=game.Read($"maps/{map}/world.vwrld"))
            if(world?.DataBlock is World w) lightScale=w.GetLightmapUvScale();
        using(var output=new BinaryWriter(File.Create(Path.Combine(directory,"display.bin"))))
        {
            foreach(var entry in game.Map.Entries!["vwnod_c"])
            {
                using var resource=game.Read(entry.GetFullPath());
                if(resource?.DataBlock is not WorldNode node) continue;
                foreach(var obj in node.SceneObjects) ModelCalls(output,obj,false);
                foreach(var obj in node.AggregateSceneObjects) ModelCalls(output,obj,true);
            }
        }
        Console.WriteLine($"{map}: {faces:N0} visible detail triangles, {draws} groups.");
        tiles.BakeAtlas();
        tiles.BakeLight(map);
    }
}
