using System.Numerics;
using System.Text.Json;
using SkiaSharp;
using ValveResourceFormat.ResourceTypes;

sealed record MaterialView(int Index, string? Base, string? Bump, Vector3 Tint, Vector2 Scale, Vector2 Offset,
    bool Cutout, bool Overlay, bool Water);

sealed class Materials(Source game, string directory)
{
    const int border=4;
    readonly Dictionary<string, MaterialView?> lookup = new();
    readonly List<MaterialView> entries=[];
    static readonly SKSamplingOptions sample = new(SKFilterMode.Linear, SKMipmapMode.None);

    public MaterialView? Find(string? id)
    {
        if(string.IsNullOrEmpty(id))return null;
        if (lookup.TryGetValue(id,out var value))return value;
        lookup[id]=null;
        if (id.StartsWith("materials/tools/") || id.Contains("/tools/") || id.Contains("/clip/") ||
            id.Contains("invisible") || id.Contains("occluder")) return null;
        using var file=game.Read(id);
        if(file?.DataBlock is not Material m) return null;
        var shader=m.ShaderName;
        if(shader.Contains("effects") || shader.Contains("sky.vfx") || shader.Contains("glass.vfx") ||
           id.Contains("_glass.vmat") || id.Contains("fake_shadow") || id.Contains("_flame_"))return null;
        bool water=shader.Contains("water");
        bool overlay=shader.Contains("overlay") || id.Contains("/decals/") || m.IntParams.GetValueOrDefault("F_OVERLAY")>0;
        bool mask=overlay || m.IntParams.GetValueOrDefault("F_ALPHA_TEST")>0;
        if (!mask && !water && m.IntParams.GetValueOrDefault("F_TRANSLUCENT")>0) return null;
        var color=m.TextureParams.GetValueOrDefault("g_tColor1") ?? m.TextureParams.GetValueOrDefault("g_tColor");
        var normal=m.TextureParams.GetValueOrDefault("g_tNormal1") ?? m.TextureParams.GetValueOrDefault("g_tNormal")
                ?? m.TextureParams.GetValueOrDefault("g_tLayer1NormalRoughness");
        if(color==null && !water && !shader.Contains("black") && !id.Contains("unlit"))return null;
        Vector2 Pair(string name, Vector2 fallback)
        {
            if(m.VectorParams.TryGetValue(name+"1",out var v) || m.VectorParams.TryGetValue(name,out v))
                return new Vector2(v.X,v.Y);
            return fallback;
        }
        var scale=Pair("g_vTexCoordScale",Vector2.One);
        var offset=Pair("g_vTexCoordOffset",Vector2.Zero)+(Vector2.One-scale)*Pair("g_vTexCoordCenter",Vector2.Zero);
        var tint=Vector3.One;
        foreach(string key in new[]{"g_vColorTint","g_vTextureColorTint1","g_vTextureColorCorrectionTint"})
        {
            if(!m.VectorParams.TryGetValue(key,out var vec))continue;
            tint*=Vector3.SquareRoot(Vector3.Clamp(new(vec.X,vec.Y,vec.Z),new(.02f),new(1.5f)));
        }
        var view=new MaterialView(entries.Count,color,normal,tint,scale,offset,mask,overlay,water);
        entries.Add(view);
        return lookup[id]=view;
    }

    // Create one new, low-frequency diffuse response per surface. Flatten the
    // normal influence and color grades offline so the viewer needs no material
    // graph, source images, game lighting runtime or per-pixel shadow passes.
    SKBitmap? ColorAt(string? id,int size, bool hdr=false)
    {
        using var file=game.Read(id);
        if(file?.DataBlock is not Texture tex)return null;
        uint level=0;
        while(level+1<tex.NumMipLevels && Math.Max(tex.Width,tex.Height)>>((int)level+1)>=size)level++;
        using var src=tex.GenerateBitmap(0,default,level);
        var fmt=new SKImageInfo(size,size,SKColorType.Rgba8888,hdr ? SKAlphaType.Opaque : SKAlphaType.Unpremul);
        return src.Resize(fmt,sample);
    }

