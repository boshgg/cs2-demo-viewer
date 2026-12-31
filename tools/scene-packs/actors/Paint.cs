using System.Numerics;
using SkiaSharp;
using ValveResourceFormat.ResourceTypes;

sealed class Paint(Library game, int tile)
{
    readonly List<string> materials=[];
    public int Columns => (int)Math.Ceiling(Math.Sqrt(materials.Count));
    public int Rows => (materials.Count+Columns-1)/Columns;
    public int Size => tile;
    const int Border=4;
    public int Select(string path)
    {
        if(path.Contains("sticker_gaps") || path.Contains("_flame") || path.Contains("chargemeter"))return -1;
        int k=materials.IndexOf(path);
        if(k>=0)return k;
        materials.Add(path);
        return materials.Count-1;
    }

    SKBitmap? Layer(Material material, string name)
    {
        var id=material.TextureParams.GetValueOrDefault(name);
        if(string.IsNullOrEmpty(id))return null;
        using var file=game.Read(id);
        if(file.DataBlock is not Texture texture)return null;
        uint mip=0;
        while(mip+1<texture.NumMipLevels && (Math.Max(texture.Width,texture.Height)>>((int)mip+1))>=tile)mip++;
        using var image=texture.GenerateBitmap(0,default,mip);
        int edge=tile-2*Border;
        return image.Resize(new SKImageInfo(edge,edge,SKColorType.Rgba8888,SKAlphaType.Unpremul),
            new SKSamplingOptions(SKFilterMode.Linear, SKMipmapMode.None));
    }

    // Flatten microrelief and contact darkening once. The client only needs
    // one diffuse sample, a broad fixed key light and a single edge highlight.
    public byte[] Bake()
    {
        using var atlas=new SKBitmap(new SKImageInfo(Columns*tile,Rows*tile,SKColorType.Rgba8888,SKAlphaType.Opaque));
        atlas.Erase(new SKColor(40,43,46));
        var bytes=atlas.GetPixelSpan();
        int edge=tile-2*Border;
        for(int i=0;i<materials.Count;i++)
        {
            using var file=game.Read(materials[i]);
            var mat=(Material)file.DataBlock!;
            using var color=Layer(mat,"g_tColor");
            using var normal=Layer(mat,"g_tNormal");
            using var ao=Layer(mat,"g_tAmbientOcclusion");
            using var metallic=Layer(mat,"g_tMetalness");
            bool lens=materials[i].Contains("scope_lens");
            var rgb=color==null?ReadOnlySpan<byte>.Empty:color.GetPixelSpan();
            var micro=normal==null?ReadOnlySpan<byte>.Empty:normal.GetPixelSpan();
            var depth=ao==null?ReadOnlySpan<byte>.Empty:ao.GetPixelSpan();
            var metal=metallic==null?ReadOnlySpan<byte>.Empty:metallic.GetPixelSpan();
            int left=i%Columns*tile,top=i/Columns*tile;
            for(int row=0;row<tile;row++)
            for(int col=0;col<tile;col++)
            {
                int j=4*((top+row)*atlas.Width+left+col);
                int k=4*(((row+edge-Border)%edge)*edge+(col+edge-Border)%edge);
                var c=rgb.IsEmpty?new Vector3(52,61,71):new Vector3(rgb[k],rgb[k+1],rgb[k+2]);
                float shade=depth.IsEmpty?1:.52f+depth[k]*(.48f/255);
                // Metal albedo is reflectance, not reflected room brightness.
                if(!metal.IsEmpty)shade*=1-.32f*metal[k+1]/255;
                if(lens)c=new Vector3(26,41,51);
                if(!micro.IsEmpty)
                    shade*=Math.Clamp(1+(micro[k+1]-128)*.003f-(micro[k]-128)*.0022f,.53f,1.44f);
                c=Vector3.Clamp(c*shade+new Vector3(3,4,5),Vector3.Zero,new Vector3(255));
                bytes[j]=(byte)c.X;bytes[j+1]=(byte)c.Y;bytes[j+2]=(byte)c.Z;bytes[j+3]=255;
            }
        }
        using var encoded=atlas.Encode(SKEncodedImageFormat.Webp,90);
        return encoded.ToArray();
    }
}
