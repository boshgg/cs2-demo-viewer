using System.Numerics;
using System.Runtime.InteropServices;
using System.Text;
using ValveResourceFormat.Blocks;
using ValveResourceFormat.ResourceTypes;
using ValveResourceFormat.Serialization.KeyValues;

sealed class Display(Library game, Rig rig, string id)
{
    readonly Paint paint=new(game,id is "core" or "main" or "pistols" ? 512 : 384);
    readonly List<Palette> poses=[];
    readonly List<(string Name,int First,int Count,int Vertex,int Length)> surfaces=[];
    readonly MemoryStream vertices=new();
    readonly List<int> indices=[];
    const int Stride=24;

    public void Locomotion()
    {
        foreach(string kind in new[]{"run","walk","crouch","inair","inair_crouch"})
        foreach(char dir in "nesw") poses.Add(rig.Gait(kind+"_"+dir));
    }

    public void Player(string side, string name)
    {
        using var file=game.Read($"agents/models/{name}/{name}.vmdl");
        var model=(Model)file.DataBlock!;
        Write(side,model,null,n=>n.StartsWith("thirdperson_"));
        Write(side+"hands",model,null,n=>n.StartsWith("firstperson_"));
        if(side=="ct")Write("kit",model,null,n=>n=="defusekit");
    }

    public void Item(Equipment type)
    {
        using var file=game.Item(type.Asset);
        var model=(Model)file.DataBlock!;
        var hands=rig.Idle("viewmodel/"+type.Hand);
        poses.Add(rig.Position("v_"+type.Key,hands,true));
        poses.Add(rig.Position("w_"+type.Key,rig.Idle("world/idle_"+type.Body)));
        poses.Add(rig.Position("c_"+type.Key,rig.Idle("world/idle_crouch_"+type.Body)));
        var parts=model.GetEmbeddedMeshesForLod(0).Select(p=>p.Name).ToList();
        string body=parts.Contains("body_hd")?"body_hd":parts.First();
        Write(type.Key,model,hands,n=>n==body);
    }

    sealed class StreamSet
    {
        public Vector3[] Position=[], Normal=[];
        public Vector2[] UV=[];
        public Vector4[] Weights=[];
        public ushort[] Bones=[];
        public StreamSet(IEnumerable<VBIB.OnDiskBufferData> inputs, int[] remap)
        {
            foreach(var vb in inputs)
            foreach(var a in vb.InputLayoutFields)
            {
                if(a.SemanticIndex!=0)continue;
                switch(a.SemanticName)
                {
                    case "POSITION":Position=VBIB.GetVector3AttributeArray(vb,a);break;
                    case "NORMAL":(Normal,_)=VBIB.GetNormalTangentArray(vb,a);break;
                    case "TEXCOORD":UV=VBIB.GetVector2AttributeArray(vb,a);break;
                    case "BLENDINDICES":Bones=VBIB.GetBlendIndicesArray(vb,a,remap);break;
                    case "BLENDWEIGHT":case "BLENDWEIGHTS":Weights=VBIB.GetBlendWeightsArray(vb,a);break;
                }
            }
            int n=Position.Length;
            if(n==0 || n!=Normal.Length || n!=UV.Length || n*4!=Bones.Length || Weights.Length!=0 && n!=Weights.Length)
                throw new InvalidDataException("Unsupported skinning streams");
        }

        static short Unit(float x,float scale) => checked((short)MathF.Round(x*scale));
        static sbyte Snorm(float x) => (sbyte)MathF.Round(Math.Clamp(x,-1,1)*127);
        public void Vertex(BinaryWriter output, int index, int mat, (int Index, Matrix4x4 Space)[] channels)
        {
            Vector4 weights=Weights.Length==0?Vector4.UnitX:Weights[index];
            float sum=Vector4.Dot(weights,Vector4.One);
            if(!(sum>.05f))throw new InvalidDataException("Unbound vertex");
            weights/=sum;
            Vector3 pos=Vector3.Zero,normal=Vector3.Zero;
            uint joints=0,blend=0;
            float pitch=0;
            for (int i=0;i<4;i++)
            {
                if(weights[i]<=0)continue;
                var joint=channels[Bones[index*4+i]];
                // Head, arms and sockets rotate together. Only the spine flexes.
                pitch+=weights[i]*(joint.Index switch
                {
                    < Rig.Legs => 0f, 9 => .06f, 10 => .15f, 11 => .35f, 12 => .51f,
                    13 => .75f, 14 => .91f, 15 or 19 => .68f, 16 or 20 => .83f, _ => 1f
                });
                joints|=(uint)joint.Index<<(8*i);
                blend|=(uint)MathF.Round(weights[i]*255)<<(8*i);
                pos+=Vector3.Transform(Position[index],joint.Space)*weights[i];
                normal+=Vector3.TransformNormal(Normal[index],joint.Space)*weights[i];
            }
            normal=normal.LengthSquared()<.001f?Vector3.UnitZ:Vector3.Normalize(normal);
            output.Write(Unit(pos.X,256));output.Write(Unit(pos.Y,256));output.Write(Unit(pos.Z,256));
            output.Write(Unit(UV[index].X,2048));output.Write(Unit(UV[index].Y,2048));
            output.Write(Snorm(normal.X));output.Write(Snorm(normal.Y));output.Write(Snorm(normal.Z));
            output.Write(checked((byte)mat));
            output.Write((byte)MathF.Round(pitch*255));output.Write((byte)0);
            output.Write(joints);output.Write(blend);
        }
    }