    static void Save(SKBitmap image, string output,int quality)
    {
        using var compressed=image.Encode(SKEncodedImageFormat.Webp,quality);
        using var file=File.Create(output);
        compressed.SaveTo(file);
    }

    public void BakeAtlas()
    {
        int grid=(int)Math.Ceiling(Math.Sqrt(entries.Count));
        if (grid<1 || grid>32)throw new InvalidDataException("Invalid number of display surfaces");
        int tile=Math.Min(256,4096/grid/8*8), size=tile-2*border;
        using var atlas=new SKBitmap(new SKImageInfo(tile*grid,tile*grid,SKColorType.Rgba8888,SKAlphaType.Unpremul));
        atlas.Erase(SKColors.Transparent);
        int colored=0;
        foreach(var m in entries)
        {
            using var material=ColorAt(m.Base,size);
            using var response=ColorAt(m.Bump,size);
            var img=material==null?ReadOnlySpan<byte>.Empty:material.GetPixelSpan();
            var norm=response==null?ReadOnlySpan<byte>.Empty:response.GetPixelSpan();
            if (!img.IsEmpty) colored++;
            var output=atlas.GetPixelSpan();
            var fallback=m.Water ? new Vector3(73,116,125):new Vector3(65,66,68);
            for(int j=0;j<tile;j++)
            {
                int y=(j+size-border)%size;
                int start=(m.Index/grid*tile+j)*atlas.Width+(m.Index%grid)*tile;
                for(int i=0;i<tile;i++)
                {
                    int x=(i+size-border)%size;
                    int k=4*(size*y+x),o=(start+i)*4;
                    var albedo=img.IsEmpty? fallback : new Vector3(img[k],img[k+1],img[k+2]);
                    float bump=norm.IsEmpty?1:Math.Clamp(1+(norm[k+1]-128)*.0018f-(norm[k]-128)*.0014f,.75f,1.30f);
                    var view=Vector3.Clamp(albedo*m.Tint*bump,Vector3.Zero,new(255));
                    output[o]=(byte)view.X;
                    output[o+1]=(byte)view.Y;
                    output[o+2]=(byte)view.Z;
                    output[o+3]=m.Cutout&&!img.IsEmpty ? img[k+3] : (byte)255;
                }
            }
        }
        Save(atlas,Path.Combine(directory,"paint.webp"),85);
        Console.WriteLine($"Surface response {colored}/{entries.Count}, atlas {atlas.Width} px.");
        File.WriteAllText(Path.Combine(directory,"info.json"),JsonSerializer.Serialize(new{grid,tile,border,count=entries.Count}));
    }

    public void BakeLight(string map)
    {
        string prefix=$"maps/{map}/lightmaps/";
        using var indirect=ColorAt(prefix+"irradiance.vtex",2048,true);
        using var direct=ColorAt(prefix+"direct_light_shadows.vtex",2048,true);
        int size=indirect?.Width??4;
        using var shade=new SKBitmap(new SKImageInfo(size,size,SKColorType.Rgba8888,SKAlphaType.Opaque));
        var dst=shade.GetPixelSpan();
        var src=indirect==null ? ReadOnlySpan<byte>.Empty : indirect.GetPixelSpan();
        var sun=direct==null ? ReadOnlySpan<byte>.Empty : direct.GetPixelSpan();
        for(int i=0;i<dst.Length;i+=4)
        {
            float indirectLight=src.IsEmpty ? .4f : (src[i]*.27f+src[i+1]*.58f+src[i+2]*.15f)/255;
            float key=sun.IsEmpty ? 0 : sun[i]/255f;
            float illumination=.34f+.96f*MathF.Sqrt(indirectLight)+.30f*key;
            for(int c=0;c<3;c++){
                float tone=src.IsEmpty?0:(src[i+c]/255f-indirectLight)*.35f;
                dst[i+c]=(byte)Math.Clamp(168*(illumination+tone),0,255);
            }
            dst[i+3]=255;
        }
        Save(shade,Path.Combine(directory,"shade.webp"),80);
    }
}
