using System.Numerics;
using ValveResourceFormat.Blocks;
using ValveResourceFormat.ResourceTypes;
using ValveResourceFormat.Serialization.KeyValues;
using ValveKeyValue;
using Clip = ValveResourceFormat.ResourceTypes.ModelAnimation2.AnimationClip;
using FrameBone = ValveResourceFormat.ResourceTypes.ModelAnimation.FrameBone;
using Skeleton = ValveResourceFormat.Animation.Skeleton;
using Transforms = System.Collections.Generic.Dictionary<string,System.Numerics.Matrix4x4>;

sealed record Sample(Transforms Body, Transforms Equipment);
sealed record Palette(string Name, int Joints, float Duration, List<float[]> Frames);

sealed class Rig
{
    // The first nine joints are replaceable gait channels. Two independent
    // weapon sockets at the end are reserved for the two-handed pistol pair.
    public const int Legs=9, Slot=23, Left=62, Right=63, Count=64;
    readonly Library game;
    readonly Dictionary<string,Skeleton> skeletons = new();
    readonly List<string> names = [
        "pelvis","leg_upper_L","leg_lower_L","ankle_L","ball_L","leg_upper_R","leg_lower_R","ankle_R","ball_R",
        "spine_0","spine_1","spine_2","spine_3","neck_0","head_0",
        "clavicle_L","arm_upper_L","arm_lower_L","hand_L","clavicle_R","arm_upper_R","arm_lower_R","hand_R","wpn"
    ];
    readonly Matrix4x4[] neutral = new Matrix4x4[Count];

    public Rig(Library game)
    {
        this.game=game;
        using var file=game.Read("agents/models/ctm_sas/ctm_sas.vmdl");
        var model=(Model)file.DataBlock!;
        var bind=Bind(model);
        names.AddRange(model.Skeleton.Bones.Where(b=>b.Name.StartsWith("finger_")).Select(b=>b.Name));
        if(names.Count!=Left) throw new InvalidDataException("Unexpected finger layout");
        names.AddRange(["weapon_l","weapon_r"]);
        for(int i=0;i<Count;i++)
            neutral[i]=i==Slot || i>=Left ? Matrix4x4.Identity : bind[names[i]];
    }

    static Transforms Bind(Model model)
    {
        var result=new Transforms();
        foreach(var b in model.Skeleton.Bones)
            result.Add(b.Name, b.BindPose * (b.Parent==null?Matrix4x4.Identity:result[b.Parent.Name]));
        return result;
    }

    static Matrix4x4 Inverse(Matrix4x4 m) => Matrix4x4.Invert(m, out var value) ? value
        : throw new InvalidDataException("Singular joint transform");

    Transforms Frame(Clip clip, int index)
    {
        if(clip.IsAdditive)throw new InvalidDataException("Absolute reference pose required: "+clip.Name);
        if(!skeletons.TryGetValue(clip.SkeletonName, out var skeleton))
        {
            using var r=game.Read(clip.SkeletonName);
            skeleton=new Skeleton(((BinaryKV3)r.DataBlock!).Data.Root);
            skeletons.Add(clip.SkeletonName,skeleton);
        }
        var local=new FrameBone[skeleton.BoneIDs.Length];
        var world=new Matrix4x4[local.Length];
        var result=new Transforms(StringComparer.OrdinalIgnoreCase);
        clip.ReadFrame(index,local);
        for(int i=0;i<local.Length;i++)
        {
            int parent=skeleton.GetParentBoneIndex(i);
            world[i]=local[i].ToMatrix()*(parent<0?Matrix4x4.Identity:world[parent]);
            result[skeleton.BoneIDs[i].ToString()]=world[i];
        }
        return result;
    }

    public Sample Idle(string name)
    {
        using var file=game.Pose(name);
        var a=(Clip)file.DataBlock!;
        var item=a.SecondaryAnimations.FirstOrDefault();
        return new Sample(Frame(a,0),item==null?new Transforms():Frame(item,0));
    }

