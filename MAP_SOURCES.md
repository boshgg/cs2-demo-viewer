# 地图资源与坐标

本地查看器内置 10 张 CS2 地图的雷达图，Nuke、Train、Vertigo 含上下层。所有图片与标定来自同一份 [Awpy 官方地图数据 release 2000935](https://github.com/pnxenopoulos/awpy-data/releases/tag/2000935)。运行查看器不需要访问外网。

## 3D 回放的地图来源

网页托管模式可提供按需加载的简化碰撞网格。点击 3D 后，浏览器仅为当前地图请求经过内容摘要标识的显示数据，并在本地校验 SHA-256。相同版本下次可从浏览器缓存读取，清理网站数据后需要重新获取。服务器未配置该地图时仍可选取本机版本。桌面版保持独立，使用本机 Steam 库或环境变量 `CS2_VIEWER_MAPS` 指定的绝对路径。

手动选择与录像匹配的单文件 VPK 时，浏览器只缓存通过解析验证的压缩物理数据，优先于自动来源。手动选择的文件不会上传。不同浏览器和网站地址分别缓存。若游戏更新后地图结构改变，请选择录像对应版本，文件名相同不能证明版本相同。

### 托管站点配置

仅处理已获准用于托管的数据。构建工具使用 Node.js 24 和 meshoptimizer。以下示例只生成 Ancient 和 Mirage，省略地图名时处理 `web/maps/manifest.json` 中的所有地图。

```sh
npm ci --ignore-scripts --prefix tools/scene-packs
node tools/scene-packs/build.mjs "/path/to/game/csgo/maps" ./tmp/scene-maps de_ancient de_mirage
```

将生成的 `.csm` 文件放入站点的 `<data-dir>/scene-maps/`，确认服务账户有读取权限，再重启 Viewer。无需上传游戏目录。服务只加载清单内名称与文件头相符的独立文件，每个最多 8 MiB，合计最多 32 MiB。网站的 `hosted-config.js` 提供名称、摘要和大小。浏览器仅按该摘要访问 `scene-maps/<map>/<hash>`，更新地图后自动切换缓存版本。地图包不进入应用安装包、离线预下载清单或 Git 仓库。

### 完整与高清地图

可选显示层使用 [ValveResourceFormat 21.2.7894](https://www.nuget.org/packages/ValveResourceFormat/21.2.7894) 读取运营者提供的地图和共享材质。使用 .NET 11 SDK，先安装上面的 Node.js 依赖。在项目根目录按地图构建，例如

```sh
dotnet run -c Release --project tools/scene-packs/detail -- "/path/to/game/csgo" de_ancient ./tmp/scene-scratch
node tools/scene-packs/detail/pack.mjs ./tmp/scene-scratch ./tmp/scene-detail de_ancient 0
node tools/scene-packs/detail/pack.mjs ./tmp/scene-scratch ./tmp/scene-detail de_ancient
```

构建工具只读游戏安装目录。临时目录和游戏目录都应位于网站之外。使用同一地图版本生成轻量层及显示层。只将获准提供的 `de_*.full.csh`、`de_*.hd.csh` 放在 `<data-dir>/scene-detail/`，重启程序生效。两档可独立部署。单个文件上限 80 MiB，总上限 1 GiB。浏览器按需获取当前精度，校验摘要后按块解码。二进制文件不进 Git 或离线应用预下载列表，未配置、显存不足或加载失败时可继续使用轻量层。

完整档按静态世界节点的可见绘制批次构建，重排索引并量化坐标，不做几何简化。高清档按世界坐标误差合并小面，保留贴图接缝和裁切边缘。两档都用预先合成的表面颜色与静态光照，省去动态阴影、粒子和高开销的实时材质计算。相机阻挡与道具范围计算仍使用独立的碰撞网格。手动选择旧版 VPK 时以该文件的碰撞网格为准，防止混合不同版本。

### 人物与装备显示数据

可选人物层和地图层可分别部署。在有权使用的本机游戏安装目录上运行以下两条命令。需要 .NET 11 SDK、Node.js 24 及上文所列的 ValveResourceFormat 版本。临时目录应位于网站之外。

```sh
dotnet run -c Release --project tools/scene-packs/actors -- "/path/to/game/csgo" ./tmp/actor-scratch
node tools/scene-packs/actors/pack.mjs ./tmp/actor-scratch ./tmp/scene-actors
```

只把获准提供的 `.csa` 显示数据放入 `<data-dir>/scene-actors/` 并重启服务。保留源文件和中间文件在本机。Git、桌面安装包与离线预加载清单不包含这些二进制数据。程序启动时只检查固定的七个分组，单个文件上限为 8 MiB。`core` 包含两队默认外观、手臂、步态和常用开局装备。其余六组为 `main`、`gear`、`pistols`、`smg`、`rifles` 和 `heavy`。缺少有效的 `core` 时使用内置轻量外形。浏览器仅在 3D 中按需获取，先验证 SHA-256，再解码与缓存。移动设备不需要安装游戏。

显示数据保留所选人物与装备最高细节层的几何形状，合并表面材质并预计算明暗。武器优先使用高清主体。固定的 64 个骨骼与挂点驱动握持、步态和视线方向。双枪、燃烧瓶及打火机使用独立挂点。回放直接按当前时间采样，不模拟动态阴影和粒子。持握、步态和开火回弹为复盘近似值，不含逐帧换弹及皮肤饰品。数据来源的权利归原权利人所有。

### 几何数据与限制

代码读取 VPK 中 `maps/<map>/world_physics.vmdl_c` 的 PHYS 数据，按原始世界坐标构建静态三角网格和凸包。解析实现参考 [ValveResourceFormat 的 BinaryKV3 格式处理](https://github.com/ValveResourceFormat/ValveResourceFormat/blob/master/ValveResourceFormat/Resource/ResourceTypes/BinaryKV3.cs) 和 [Awpy 的地图几何说明](https://github.com/pnxenopoulos/awpy-data#geometry)。Zstandard 解压使用 [fzstd](https://github.com/101arrowz/fzstd)，许可见 `web/vendor/fzstd.js`。

回放不启动游戏。轻量层采用分面色块。完整和高清层使用压缩贴图，在可见模型留下的下方空隙用实际碰撞面补底。透明玻璃、动态门窗、破坏状态、部分装饰、混合材质、天空与烟雾遮挡可能与实战有差异。内置示例录像缺少真实高度，3D 示例只用于演示操作。

### 道具的可视范围

3D 回放按当前回合和时间查找效果。烟幕沿用 2D 雷达的 144 单位半径，展开后在结束前 1.5 秒消散。高爆手雷以 350 游戏单位为示意半径。两者都从爆点附近向 32 个方向查找静态掩体，再按镜头看到的场景深度裁切。显示范围用于复盘，无法还原逐体素的烟雾、子弹穿烟或游戏的精确伤害计算。

火焰使用解析器最近一次已记录的燃烧点，每个火点沿用雷达的 27 单位半径。高爆伤害须在同一回合、同一投掷者的引爆时刻附近有对应手雷伤害记录。闪光恢复来自单个受闪事件或选手帧上的剩余受闪时间。爆点亮斑仅用来定位，实际受闪选手以录像为准。

## 2D 雷达图固定来源

- 项目：[pnxenopoulos/awpy-data](https://github.com/pnxenopoulos/awpy-data)
- Release：`2000935`，发布于 `2026-10-23T06:12:47Z`
- Release 指向的代码提交：`7c73907f74521d271f0eb40bcbe14a4912184e05`
- 游戏版本：ClientVersion `2000935`，PatchVersion `1.41.9.2`
- Steam build：`26144732`；SourceRevision：`11162119`
- 图片原包：[images.zip](https://github.com/pnxenopoulos/awpy-data/releases/download/2000935/images.zip)
- 原包 SHA-256：`217dec0b1f2203cc7e9f7bb1b9ef13873665f093203a7df7231b9eb0074b649e`，下载后已与上游 manifest 核对。
- 坐标原表：[map_data.json](https://github.com/pnxenopoulos/awpy-data/releases/download/2000935/map_data.json)
- 上游原始元数据保存在 `web/maps/upstream-map-data.json` 和 `web/maps/upstream-manifest.json`，应用使用转换后的 `web/maps/manifest.json`。

图片直接从原包解出，没有缩放、裁切或重绘。13 张 PNG 均为 **1024 × 1024**。

## 坐标约定

与 [demoinfocs 的地图转换示例](https://github.com/markus-wa/demoinfocs-golang/blob/master/examples/map_metadata.go) 和 [Awpy 的 world_to_pixel 实现](https://github.com/pnxenopoulos/awpy/blob/afb1537f1e8cfe5ebcd54b29fb001707ab2bd5d2/crates/awpy-python/python/awpy/plot.py) 一致：

```text
pixelX = (worldX - posX) / scale
pixelY = (posY - worldY) / scale
```

雷达左上角为 `(0, 0)`，向右、向下为正，基准边长为 1024。将结果除以 1024 后可映射到任意大小的方形画布。原表的 `rotate`、`zoom` 不参与这套固定全图投影，遵循上游 `world_to_pixel` 的处理方式。

| 地图 | posX | posY | scale | 下层条件 |
| --- | ---: | ---: | ---: | --- |
| Mirage | -3230 | 1713 | 5 | — |
| Inferno | -2087 | 3870 | 4.9 | — |
| Dust II | -2476 | 3239 | 4.4 | — |
| Nuke | -3453 | 2887 | 7 | `z < -495` |
| Ancient | -2953 | 2164 | 5 | — |
| Cache | -2000 | 3250 | 5.5 | — |
| Anubis | -2796 | 3328 | 5.22 | — |
| Vertigo | -3168 | 1762 | 4 | `z < 11700` |
| Overpass | -4831 | 1781 | 5.2 | — |
| Train | -2308 | 2078 | 4.082077 | `z < -50` |

上下层共享 X/Y 标定；`lowerMaxZ` 来自原表 `verticalsections.lower.AltitudeMax`，等于阈值时归上层。

## 搜索用的区域名称

`web/search-areas.js` 为上述 10 张地图整理了 286 个双语报点。Mirage、Inferno、Dust II、Cache、Nuke、Ancient 和 Anubis 的部分中文名称和参考坐标来自 [BoshGG 道具雷达](https://boshgg.com/) 的公开落点及站位。按百分比标记的位置乘以 10.24 即为雷达像素。其余位置与 Train、Vertigo、Overpass 的点位根据内置雷达人工标注。搜索在本地运行，不依赖网站接口。

每个报点可有多个参考位置。查找时先投影到雷达，按上表判断楼层，再在该层 74 像素半径内取最近的参考位置。少量单层底图上的重叠通路另按高度区分，如 Mirage 的下水道与黑屋。地图未知、坐标无效、超出范围或分层图缺失高度且上下层对应不同区域时，不给出点位名。

区域属于近似划分，交界、隔墙、高空爆闪和跨层附近都可能与队员实际报点不同。地图更新时须同时核对底图、投影参数与参考位置，运行 `node --test tests/search-areas.test.cjs` 检查代表点。

## 版本与归属

雷达图只对应上述固定游戏版本。旧 Demo、未来更新或创意工坊重制地图可能与底图不完全一致；查看器不按 Demo 构建版本自动选择历史雷达。未列入 manifest 的地图应使用自适应坐标网格，避免套用不匹配的底图。

按 [awpy-data 的授权说明](https://github.com/pnxenopoulos/awpy-data#licensing)，其构建脚本采用 MIT，但提取的游戏图片及 overview 数据仍属于 **Valve Corporation**，受 Valve 的版权与条款约束，不能将这些资产标为本项目的 MIT 作品。本地收录保留此来源说明；本项目与 Valve 没有关联或背书。
