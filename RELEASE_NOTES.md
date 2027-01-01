## v5.7.4 · 降低录像解析和统计时的内存峰值

- 解析和重新解析录像时逐帧写入回放缓存，数据分析逐帧读取。相邻帧中相同的装备记录共享内存，原有采样精度和缓存格式保持不变。
- 网页服务器将新录像解析与需要读取整场比赛的分析任务排队处理。已有的分回合回放、录像列表和网站健康检查仍可访问。
- Replay caches now stream frame by frame and reuse unchanged equipment across samples. Hosted parsing and full-match analysis share a queue to limit peak memory. Existing recordings and caches remain compatible.

## v5.7.3 · 减少网页版启动时的网络请求

- 网页回放首次打开时，页面所需的脚本和样式由 12 个请求合并为 3 个。中英文使用同一份页面样式，四个页面共用各自语言的启动脚本。
- 再次打开时可复用未变的脚本和样式。普通访问等待页面响应超过 2.5 秒时，可先打开本机已安装的离线页面。在线录像列表继续实时读取，本地离线录像留在当前设备上。
- The hosted replay page now starts with three script and stylesheet requests, down from twelve. A stalled return visit can open the installed interface after 2.5 seconds. Online demo lists still come from the server.

## v5.7.2 · 3D 地图下载中断后自动续传

- Ancient 等地图的完整及高清模型遇到断流或请求卡住时，从缺失位置自动续传。慢速连接会使用更小的分片，完整校验通过后再切换画面。
- 下载模型时预读下一回合，仍可直接跳转任意回合。地图菜单显示已下载的数据量、自动续传和模型准备进度。中断后可点「重试」继续，无需清除缓存。
- Full and HD maps now resume interrupted downloads in smaller ranges. You can still seek to any round while the map loads. The Map menu shows transfer progress and distinguishes a connection issue from a graphics error.

## v5.7.1 · 修复已看过的地图停在轻量预览

- 旧版 VPK 碰撞缓存不再阻止 Ancient 等地图加载高清或完整模型。新选的本机地图版本仍按手动选择显示。
- 大型模型按段保存。下载中断后可接着加载，完整校验通过才显示。地图菜单支持单独清除当前模型缓存并重载，保留回合和进度。
- Old collision caches no longer block detailed maps. Large map downloads resume from verified file revisions. Clear and reload a single map without removing demos or changing replay time.

## v5.7.0 · 网页加载与区域缓存

- 回放、地图、数据与 AI 分析按页面和语言合并程序文件。回放页的脚本请求从 35 个减少到 3 个，内容不变时直接复用缓存。
- 网站可选接入独立的只读节点，分发雷达图、3D 场景、离线解析器和公开回合。浏览器校验文件，节点异常时从原站继续读取。公开回合每次取用前仍由原站确认访问权限。
- 本地录像仍留在浏览器内。账号、密钥、个人分析与原始 Demo 不通过节点，桌面版继续本机运行。
- Hosted pages now use content-addressed bundles. Optional read-only regional caching verifies public assets and playback parts with a same-origin fallback. No mirror is enabled by default.

## v5.6.1 · 加快再次打开 3D 回放

- 地图、人物和装备共用一份解码脚本，中英文页面共用缓存。脚本内容更新后自动获取新版，减少在弱网下重复确认文件的等待时间。
- 优先加载可播放的基础地图和人物装备，高清场景在后台补齐。离线准备不再重复下载各个解码脚本，仍按需加载 3D 数据。
- Cache the 3D worker and its decoders under one content-based URL for both languages. Prioritize the playable scene and equipment over the HD background.

## v5.6.0 · 3D 人物、武器与持握动作

- 第一人称显示手臂、手套与当前装备。跟随和自由视角显示两队人物的护具、背心和持枪姿态。共支持 44 种装备外形，包括双枪、双方匕首、投掷物与 C4。
- 按录像中的移动、朝向、俯仰角、视点高度和开火时刻重建姿势。步态直接按时间采样，暂停、跳转或切回合无需从头模拟。
- 道具飞行中砸到选手并实际扣血时，在命中位置和小地图用青色菱形标记。单独显示碰撞与爆炸造成的扣血，避免把飞行中命中算入爆炸伤害。
- 人物与装备分组加载，优先载入当前队员。切回 2D 停止未完成的装备下载。加载中或本站未提供相应数据时仍可继续回放。
- 采用两种阵营默认外观，持握和脚步为重建动作，不含玩家个性化皮肤及逐帧换弹。安装包不附带游戏文件，显示数据构建方式见 MAP_SOURCES.md。
- Detailed first-person hands and equipment, team models and time-sampled movement in 3D. Up to 44 loadout models are loaded on demand. Direct projectile hits are shown separately from HE blast damage. Optional display data is supplied separately by the installation operator.