    // Collapse secondary attachments onto their animated parent. Bind(s) from
    // different characters are all converted into a single viewer space.
    public (int Index,Matrix4x4 Space)[] Channels(Model model, Sample? item)
    {
        var bones=model.Skeleton.Bones;
        var bind=Bind(model);
        var result=new (int,Matrix4x4)[bones.Length];
        if(item==null)
        {
            foreach(var b in bones)
            {
                var driver=b;
                while(driver.Parent!=null && !names.Contains(driver.Name)) driver=driver.Parent;
                int ix=Math.Max(0,names.IndexOf(driver.Name));
                result[b.Index]=(ix,Inverse(bind[driver.Name])*neutral[ix]);
            }
            return result;
        }
        var frame=new Transforms(StringComparer.OrdinalIgnoreCase);
        foreach(var b in bones)
        {
            if(!item.Equipment.TryGetValue(b.Name, out var pose))
                pose=b.Parent==null?Matrix4x4.Identity:b.BindPose*frame[b.Parent.Name];
            frame[b.Name]=pose;
            int socket=Slot;
            bool lighter=item.Equipment.ContainsKey("lighter") && item.Equipment.ContainsKey("molotov");
            if(lighter || item.Equipment.ContainsKey("weapon_l") && item.Equipment.ContainsKey("weapon_r"))
            {
                for(var joint=b;joint!=null;joint=joint.Parent)
                {
                    if(joint.Name.Equals(lighter?"lighter":"weapon_l",StringComparison.OrdinalIgnoreCase))socket=Left;
                    if(joint.Name.Equals(lighter?"molotov":"weapon_r",StringComparison.OrdinalIgnoreCase))socket=Right;
                }
                if(socket==Slot)socket=b.Name.EndsWith("_l",StringComparison.OrdinalIgnoreCase)?Left:Right;
                pose*=Inverse(item.Equipment[lighter?(socket==Left?"lighter":"molotov"):names[socket]]);
            }
            result[b.Index]=(socket,Inverse(bind[b.Name])*pose);
        }
        return result;
    }

    float[] Skin(Sample s,int joints,bool arms)
    {
        var output=new List<float>(12*joints+4);
        for(int i=0;i<joints;i++)
        {
            string name=names[i];
            if(i>=Left && s.Equipment.ContainsKey("molotov"))name=i==Left?"lighter":"molotov";
            Matrix4x4 m;
            if(i>=Left && s.Equipment.TryGetValue(name, out var attachment))m=attachment*s.Body["wpn"];
            else if(s.Body.TryGetValue(name, out var target))m=Inverse(neutral[i])*target;
            else if(i>=Left || arms && i<16 || arms && i==19)m=Matrix4x4.Identity;
            else throw new InvalidDataException("Missing animated joint: "+name);
            output.AddRange([m.M11,m.M21,m.M31,m.M41,m.M12,m.M22,m.M32,m.M42,m.M13,m.M23,m.M33,m.M43]);
        }
        Vector3 hip=arms?Vector3.Zero:s.Body["pelvis"].Translation;
        output.AddRange([hip.X,hip.Y,hip.Z,0f]);
        return output.ToArray();
    }

    public Palette Position(string key, Sample pose, bool arms=false) =>
        new(key,Count,0,[Skin(pose,Count,arms)]);

    public Palette Gait(string key)
    {
        using var file=game.Pose("world/"+key+"_rifle");
        var clip=(Clip)file.DataBlock!;
        var frames=new List<float[]>();
        // A pose in midair is sampled independently of the walk cycle.
        bool air=key.StartsWith("inair");
        int n=air?1:clip.NumFrames-1;
        for(int i=0;i<n;i++)
            frames.Add(Skin(new Sample(Frame(clip,air?clip.NumFrames/2:i),new Transforms()),Legs,false));
        return new(key,Legs,clip.Duration,frames);
    }
}
