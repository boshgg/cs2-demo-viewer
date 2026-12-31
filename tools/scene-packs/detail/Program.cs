// Build-time only. Inputs and intermediate files stay outside the web root.
if(args.Length!=3 || !System.Text.RegularExpressions.Regex.IsMatch(args[1],@"\Ade_[a-z0-9_]{1,40}\z"))
    throw new ArgumentException("Usage: SceneDetail <csgo directory> <map> <scratch folder>");
var directory = Directory.CreateDirectory(Path.Combine(args[2],args[1]));
using var source = new Source(args[0],args[1]);
new WorldBuilder(source,args[1],directory.FullName).Build();
