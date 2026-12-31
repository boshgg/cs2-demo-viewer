// Build viewer-only articulated display batches from the operator's local library.
using ValvePak;
using ValveResourceFormat;
using ValveResourceFormat.ResourceTypes;

if (args.Length != 2) throw new ArgumentException("Pass the game/csgo directory and scratch directory.");
using var game = new Library(args[0]);
Directory.CreateDirectory(args[1]);
var rig = new Rig(game);
foreach (var (id, items) in Equipment.Batches())
{
    var display = new Display(game, rig, id);
    if (id == "core")
    {
        display.Player("ct", "ctm_sas");
        display.Player("t", "tm_phoenix");
        display.Locomotion();
    }
    foreach (var item in items) display.Item(item);
    display.Emit(args[1]);
}

sealed class Library : IDisposable
{
    readonly Package pak = new();
    readonly Dictionary<string,string> items = new();
    readonly Dictionary<string,string> poses = new();

    public Library(string path)
    {
        pak.Read(Path.Combine(path,"pak01_dir.vpk"));
        foreach (var entry in pak.Entries!["vmdl_c"])
        {
            string file = entry.GetFullPath();
            if (!file.StartsWith("weapons/models/")) continue;
            string[] seg = file.Split('/');
            if (seg.Length != 4 && !(seg.Length == 5 && seg[2] is "knife" or "grenade")) continue;
            string key = seg[^2];
            if (seg[^1].StartsWith("weapon_") && !file.EndsWith("_mag.vmdl_c") &&
                !file.Contains("_broken") && !file.Contains("sticker")) items.TryAdd(key, file);
        }
        foreach (var entry in pak.Entries["vnmclip_c"])
        {
            string file = entry.GetFullPath();
            if (!file.StartsWith("animation/anims/")) continue;
            string[] seg = file.Split('/');
            if (seg[2] is not ("world" or "viewmodel")) continue;
            var name = seg[2]+"/"+seg[^1].Split('.')[0];
            if (file.Contains("+non_additive.") || !file.Contains('+') && !poses.ContainsKey(name)) poses[name]=file;
        }
    }

    public Resource Read(string file)
    {
        if (!file.EndsWith("_c")) file+="_c";
        var entry = pak.FindEntry(file) ?? throw new FileNotFoundException(file);
        pak.ReadEntry(entry, out var bytes, false);
        var resource = new Resource { FileName=file };
        resource.Read(new MemoryStream(bytes));
        return resource;
    }

    public Resource Item(string key) => Read(items[key]);
    public Resource Pose(string key) => Read(poses[key]);
    public void Dispose() => pak.Dispose();
}

// These keys match ReplayIcons.key and are the only item identifiers in the output.
sealed record Equipment(string Key, string Asset, string Hand, string Body)
{
    public static IEnumerable<(string, Equipment[])> Batches()
    {
        static Equipment Same(string key) => new(key,key,"idle_"+key,key);
        yield return ("core", [
            new("knifect","knife_default_ct","idle_knife","default_ct"),
            new("knifet","knife_default_t","idle_default_t","default_t"),
            new("usps","usp_silencer","idle_pistol","usp"),
            new("glock","glock18","idle_glock","glock")
        ]);
        yield return ("main", [
            new("ak47","ak47","idle_ak","ak"),
            new("m4a1s","m4a1_silencer","idle_rifle","m4a1s"), Same("m4a4"), Same("awp"), Same("ssg08")
        ]);
        yield return ("gear", [
            new("he","hegrenade","idle_hegrenade","grenade"),
            new("flash","flashbang","idle_flashbang","grenade"),
            new("smoke","smokegrenade","idle_smoke","grenade"),
            new("decoy","decoy","idle_grenade","grenade"),
            new("incendiary","incendiary","idle_incendiary","grenade"), Same("molotov"), Same("c4")
        ]);
        yield return ("pistols", [
            Same("deagle"), Same("elite"), Same("p250"), Same("tec9"), Same("fiveseven"),
            new("p2000","hkp2000","idle_hkp","hkp"), Same("cz75a"), Same("revolver"), Same("taser")
        ]);
        yield return ("smg", [
            Same("mac10"), Same("mp9"), Same("mp7"), Same("mp5sd"), Same("ump45"), Same("bizon"), Same("p90")
        ]);
        yield return ("rifles", [
            Same("aug"), Same("famas"), new("galil","galilar","idle_galilar","galilar"),
            new("sg553","sg556","idle_sg556","sg556"), new("g3sg1","g3sg1","idle1_g3sg1","g3sg1"),
            Same("scar20")
        ]);
        yield return ("heavy", [
            Same("mag7"), Same("nova"), Same("xm1014"), Same("sawedoff"),
            new("m249","m249","idle1_m249","m249"), Same("negev")
        ]);
    }
}