## v5.5.0 · 3D 地图模型与静态材质

- 3D 回放先显示轻量场景，后台准备当前地图的静态可见模型、材质和明暗，播放、拖动、切回合共用场景。
- 在「地图 → 地图精度」选择完整、高清、轻量或自动。自动模式优先为手机选取高清档，为桌面机选取完整档。精度按设备保存。地图加载失败可重试。
- 网页与桌面支持按需读取已部署的显示数据。安装包不内置游戏文件。手动选用本机 VPK 时保持该版本的碰撞网格。具体部署与限制见 MAP_SOURCES.md。
- 3D replay now supports full-detail and mobile-friendly textured maps, with an instant lightweight scene during loading. Choose a quality level in Map. Optional data is provided separately by the installation operator.

## v5.4.0 · 3D 道具覆盖与受影响选手

- 在第一人称、跟随和自由视角查看烟幕、燃烧区域、手雷冲击和闪光爆点。小地图同步显示范围。拖动、暂停和跳回合直接还原当前时刻。
- 燃烧区域跟随录像中的火点扩散与熄灭。手雷标出实际扣血，闪光按各人受闪时长显示恢复进度。关闭透视后隐藏穿墙标注。
- 烟雾和高爆手雷的可视范围按爆点、静态掩体与场景深度估算，仅作复盘参考。缺少火点记录时只标出燃烧起点。
- 3D replay now shows smoke, active fire cells, HE coverage and individual flash recovery on the timeline and radar. Smoke and blast areas are estimates. Damage and flash events come from the demo.

## v5.3.0 · 网页版自动加载 3D 地图

- 手机、平板和电脑浏览器点 **3D** 即可加载网站提供的当前地图，在线录像和浏览器离线录像都能使用。无需在手机上安装 CS2 或准备 VPK。
- 仅在启用 3D 时读取简化的静态几何。打开 3D 分享链接时，地图与目标回合并行载入。校验成功后按地图版本缓存，切换回合不重复加载。
- 保留手动指定旧版地图和桌面版的本机读取方式。本地 Demo 和手动选择的 VPK 不会上传。
- On the web, open 3D to load the current map automatically, including for device-only replays. Verified maps are cached per browser. Desktop map lookup and optional local overrides still work.

## v5.2.0 · 按回合载入回放

- 播放和打开分享链接时，先载入回合目录和目标回合，后续回合在后台分批准备。控制台和手机页面区分服务器录像与本机录像，载入画面时不再提前显示 100%。
- 2D 和 3D 共用原始位置、瞄准、装备和道具轨迹。快进时优先处理最后选中的回合。搜索仍覆盖整场。
- 浏览器离线录像在设备上按回合读取。旧缓存首次打开会在本机建立索引，保留原文件和分析结果。手机竖屏录像库分行显示比赛名和播放操作。
- Replays open on the selected round while more rounds load in the background. Device-only recordings are indexed locally. Jumping rounds prioritizes your last selection, and search still covers the entire match.

## v5.1.1 · 录像库优先加载

- 网页回放打开时提前读取服务器录像目录，仅获取列表。服务器和浏览器离线录像哪边先到就能先播放，加载中显示进度提示，刷新保留文件夹和搜索条件。
- 后台离线资源分批下载，可续传已完成的文件。更新时校验并复用相同的解析器，减少重复下载。
- The replay library loads the online catalog early and shows playable demos as each source becomes available. Offline setup resumes in small batches and reuses an identical cached parser.

## v5.1.0 · 手机横屏回放

- 手机横屏时，地图上方的导航和工具收进右下角菜单，底部保留一行播放控制。切换方向时保留选手、回合、倍速和播放进度。
- 2D 地图两侧显示双方阵容和装备，3D 默认全宽观看。点比分可收放名单，点回合时钟可直接选回合。窄屏的前后 5 秒按钮在菜单里。
- 横屏录像库左侧选文件夹，右侧直接搜比赛。搜索、绘图、显示设置、事件和语言切换都可以从菜单进入。
- In phone landscape, the replay fills the screen above a single control bar. Tap the score for lineups, the clock to jump rounds or the menu for search, drawing, language and the two-column demo library. Turning your phone keeps the current player and playhead.

## v5.0.0 · 3D Demo Viewer

