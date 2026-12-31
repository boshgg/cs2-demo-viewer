// Offline reader for an operator-supplied installation. It never opens the
// installation for writing and accepts no paths or content from an HTTP peer.
using System.Numerics;
using ValvePak;
using ValveResourceFormat;
using ValveResourceFormat.ResourceTypes;
using ValveResourceFormat.Serialization.KeyValues;
using ValveKeyValue;

sealed class Source : IDisposable
{
    public Package Map { get; } = new();
    readonly Package shared = new();

    public Source(string folder, string map)
    {
        Map.Read(Path.Combine(folder, "maps", map+".vpk"));
        shared.Read(Path.Combine(folder, "pak01_dir.vpk"));
    }

    public Resource? Read(string? id)
    {
        if (string.IsNullOrEmpty(id)) return null;
        if (!id.EndsWith("_c", StringComparison.Ordinal)) id += "_c";
        var pkg = Map;
        var entry = pkg.FindEntry(id);
        if (entry == null)
        {
            pkg = shared;
            entry = shared.FindEntry(id);
        }
        if (entry == null) return null;
        pkg.ReadEntry(entry, out byte[] bytes, false);
        var r = new Resource { FileName = id };
        try { r.Read(new MemoryStream(bytes, false)); }
        catch { r.Dispose(); throw; }
        return r;
    }

    public void Dispose()
    {
        Map.Dispose();
        shared.Dispose();
    }
}

readonly record struct Instance(Matrix4x4 Pose, Vector3 Tint)
{
    public static Instance Placement(KVObject obj)
    {
        var transform = obj.GetArray("m_vTransform").ToMatrix4x4();
        var tint = obj.GetSubCollection("m_vTintColor").ToVector4();
        return new(transform, tint.W > 0 ? new(tint.X, tint.Y, tint.Z) : Vector3.One);
    }

    // The fragment transform array is sparse. Only increment its cursor for
    // fragments that actually own a transform, even when skipping an LOD.
    public static IEnumerable<(int Draw, Instance Item)> Fragments(KVObject obj)
    {
        var transforms = obj.GetArray("m_fragmentTransforms");
        int next = 0;
        foreach (var f in obj.GetArray("m_aggregateMeshes"))
        {
            var pose = f.GetBooleanProperty("m_bHasTransform")
                ? transforms[next++].ToMatrix4x4() : Matrix4x4.Identity;
            uint mask = f.GetUInt32Property("m_nLODGroupMask");
            if (mask != 0 && (mask & 1) == 0 && f.GetInt32Property("m_nLODSetupIndex", -1) >= 0)
                continue;
            var tint = f.GetSubCollection("m_vTintColor").ToVector3() / 255;
            yield return (f.GetInt32Property("m_nDrawCallIndex"), new(pose, tint));
        }
    }
}