    void Write(string key, Model model, Sample? pose, Func<string,bool> include)
    {
        int first=indices.Count, start=(int)vertices.Length/Stride;
        var channels=rig.Channels(model,pose);
        using var output=new BinaryWriter(vertices,Encoding.UTF8,true);
        foreach(var piece in model.GetEmbeddedMeshesForLod(0))
        {
            if(!include(piece.Name))continue;
            var remap=model.GetRemapTable(piece.MeshIndex);
            var buffers=piece.Mesh.VBIB;
            foreach(var scene in piece.Mesh.Data.GetArray("m_sceneObjects"))
            foreach(var draw in scene.GetArray("m_drawCalls"))
            {
                var material=Mesh.GetMaterialName(draw);
                if(key=="cthands" && material.Contains("/bare_arm_"))continue;
                int mat=paint.Select(material);
                int count=draw.GetInt32Property("m_nIndexCount");
                if(mat<0 || count==0)continue;
                var ids=draw.GetArray("m_vertexBuffers");
                if(ids.Any(i=>i.GetInt32Property("m_nBindOffsetBytes",0)!=0))
                    throw new InvalidDataException("Unexpected offset");
                var stream=new StreamSet(ids.Select(i=>buffers.VertexBuffers[i.GetInt32Property("m_hBuffer")]),remap);
                var buf=buffers.IndexBuffers[draw.GetSubCollection("m_indexBuffer").GetInt32Property("m_hBuffer")];
                int width=(int)buf.ElementSizeInBytes;
                int baseVertex=draw.GetInt32Property("m_nBaseVertex");
                int offset=draw.GetInt32Property("m_nStartIndex")*width;
                ReadOnlySpan<byte> raw=buf.Data.AsSpan().Slice(offset,count*width);
                var small=MemoryMarshal.Cast<byte,ushort>(raw);
                var large=MemoryMarshal.Cast<byte,int>(raw);
                var lookup=new Dictionary<int,int>();
                for(int k=0;k<count;k++)
                {
                    int source=baseVertex+(width==2?small[k]:large[k]);
                    if(!lookup.TryGetValue(source,out int target))
                    {
                        target=(int)vertices.Length/Stride;
                        stream.Vertex(output,source,mat,channels);
                        lookup.Add(source,target);
                    }
                    indices.Add(target);
                }
            }
        }
        if(first==indices.Count)throw new InvalidDataException("No surface for "+key);
        surfaces.Add((key,first,indices.Count-first,start,(int)vertices.Length/Stride-start));
    }

    static void Name(BinaryWriter writer, string name)
    {
        if(name.Length>15)throw new InvalidDataException(name);
        writer.Write(Encoding.ASCII.GetBytes(name.PadRight(16,'\0')));
    }

    public void Emit(string directory)
    {
        byte[] atlas=paint.Bake();
        using var file=File.Create(Path.Combine(directory,id+".display"));
        using var writer=new BinaryWriter(file);
        writer.Write("CSA1"u8);
        Name(writer,id);
        writer.Write(surfaces.Count);
        writer.Write(poses.Count);
        writer.Write((int)vertices.Length/Stride);
        writer.Write(indices.Count);
        writer.Write(atlas.Length);
        writer.Write(paint.Columns);
        writer.Write(paint.Rows);
        writer.Write(paint.Size);
        writer.Write(new byte[128-52]);
        writer.Write(atlas);
        foreach(var s in surfaces)
        {
            Name(writer,s.Name);
            writer.Write(s.First);writer.Write(s.Count);
            writer.Write(s.Vertex);writer.Write(s.Length);
        }
        foreach(var p in poses)
        {
            Name(writer,p.Name);
            writer.Write(p.Joints);writer.Write(p.Frames.Count);
            writer.Write(p.Duration);writer.Write(0);
            foreach(var row in p.Frames)writer.Write(MemoryMarshal.AsBytes(row.AsSpan()));
        }
        writer.Write(vertices.GetBuffer(),0,(int)vertices.Length);
        writer.Write(MemoryMarshal.AsBytes(CollectionsMarshal.AsSpan(indices)));
        Console.WriteLine($"{id} | {surfaces.Count} batches | {indices.Count/3} faces | {vertices.Length/Stride} vertices | {file.Position} bytes");
    }
}