- 在比赛回放中点「3D」，沿用当前选手、回合、进度和播放倍速。第一人称、跟随、自由三种视角共用 2D 时间轴，可以切换透视、点选队员或查看小地图。
- Windows 版可从本机 Steam 读取地图。网页和其他设备可选择 CS2 安装目录 `game/csgo/maps` 中与比赛对应的单文件 VPK，可多选。地图仅在设备上读取，不会上传。需启用 WebGL 2。
- 后台一次准备地图的静态碰撞几何，跳转时复用显存中的场景。人物和武器使用轻量模型，未包含游戏贴图、动态门和破坏效果。旧录像缓存以水平视角回放，需要俯仰角时可按「地图」内的提示重新解析。
- Switch between 2D and 3D at the same time and player. Choose first-person, chase or free camera. Use a matching local CS2 map VPK and WebGL 2. Only the static collision geometry is drawn, with low-poly players and weapons. Files stay on your device. Reparse older demos for vertical aim.

## v4.22.0 · 2D 回放触控适配

- Mac 和触屏设备默认启用「触控」。在回放工具栏可随时切换，当前浏览器会记住选择。触控模式放大了播放、回合、名单和面板中的操作区域。
- 单指拖动雷达，双指捏合缩放。轻点人物可查看详情，按住时人物继续移动也能选中。绘制和放置标记时地图保持锁定。
- 横滑回合栏，点按或拖动本回合及全场进度条。拖动时暂时停播，松手后恢复之前的播放状态。兼容部分 Mac 触控驱动转发的鼠标和滚动输入。
- Touch mode is on by default on Mac and touchscreen devices. Tap Touch to switch back to mouse controls. Drag to pan, pinch to zoom, swipe through rounds or scrub either timeline without fighting playback.

### macOS 启动器和更新重试

- 将整个便携包解压到可写目录，双击 CS2 Demo Viewer.app。用菜单栏的播放图标重新打开页面或退出，无需终端。旧安装可从新版 ZIP 单独复制启动器到 bin 文件夹旁。
- 检查版本和下载更新时先直连 GitHub。网络失败时自动通过 macOS 已启用的 HTTPS 或 SOCKS5 代理重试一次，保留原有的更新校验。
- On Mac, double-click CS2 Demo Viewer.app and use the menu bar play icon to reopen or quit. The updater tries GitHub directly before retrying a failed transfer once through the system HTTPS or SOCKS5 proxy.

## v4.21.0 · 地图绘图触控适配

- 在回放绘图或空白战术板中选择「平移」，单指拖动地图，双指围绕指间中心缩放。松开一指后可继续拖动。
- 画笔、线条、箭头、图标和橡皮擦会锁定地图，避免绘制时误移动或缩放。绘图工具栏打开时，普通滚动用于平移，支持 macOS 转发的滚动和捏合手势。
- Select Pan to drag with one finger or pinch to zoom on the blank board and in replay drawing. Drawing tools lock the map. With the drawing toolbar open, scrolling pans the map in Pan mode.

## v4.20.0 · 回放瞄准方向

- 2D 回放默认显示每名存活玩家的半透明瞄准扇形。CT 为蓝色，T 为金黄色。人物重叠或被选中时，扇形大小保持稳定。
- 可在「地图显示设置 → 玩家 → 瞄准方向」中开关。扇形表示水平瞄准朝向，不计算墙体或烟雾遮挡。已有录像无需重新解析。
- Translucent cones show each living player's aim in blue for CT and gold for T. Toggle Aim direction under Map display settings → Players. Cones show heading only, without wall or smoke checks.

## v4.19.0 · Windows 和 macOS 联网更新

- 在本地 Viewer 顶部点击「检查更新」。发现新版本后，点击「立即更新」即可下载、校验并重启。保留原端口、录像库、缓存和设置。
- 首次使用请完整解压对应安装包。Windows x64 运行 Start Viewer.cmd，Apple 芯片 Mac 选择 darwin-arm64，Intel Mac 选择 darwin-amd64，双击 Start Viewer.command。Mac 包使用临时签名，未经过 Apple 公证。
- 已有 Windows v4.18.1 及更早版本的用户需先按 README 升级一次。网页版由网站维护。
- Update from the local Viewer on Windows x64 or macOS (Apple silicon and Intel). Check for updates, then choose Update now. Keep the entire extracted folder in a writable location. The macOS builds are ad-hoc signed and not notarized.

## v4.18.1 · 跨场搜索性能优化

- 逐帧读取搜索所需的数据，降低首次检索大录像时的内存开销。
- 在有容量上限的内存缓存中复用搜索数据。重新解析或移除录像后，旧数据不再参与搜索。
- Stream search data from large replays and reuse results in a bounded cache. Each request still checks access and the current replay revision.

## v4.18.0 · 回放与跨地图搜索

- 在 2D 回放和地图分析中组合搜索选手、战队、道具、落点、出手点、站位、状态、武器、时间、阵营和胜负。支持中英文联想、筛选表单、条件标签和回合跳转。
- 支持当前地图或全部已选地图，10 张地图共 286 个中英文区域。位置按雷达和楼层近似归类，跨图搜索按各图的实际点位分别匹配。
- Search replays and selected maps with autocomplete, filters and direct jumps to the matching round. Combine player names, utility, callouts, movement, weapons and time. Browser-local recordings stay on the device.

## v4.17.0 · 回放绘图与空白战术板

- 在比赛回放里点「绘图」标注当前回合，或在首页点「选择地图绘图」直接打开空白战术板。支持多色手绘、直线、手绘箭头、直线箭头、六种道具、交火和死亡标记。
- 回放按比赛、回合与楼层保存标记，空白战术板按地图和楼层保存。标记在本次页面内有效，刷新或关闭页面后清除。
- Choose **Draw** during a replay or **Draw on a map** without a demo. Draw lines and arrows, place utility and combat markers, and undo or redo edits. Each round, blank map and floor keeps its own drawings until you reload or close the page.

## v4.16.1 · 固定回放中的姓名和枪械

- 2D 回放中，姓名固定在人物圆点正上方，枪械图标固定在姓名上方。多人交叉或重叠时，两行标签随各自选手移动，保持原有尺寸和透明度。
- In 2D replay, each name stays above its player marker with the weapon icon above the name. The compact, translucent labels keep their positions even when players cross or overlap.

## v4.16.0 · 在 CS2 播放当前回合

- 在 Windows 的 2D 回放页选择真实比赛的一个回合，点击「在 CS2 播放本回合」。网页版首次使用时，解压此版本并启动一次桌面 Viewer，以注册回放链接。
- 由 Viewer 启动的游戏使用临时回放专用模式，可连续切换回合。要打匹配，请关闭回放会话并从 Steam 正常启动 CS2。
- Select a round in a real match and choose **Play this round in CS2**. To use the website on Windows, extract this release and start the desktop viewer once. Online demos are downloaded on demand for game playback. Browser-local demos stay on the computer.
- Subsequent clicks reuse the replay session. To return to matchmaking, close the session and start CS2 normally from Steam.

## v4.15.1 · 更小的回放雷达名牌

- 人物圆点旁使用半透明的小号队色名牌，当前手持武器以剪影叠在名字上方。可在「显示设置」中分别开关名字和武器。
- The replay radar now shows a small translucent team-colored name tag with the weapon silhouette above it. Player names and weapons can be toggled separately in display settings.

## v4.15.0 · 公开在线录像库

- 访客打开录像库即可选看服务器上的比赛、跳转到指定回合并查看地图分析和比赛统计。首次打开时按需解析，后续访客共享已生成的回放。
- Visitors can browse the online library, open a match or a specific round, and explore map analysis and match statistics without signing in. Replays are prepared on demand and cached for subsequent viewers.

## v4.14.1 · 人物移动特效

- 比赛回放和战术片段把移动状态画在人物圆点上。静步显示蓝色慢波纹，跑步显示更大的黄色快波纹，蹲下显示最慢的白色波纹，腾空时圆点两侧出现小翅膀。站立不动时只保留原有标记。
- 波纹跟随回放时间。暂停、变速或拖动进度条时，特效与当前画面同步。比赛回放的「显示设置」中可以查看图例和开关特效。
- Player markers show blue ripples for walking, larger and faster yellow ripples for running, slow white ripples for crouching and a pair of wings while airborne.

## v4.14.0 · 回放人物移动状态

- 比赛回放的地图标签、两队名单和玩家详情显示跑步、静步、静止、蹲行和空中。地图标签可在显示设置中开关。战术片段预览也显示移动状态。
- 跑步和静步结合位置变化与录像记录的静步标志判定。旧缓存可重新解析，网页离线录像可重新选择原始 DEM 或 ZIP 原位更新。
- Player movement is shown on the radar and rosters. Scrub the timeline to see when a player switches between running and walking.

## v4.13.1 · 手机端语言切换

- 手机顶部第一行直接显示「中文」和「English」，点选即可切换当前页面。语言入口随页面一起显示。
- On phones, tap **中文** or **English** beside the CS2 Replay logo to switch languages.

## v4.13.0 · 中文与 English 双语界面

- 在四个工作区的顶部导航切换中文或 English，浏览器记住选择。
- 英文版提供比赛回放、地图分析、比赛统计和 AI 复盘，也支持已缓存的网页版离线界面。
- Choose English in the top bar, or open the website at /viewer/en/. Replay links retain match and round context.

## v4.12.0 · 跨 Demo 战术回合检索

在地图分析保存或圈选报点，按队伍、阵营、开局时段、进区人数和首次交火查询回合。查看命中分母、胜负与缺失记录，连续播放或按首交火同步比较胜负回合，也可把查询证据与回放送到 AI 复盘。
