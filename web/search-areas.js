// Map-local callouts. Coordinates are pixels on the bundled 1024 px radar,
// not world coordinates or viewport positions. See MAP_SOURCES.md.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SearchAreas = api;
})(typeof window === 'object' ? window : globalThis, function () {
  'use strict';

  // A row has an id, Chinese and English names, optional search aliases, then
  // one or more x,y anchors. Multiple anchors trace corridors and broad sites.
  const maps = {
    mirage: {
      projection: [-3230, 1713, 5],
      main: [
        ['t-spawn', '匪家', 'T Spawn', '', 890,322, 895,370, 905,415],
        ['t-ramp', '匪坡', 'T Ramp', '匪家斜坡|T Start Ramp', 895,468, 885,530, 821,556],
        ['ct-spawn', '警家', 'CT Spawn', '警家深处', 320,666, 260,724, 330,730, 348,796, 406,806, 461,816],
        ['ticket', '警亭', 'Ticket Booth', '售票亭|Ticket|CT Ticket', 450,844],
        ['a-site', 'A包点', 'A Site', '默认包点|Default', 553,755, 541,796, 580,780, 508,722, 556,700, 602,721],
        ['triple', '长箱', 'Triple Box', '三箱|Triple', 496,765],
        ['a-ramp', 'A1', 'A Ramp', 'A1内侧|A Main|A1入口', 660,676, 700,648, 735,654, 769,671, 789,612],
        ['palace', 'A2', 'Palace', 'A二楼|宫殿|二楼|A宫|A Palace', 660,797, 726,794, 786,775, 839,781, 842,717, 845,642, 898,610],
        ['balcony', 'A二楼阳台', 'Palace Balcony', 'A2阳台|A阳台|二楼阳台|Balcony', 654,741],
        ['under-palace', '二楼下', 'Under Palace', 'A2下|A二楼下|阴人位|Under Balcony|Shadow', 657,773],
        ['tetris', '匪跳', 'Tetris', '俄罗斯方块|A跳箱', 625,650, 635,690],
        ['sandwich', '三明治', 'Sandwich', '', 585,658],
        ['stairs', '跳台', 'Stairs', '跳台箱|A楼梯|A Stairs', 551,656],
        ['connector', '拱门', 'Connector', '拱门内侧|上拱门|链接|连接|拱门下|Con', 515,505, 514,557, 514,604, 509,653],
        ['jungle', '丛林', 'Jungle', 'JUG|丛林位', 400,600, 418,632, 456,627],
        ['window', 'VIP', 'Window', '中窗|窗口|狙击窗|VIP上|Sniper Nest|Mid Window|Window Room', 409,452, 409,485, 400,539, 424,496],
        ['vent', '通风口', 'Vent', '狗洞|破洞|Vents', 322,549, 320,608, 353,524],
        ['mid', '中路', 'Middle', '中路外侧', 449,488, 468,474, 510,475, 551,472, 600,464, 607,411, 580,403],
        ['top-mid', '中路远点', 'Top Mid', '中路高坡|中路过点', 660,431, 685,469, 642,511, 696,400],
        ['mid-boxes', '沙袋', 'Mid Boxes', '中路沙袋|中路箱子|Mid Sandbags', 729,467, 728,504],
        ['chair', 'L位', 'Chair', '中路凹槽|板凳位|L位凹槽', 579,520],
        ['b-short', 'B小', 'B Short', 'B小道|Catwalk|Short|猫道|B小凹槽', 346,265, 364,302, 418,299, 466,305, 483,330, 485,377, 496,425, 551,425],
        ['ladder', '黑屋', 'Ladder Room', '梯子房|梯子间|小黑屋|Ladder', 424,364, 450,367],
        ['underpass', '下水道', 'Underpass', '地下通道|下水|Under|Underpass Stairs', 443,418, 453,442, 498,254],
        ['b-site', 'B包点', 'B Site', 'B默认|B Default', 233,281, 260,286, 223,316, 311,296, 196,290],
        ['bench', '沙发', 'Bench', 'B长椅|B板凳', 133,277, 141,306],
        ['b-back', 'B外围', 'Back Site B', '外围|B后点|B Backsite', 193,367, 245,359, 305,364],
        ['van', '白车', 'Van', 'B车|货车|B Van', 190,234, 175,196],
        ['b-apps', 'B2', 'B Apartments', 'B二楼|B楼|B公寓|B Apps|Apartments|Apps', 242,191, 296,193, 364,190, 413,190],
        ['b-kitchen', 'B2厨房', 'Kitchen', 'B二楼厨房|B Kitchen', 425,220, 422,255, 495,223],
        ['house', '匪二楼', 'House', '后巷|B外|Back Alley|TV Room', 567,222, 589,172, 661,175, 743,172],
        ['side-alley', '侧道', 'Side Alley', '匪家侧道|Side Alley to Mid', 867,243, 799,218, 721,223, 709,278, 711,343],
        ['market', '超市', 'Market', '商店|Market Room', 201,455, 258,460, 316,465],
        ['market-door', '超市门口', 'Market Door', '超市门|超市后门', 179,408],
        ['market-window', '超市窗口', 'Market Window', '超市窗|超市跳窗', 253,412],
      ],
      // Walkways that overlap in this single-radar map. Heights are in game units.
      stacked: [[417,274,465,425,-280,'underpass'], [633,722,683,785,-100,'under-palace']],
    },
    inferno: {
      projection: [-2087, 3870, 4.9],
      main: [
        ['t-spawn', '匪家', 'T Spawn', '', 98,673, 99,730, 115,788, 168,702],
        ['ct-spawn', '警家', 'CT Spawn', '警家出生点', 917,363, 844,306, 907,264, 887,415, 824,439, 845,221],
        ['a-site', 'A包点', 'A Site', 'A默认|Default', 827,695, 857,677, 809,734, 844,746],
        ['a-back', 'A死点', 'Back Site A', '死点|A后点|Back A', 819,652],
        ['a-box', '竖箱', 'A Site Boxes', 'A竖箱|A箱子|A Boxes', 874,716],
        ['graveyard', '墓地', 'Graveyard', '坟场|墓园', 924,715, 907,675],
        ['pit', '大坑', 'Pit', 'A大坑|Big Pit', 940,813, 916,862],
        ['mini-pit', '小坑', 'Mini Pit', 'A小坑|Small Pit', 870,833, 878,869],
        ['cart', '草车', 'Hay Cart', '草垛|Hay Bale|Hay', 838,800, 857,788],
        ['a-short', 'A1', 'A Short', '短道|A小|A一|Short', 719,742, 766,773, 811,778],
        ['boiler', '马棚', 'Boiler', '锅炉房|侧道楼梯|Boiler Room', 716,795, 685,810],
        ['apps', 'A二楼', 'Apartments', '二楼|A2|公寓|A公寓|Apps|A Apps|Balcony', 761,856, 811,855, 836,837, 697,848],
        ['vip', 'VIP', 'Bedroom', '卧室|VIP房|A二楼房间', 639,804, 658,837],
        ['long', '链接', 'A Long', 'A链接|长道|A大|连接|Long', 718,641, 726,567, 773,558],
        ['arch', '拱门', 'Arch', '拱门位|Arch Side|Arches', 794,513, 781,440, 766,334, 770,265],
        ['library', '书房', 'Library', '图书馆|书店', 945,558, 916,505],
        ['moto', '摩托', 'Moto', '摩托车|Scooter', 895,606, 850,565],
        ['mid', '中路', 'Middle', '中路展开|中路T字', 691,690, 601,673, 546,672, 716,683],
        ['bottom-mid', '匪口', 'Bottom Mid', '中路匪口|中路近点|FAZE', 452,596, 446,670, 375,624, 307,652, 242,685, 519,677],
        ['second-mid', '侧道', 'Second Mid', '二中路|二道|Alt Mid|2nd Mid', 227,838, 286,820, 373,815, 454,810, 537,805, 595,773, 604,837],
        ['underpass', '下水道', 'Underpass', '下水|暗道', 481,741],
        ['t-apps', '匪二楼', 'T Apartments', '二楼匪家|T Apps|Bridge', 341,735, 429,764, 356,849, 397,881, 509,890, 566,926, 637,918],
        ['banana', '香蕉道', 'Banana', '香蕉|B道|香蕉道中段|中段|树位|原木|Logs', 448,520, 457,567, 471,467, 475,437, 528,376, 565,394],
        ['car', '石板', 'Car', '香蕉道石板|沙袋|香蕉道沙袋|Sandbags|Top Banana', 512,419, 542,356, 604,385],
        ['b-site', 'B包点', 'B Site', 'B默认|水池|喷泉|Fountain', 505,214, 501,247, 540,197, 564,257, 570,311],
        ['oranges', '一二箱', 'Oranges', '一箱|二箱|B箱子|First Oranges|Second Oranges', 505,282, 526,270],
        ['new-box', '三箱', 'New Box', '三箱水池|B死点|B后点|Back B', 456,226, 437,273],
        ['coffins', '棺材', 'Coffins', '棺材位|Coffin', 519,138, 464,153],
        ['construction', '教堂', 'Construction', '工地|教堂口|Church|Ruins', 552,92, 619,119, 657,142, 633,86],
        ['ct-cross', '警家过点', 'CT Cross', 'CT口|CT Entrance', 624,233, 699,212, 772,204],
        ['flower', '花坛', 'Flower Pots', '花盆|花台|Boost', 605,283],
      ],
    },
    dust2: {
      projection: [-2476, 3239, 4.4],
      main: [
        ['t-spawn', '匪家', 'T Spawn', '', 244,905, 314,928, 404,922, 478,919, 535,945, 611,919],
        ['ct-spawn', '警家', 'CT Spawn', '警家过点', 576,218, 628,208, 501,247, 535,177],
        ['a-site', 'A包点', 'A Site', 'A平台|A默认|A Plat|A Platform', 786,171, 829,169, 810,114, 745,145, 855,92],
        ['a-goose', '鹅位', 'Goose', '大鹅|A后点|A死点', 901,59, 900,122],
        ['a-ramp', 'A斜坡', 'A Ramp', 'A坡|A大斜坡|Ramp', 884,174, 853,227],
        ['a-car', 'A车', 'A Car', 'A大车|A车位|Car', 936,270],
        ['a-long', 'A大', 'A Long', 'A大道|A大拐角|Long A|Long|Corner', 856,279, 884,348, 871,412, 865,496, 834,452, 796,530],
        ['pit', '大坑', 'Pit', 'A坑|A大坑|Pit Platform', 900,608, 879,665, 949,610],
        ['side-pit', '小坑', 'Side Pit', 'A小坑|小道坑|Pit Side', 802,616, 799,676, 751,567],
        ['blue', '蓝箱', 'Blue', '蓝车|蓝箱子|Blue Box', 754,488, 929,499],
        ['a-doors', 'A门', 'Long Doors', 'A大门|A门内|A Doors|Double Doors', 711,548, 714,593, 712,654],
        ['outside-long', 'A门外', 'Outside Long', 'A大外|A大门外|Long Outside', 694,739, 635,759, 619,840, 697,798],
        ['a-short', 'A小', 'A Short', 'A小道|Short A|Short|Catwalk|猫道', 648,229, 640,286, 649,359, 639,407, 563,409, 523,469, 513,542],
        ['short-boost', '头皮位', 'Short Boost', 'A下头皮位|A小狙位|A小瀑布|狙位|Short Ledge', 693,187, 685,250],
        ['under-a', 'A下', 'Under A', '警家斜坡|CT Ramp|A下路', 713,243, 790,241],
        ['mid', '中路', 'Middle', '中路斜坡', 476,392, 459,435, 470,495, 473,551],
        ['xbox', 'X箱', 'Xbox', '中路箱子|中箱|X Box', 491,416],
        ['top-mid', '中路远点', 'Top Mid', '中路上段', 470,613, 517,653, 580,648, 426,645],
        ['suicide', '暗道', 'Suicide', '自杀位|匪家暗道|Suicide Alley', 462,716, 461,800, 517,850],
        ['mid-doors', '中门', 'Mid Doors', '中路双门|Middle Doors', 461,319, 466,361, 481,345],
        ['ct-mid', '沙地', 'CT Mid', '中路沙地|中门外|沙地左侧|Mid to B', 428,250, 382,226, 323,204, 463,198],
        ['b-site', 'B包点', 'B Site', 'B平台|B默认|B Plat|B Platform', 195,123, 239,153, 197,202, 220,249, 138,234],
        ['b-window', '狗洞', 'B Window', 'B狗洞|B窗户|Window', 256,120, 273,130],
        ['b-doors', 'B门', 'B Doors', 'B双门|B大门', 270,223, 278,252],
        ['b-back', 'B后点', 'Back Plat', 'B大箱|大箱|B狙位|Big Box|B Back', 132,175, 112,103, 103,48],
        ['b-car', 'B车', 'B Car', '白车|B车位|车位', 204,312, 191,344],
        ['b-close', 'B近点', 'Close B', 'B通近点|近点|B通口|Close Left', 87,291, 128,307, 122,354],
        ['tunnels', 'B通', 'Upper Tunnels', 'B洞|B2层|B二层|隧道|Upper Tuns|B Tunnels', 114,452, 177,457, 237,470, 186,537],
        ['tunnel-stairs', '旋转楼梯', 'Tunnel Stairs', 'B通楼梯|旋梯|Spiral', 294,465],
        ['lower-tunnels', 'B1层', 'Lower Tunnels', 'B一层|下层通道|Lower Tuns|Lowers', 328,409, 387,414, 422,416],
        ['outside-tunnels', 'B外', 'Outside Tunnels', 'B洞外|B通外|T Ramp', 145,600, 193,657, 133,714, 223,715, 131,790, 112,888, 202,842],
      ],
      stacked: [[570,152,680,269,0,'ct-spawn']],
    },
    ancient: {
      projection: [-2953, 2164, 5],
      main: [
        ['t-spawn', '匪家', 'T Spawn', '', 469,878, 529,884, 489,824, 527,913],
        ['ct-spawn', '警家', 'CT Spawn', '', 476,114, 552,110, 511,162, 485,211, 556,197],
        ['a-ct', 'A警家', 'A CT', 'A包警家|A CT Entrance', 368,231, 367,270, 427,213],
        ['a-site', 'A包点', 'A Site', 'A默认|默认包|Default', 284,255, 336,250, 331,288, 295,294, 256,289],
        ['temple', '神庙', 'Temple', '神殿|庙|大庙', 312,154, 313,197, 397,153],
        ['a-big-box', '大箱', 'Big Box', '竖箱|A大箱|A后点|A Back', 218,220, 181,219, 224,275],
        ['boost', '双架位', 'Boost', 'A双架|A Boost', 218,335],
        ['a-main', 'A厅', 'A Main', 'A大|A厅入口|A主道|Main', 175,310, 176,352, 185,425, 160,477, 230,455, 228,519],
        ['a-outside', 'A厅外', 'Outside A', 'A外|A大外|Outside A Main', 220,592, 207,625, 273,671, 301,722, 371,747, 444,773],
        ['donut', '甜甜圈', 'Donut', '小黑屋A|甜圈|Doughnut', 319,351, 317,400, 312,451, 344,479, 293,479, 388,470, 429,469],
        ['mid', '中路', 'Middle', '中路外场', 483,466, 496,513, 451,562, 502,591, 445,599],
        ['elbow', '匪口', 'Elbow', '中路匪口|T Mid|Bottom Mid', 374,594, 356,646, 349,701],
        ['red-room', 'VIP', 'Red Room', '红房|红屋|中路VIP|Top Mid|Sniper Nest', 485,271, 483,328, 485,381, 488,408],
        ['pit', '大坑', 'Pit', '中路凹槽|凹槽|中路右侧|Cubby', 552,471, 530,482],
        ['ct-lane', '底线', 'CT Lane', '警家底线|CT通道|CT Rotation', 553,272, 590,285, 648,258, 711,255, 772,260, 824,257],
        ['b-site', 'B包点', 'B Site', 'B默认|B Default|FAZE', 753,436, 735,407, 784,411, 790,441, 761,461],
        ['b-back', 'B死点', 'Back Site B', 'B后点|死点|Back B', 726,482, 786,475],
        ['b-short-ct', '一道', 'Short Alley', 'B一道|B回防一道|First Lane|B Short Alley', 726,342, 724,293, 773,367],
        ['b-long-ct', '二道', 'Long Alley', 'B二道|B回防二道|Second Lane|B Long Alley', 838,369, 835,313, 853,268],
        ['cave', '黑屋', 'Cave', '黑屋口|B黑屋|山洞|洞穴|小黑屋|B Cave|Caves', 694,393, 682,428, 676,465, 715,390, 677,503],
        ['jaguar', '宝蓝', 'Jaguar', '黑屋近点|西瓜|Jag', 698,504, 669,535, 626,538],
        ['b-short', 'B小', 'B Short', 'B小道|黑屋外|Cave Entrance|B Lane', 628,588, 569,586, 675,598, 711,596],
        ['b-long', 'B长', 'B Long', 'B大|B长凹槽|B凹槽|Lane', 727,559, 748,587, 786,581],
        ['b-ramp', 'B坡', 'B Ramp', 'B斜坡|B坡道|Ramp', 839,446, 840,487, 840,546, 846,586],
        ['b-doors', 'B门', 'B Doors', 'B大门|B门口|B Double Doors', 804,628, 811,697, 839,679],
        ['ruins', '遗迹', 'Ruins', 'B门外|B外|B遗迹|Outside B', 746,738, 705,783, 715,845, 635,800, 566,800],
      ],
    },
    cache: {
      projection: [-2000, 3250, 5.5],
      main: [
        ['t-spawn', '匪家', 'T Spawn', '', 914,548, 899,638, 816,587, 800,658],
        ['ct-spawn', '警家', 'CT Spawn', '', 88,444, 92,536, 108,594, 172,554],
        ['a-site', 'A包点', 'A Site', 'A红箱|A默认|Default', 308,250, 343,255, 310,300, 348,304, 300,192],
        ['nbk', 'NBK位', 'NBK', 'A死点|A后点|A Back', 373,200, 344,194],
        ['forklift', '叉车', 'Forklift', '叉车过点|Fork', 400,343, 371,311, 422,310],
        ['a-balcony', 'A二楼', 'A Balcony', 'A2楼|A2|A Heaven|Rafters', 414,223, 435,201, 510,198],
        ['a-main', 'A厅', 'A Main', 'A厅入口|A大厅|A厅深处|A Main Entrance', 475,275, 485,337, 483,401, 489,447, 482,230],
        ['squeaky', '蓝门', 'Squeaky', 'A蓝门|蓝门房|Squeaky Door', 556,257, 578,323, 572,379],
        ['a-car', '白车', 'Car', 'A车|A白车|A Car', 189,401, 259,355, 196,476, 214,352],
        ['a-short', 'A小', 'A Short', 'A小后点|A连接|Highway', 334,396, 331,446, 334,356],
        ['coils', '线圈', 'Coils', '线圈位|A小线圈|Spools', 334,508],
        ['mid', '中路', 'Middle', '中路外场|中路凹槽', 379,554, 440,548, 497,555, 463,491, 507,498],
        ['boost', '山上', 'Boost', '中路山上|山上位|Mid Boost', 531,493, 519,467],
        ['boost-bottom', '山下', 'Under Boost', '山下位|Below Boost', 509,498],
        ['t-mid', '爆弹位', 'T Mid', '中路外|中路匪口|T Entrance', 587,491, 651,454, 727,478, 740,563, 614,548, 551,590, 650,602],
        ['z', 'VIP', 'Z Connector', 'Z字|Z房|Z|中路链接', 279,592, 259,560, 320,594],
        ['sandbags', '沙袋', 'Sandbags', '中路沙袋', 362,608, 410,599],
        ['vents', '管道', 'Vents', '通风管道|通风口|Vent', 462,617],
        ['checkers', '管房', 'Checkers', '管房近点|棋盘房|Checker Room', 421,659, 371,650, 310,655],
        ['b-site', 'B包点', 'B Site', 'B默认|B平台|B Default', 336,816, 308,797, 376,793, 333,859],
        ['b-headshot', '头皮位', 'Headshot', 'B头皮位|Headshot Box', 298,817],
        ['b-box', '一箱', 'First Box', 'B一箱|Box One', 366,845],
        ['b-back', '死点', 'Back Site B', 'B死点|B底角|Back B', 397,845],
        ['b-heaven', 'B二楼', 'B Heaven', 'B2|B2楼|二楼|天堂|Heaven', 292,721, 273,721],
        ['b-hell', 'B一楼', 'B Hell', 'B1|二楼下|Hell', 277,756],
        ['b-main', 'B厅', 'B Main', 'B大厅|B厅默认|白狙位|B Main Entrance', 414,693, 440,740, 472,784, 387,730, 465,833, 528,843],
        ['b-link', 'B链', 'B Connector', 'B链接|B连接|B链深处|B Halls', 545,749, 588,717, 539,658, 685,741, 768,746],
        ['b-ct', 'B回防', 'B CT', '警家回防|B警家|CT Halls', 198,614, 210,674, 205,740, 252,650],
      ],
      stacked: [[247,673,320,741,1730,'b-hell'], [475,442,540,502,1740,'boost-bottom']],
    },
    anubis: {
      projection: [-2796, 3328, 5.22],
      main: [
        ['t-spawn', '匪家', 'T Spawn', '', 428,914, 518,934, 572,924, 618,902, 364,859],
        ['ct-spawn', '警家', 'CT Spawn', '', 391,244, 459,231, 482,190, 392,184],
        ['ruins', '遗迹', 'Ruins', 'B外遗迹|匪家遗迹|Outside B', 319,788, 355,747, 308,688, 404,726],
        ['b-main', 'B外场', 'B Main', 'B外|B门外|B大厅|Main B', 223,636, 301,650, 201,581, 311,624],
        ['b-doors', 'B门', 'B Doors', 'B门口|B大门|B门展开|B Entrance', 227,581, 260,542, 267,582],
        ['b-site', 'B包点', 'B Site', 'B默认|B柱子|B Default|B Pillar', 317,506, 346,509, 309,474, 275,498, 305,557],
        ['b-platform', 'B台上', 'B Platform', 'B台|台上|B平台|B Plat', 398,511, 400,461, 380,535],
        ['b-ct', 'B警家', 'B CT', '警家烟位|B CT Entrance', 298,433, 297,363, 303,297, 348,260],
        ['b-connector', 'B链接', 'B Connector', 'B连接|B Link|B Con', 357,424, 412,428, 468,422],
        ['palace', '宫殿', 'Palace', 'B宫殿|后花园|B Palace', 394,322, 354,350],
        ['dark', '黑屋', 'Dark', '黑屋口|小黑屋|水下黑屋|B Dark|E Box', 359,571, 399,594, 433,613],
        ['canal', '水下', 'Canal', '水道|运河|水路|黑屋外|Canals|Water', 468,612, 554,601, 620,596, 689,587, 716,545, 712,481],
        ['stairs', '楼梯', 'Stairs', '台阶|水下楼梯|Water Stairs', 687,653, 720,704],
        ['bridge', '中桥', 'Bridge', '水上', 516,597, 514,646],
        ['mid', '中路', 'Middle', '中门外|中路外侧', 516,544, 536,552, 578,397, 584,465, 594,342],
        ['gap', '缺口', 'Gap', '中路缺口|Mid Drop', 590,547],
        ['double-doors', '双扇门', 'Double Doors', '中门|双开门|Mid Doors', 580,506],
        ['vip', 'VIP', 'Window', '中路VIP|中路窗口|Mid Window', 523,483, 528,503],
        ['t-mid', '中路外', 'T Mid', '中路匪口|Street', 477,695, 539,688, 601,748, 642,797, 651,850],
        ['a-site', 'A包点', 'A Site', 'A默认|A包|A Default|Fountain', 744,260, 782,277, 802,215, 775,314, 758,358],
        ['a-pillar', 'A柱子', 'A Pillar', '回防柱子|柱子|Back A', 862,296, 843,334],
        ['a-heaven', '天堂', 'Heaven', 'A天堂|A二楼|A Heaven', 722,223, 691,256, 647,262],
        ['a-connector', 'A链接', 'A Connector', 'A连接|A链接外侧|A链接缺口|A Link|A Con', 643,384, 700,358, 725,387, 710,310],
        ['a-main', 'A厅', 'A Main', 'A大|A大厅|A厅口|A厅凹槽|Main A', 853,367, 851,415, 812,466, 775,471],
        ['a-outside', 'A厅外', 'Outside A', 'A外|A厅水下|A Main Outside', 733,469, 776,506, 803,564, 798,638],
        ['a-boat', '船位', 'Boat', '船|匪家平台|A外平台|Boats', 776,706, 671,743],
        ['ct-back', '警家后场', 'Back CT', '回防后路|CT Back', 449,113, 526,74, 589,91, 588,165, 597,246, 499,287, 504,362],
      ],
      stacked: [[490,575,535,620,-20,'canal']],
    },
    nuke: {
      projection: [-3453, 2887, 7, -495],
      main: [
        ['t-spawn', '匪家', 'T Spawn', '', 105,547, 174,554, 241,570],
        ['ct-spawn', '警家', 'CT Spawn', '', 802,471, 877,474, 949,484, 968,539],
        ['t-outside', '匪外', 'T Outside', '匪家外场|匪红箱|T Red', 307,578, 367,562, 403,595],
        ['silo', '油罐', 'Silo', '大仓顶|大罐|大油罐|Marshmallow', 500,648, 463,675],
        ['yard', '外场', 'Yard', '正门外|外场过点|Outside|Outside Yard', 528,690, 594,691, 644,682, 660,593, 700,592, 662,746, 491,711],
        ['red', '红箱', 'Red Container', '外场红箱|红集装箱|Red', 580,730],
        ['garage', '大仓', 'Garage', '车库|大仓库|仓库|Big Garage', 714,676, 752,711, 776,668],
        ['secret', 'K1入口', 'Secret', 'K1|外场楼梯|Secret Stairs', 687,729, 698,758],
        ['ct-red', '警红箱', 'CT Red', '警外|CT外场|CT Outside', 741,544, 743,478],
        ['hell', '三楼下', 'Hell', '天堂下|三楼梯子|Ladder', 660,511, 692,511],
        ['heaven', '三楼', 'Heaven', '天堂|A三楼|A Heaven', 662,472, 613,464],
        ['main', '正门', 'Main', '外场正门|A正门|Mini|Mini Garage', 584,641, 607,657],
        ['lobby', '匪厅', 'Lobby', '黄房外|大堂|T Lobby', 446,542, 486,541, 507,568],
        ['trophy', '奖杯室', 'Trophy', '奖杯房|Trophy Room', 476,481, 514,474],
        ['radio', '电台', 'Radio', '无线电|广播室|Radio Room', 519,427],
        ['ramp', '铁板', 'Ramp', '斜坡|铁板房|Ramp Room|B Ramp', 557,420, 590,413, 553,337, 584,306, 619,354],
        ['locker', '更衣室', 'Lockers', '铁板回防|铁板侧门', 651,420],
        ['hut', '黄房', 'Hut', '黄房顶|黄房上下|Yellow Hut', 544,558, 549,574],
        ['squeaky', '铁门', 'Squeaky', '小门|匪厅门|Squeaky Door', 497,599, 530,597],
        ['vents', '管道口', 'Vent Entrance', '通风入口|铁门管道|上层管道', 554,610],
        ['a-site', 'A包点', 'A Site', '上层包点|内场|上层|A默认|Upper|Upper Site', 587,513, 577,542, 609,537, 548,491, 599,584, 623,560],
      ],
      lower: [
        ['lower-ramp', '铁板下', 'Lower Ramp', '斜坡下|B坡下', 582,388, 580,427, 611,418],
        ['b-site', 'B包点', 'B Site', '下层包点|下层|B默认|Lower|Lower Site', 580,513, 561,544, 610,540, 581,580, 594,478, 550,476],
        ['control', '控制室', 'Control', 'B控制室|观察室|Control Room|B Heaven', 668,480, 677,506],
        ['double-doors', '双开门', 'Double Doors', '双扇门|B双门|Decon Doors', 642,554, 661,547],
        ['single-door', '单开门', 'Single Door', 'B单门|消毒间|Decon', 599,615, 592,639],
        ['lower-vents', '通风管道', 'Vents', '管道|通风口|Vent', 516,637, 547,642, 555,615],
        ['tunnels', '地下通道', 'Tunnels', 'K1通道|B通道|Lower Tunnels', 650,603, 648,646, 669,685, 680,550],
        ['lower-secret', 'K1下', 'Lower Secret', 'K1楼梯|K1底部|Secret Bottom', 709,718, 705,752, 715,686],
      ],
    },
    vertigo: {
      projection: [-3168, 1762, 4, 11700],
      main: [
        ['ct-spawn', '警家', 'CT Spawn', '', 573,223, 526,281, 609,280],
        ['b-site', 'B包点', 'B Site', 'B默认|B平台|Default B', 225,239, 201,264, 253,222, 219,316],
        ['b-back', 'B后点', 'Back B', 'B后场|B后路|Back Site B', 158,179, 152,242, 299,185, 355,184],
        ['b-generator', '发电机', 'Generator', 'B发电机|B油箱|Gen', 325,249, 329,288],
        ['b-stairs', 'B楼梯', 'B Stairs', 'B梯|B楼梯上|B坡|Stairs', 169,335, 191,391, 185,444],
        ['b-link', 'B链接', 'B Connector', 'B连接|B警家|B Link|CT Boost', 403,241, 451,202, 498,228],
        ['mid', '中路', 'Middle', '', 352,365, 432,387, 493,384, 553,371],
        ['mid-box', '中路沙袋', 'Mid Sandbags', '中路箱子|中路沙袋位', 425,325, 453,343],
        ['t-mid', '匪口', 'T Mid', '中路匪口|Bottom Mid', 328,448, 396,474, 448,495, 395,545, 294,567],
        ['ladder', '梯子房', 'Ladder Room', '梯子|爬梯|Ladder', 459,619, 418,600],
        ['t-bridge', '匪桥', 'T Bridge', '匪家楼梯上|Bridge', 330,622, 245,624, 177,625, 169,710, 186,797, 271,809, 344,798, 342,709],
        ['elevators', '电梯', 'Elevators', '电梯房|A警家|Elevator|Lifts', 643,395, 704,399, 758,416, 614,345],
        ['a-link', 'A链接', 'A Connector', 'A连接|A Link|Connector', 536,436, 554,499, 617,491, 647,496],
        ['a-site', 'A包点', 'A Site', 'A平台|A默认|Default A', 698,593, 750,594, 695,551, 734,552],
        ['a-back', 'A后点', 'Back A', 'A后场|A后路|Back Site A', 759,478, 786,510, 803,574],
        ['a-short', 'A小', 'A Short', 'A小道|脚手架|黄布|Scaffolding|Short|Yellow', 526,613, 524,681, 528,740, 578,595, 629,605],
        ['a-ramp', 'A坡', 'A Ramp', 'A大坡|A斜坡|斜坡|Ramp', 686,690, 729,645, 714,741, 629,754, 597,711, 592,666],
        ['sandbags', 'A沙袋', 'Sandbags', '沙袋|A坡沙袋', 783,647, 784,695],
        ['crane', '吊车', 'Crane', '吊塔|起重机|A吊车|A Crane', 748,781, 661,798, 569,792, 795,757],
      ],
      lower: [
        ['t-spawn', '匪家', 'T Spawn', '', 359,754, 420,740, 441,815, 344,804, 250,791, 200,708],
        ['t-stairs', '匪家楼梯', 'T Stairs', '匪梯|匪家梯子|Lower Stairs', 271,742, 260,672, 238,621],
        ['b-lower', 'B楼梯下', 'Lower B Stairs', 'B梯下|B坡下|Bottom B Stairs', 183,431, 197,485, 226,412, 182,363],
        ['b-hall', 'B通', 'B Halls', 'B通道|B厅|B Lower', 304,448, 319,512, 296,572, 222,575, 339,575],
        ['lower-ladder', '梯子下', 'Lower Ladder', '梯子房下|下层梯子|Lower Ladder Room', 454,610, 445,539, 405,631, 410,567],
        ['lower-mid', '下层通道', 'Lower Mid', '下层|地下通道|Lower Halls', 407,439, 439,482, 488,458, 569,502, 569,456, 628,471],
        ['lower-ramp', 'A坡下', 'Lower A Ramp', 'A斜坡下|A大下|Bottom Ramp', 581,583, 601,643, 597,726, 540,664, 663,728],
      ],
    },
    train: {
      projection: [-2308, 2078, 4.082077, -50],
      // Both radar images show the yards. Only the passages on the west
      // side change between floors.
      both: [
        ['t-spawn', '匪家', 'T Spawn', '', 88,172, 151,199, 216,175, 273,180],
        ['ct-spawn', '警家', 'CT Spawn', '', 911,542, 962,563, 981,624, 851,547],
        ['t-alley', '匪家长道', 'T Alley', '匪家外|T Street|Alley', 356,168, 421,179, 478,103, 537,129, 600,181],
        ['pigeons', '鸽子房', 'Pigeons', '绿通外|Outside Ivy|Ivy Alley', 641,123, 715,128, 783,116, 845,130],
        ['ivy', '绿通', 'Ivy', '绿色通道|长廊|Ivy Hall', 828,197, 828,263, 840,329, 813,383],
        ['a-site', 'A包点', 'A Site', '外场包点|A默认|A Default', 644,525, 691,534, 613,560, 630,490, 711,565],
        ['a-yellow', '黄车', 'Yellow Train', 'A黄车|Yellow', 675,389, 716,393, 694,353],
        ['a-red', '红车', 'Red Train', 'A红车|Red', 507,458, 568,437],
        ['a-yard', '外场', 'Outer Yard', 'A外场|A Yard|Outside', 493,381, 573,371, 612,442, 704,453, 555,501, 542,558, 725,498],
        ['a-back', 'A后场', 'Back A', '外场后点|六道底|Back Lanes|Old Bomb', 779,429, 776,504, 794,550, 894,385, 941,433],
        ['connector', '连接', 'Connector', '链接|连接器|警中|Z|Z Connector', 628,606, 633,668, 708,678],
        ['ct-stairs', '警家楼梯', 'CT Stairs', 'B警家|回防梯|CT Rotation', 980,681, 978,736, 937,768],
        ['b-site', 'B包点', 'B Site', '内场包点|B黄车|B默认|B Default', 556,826, 504,830, 602,834, 556,793],
        ['b-blue', '蓝车', 'Blue Train', 'B蓝车|Blue', 508,764, 583,756],
        ['b-red', '油罐车', 'Oil Train', 'B红车|Oil', 702,762, 750,760, 684,728],
        ['b-orange', '橙车', 'Orange Train', 'B橙车|Orange', 592,887, 656,889],
        ['b-yard', '内场', 'Inner Yard', 'B内场|B Yard|Inside', 473,804, 535,865, 652,828, 718,851, 765,804, 764,913, 816,849],
        ['b-back', 'B后场', 'Back B', '内场底线|警家后场|Back Lanes B', 871,734, 891,838, 949,867, 872,931, 988,931],
        ['b-ramp', 'B坡', 'B Ramp', '内场斜坡|B斜坡|Lower Ramp', 323,699, 379,725, 441,731, 481,726],
        ['upper-b', 'B二楼', 'B Upper', '高台|内场二楼|B高台|Upper B|B Platform', 322,778, 317,867, 366,933, 448,929, 513,913, 658,943],
      ],
      main: [
        ['t-stairs', '匪家楼梯', 'T Stairs', '匪楼|匪梯|T Steps', 334,248, 336,315, 397,296],
        ['b-halls', '匪二楼', 'B Halls', '棕厅|二楼|Brown Halls|Halls', 331,382, 330,461, 330,536, 331,597, 412,452, 410,534],
        ['ladder', '梯子房', 'Ladder Room', '梯子|爬梯|Ladder|Popdog', 411,591, 374,558],
        ['showers', '浴室', 'Showers', '澡堂|淋浴间', 277,598, 269,647, 364,648],
      ],
      lower: [
        ['a-main', 'A厅', 'A Main', '外场入口|匪口|A大|Main', 390,293, 394,360, 394,413, 449,406],
        ['lower-ladder', '梯子下', 'Lower Ladder', '梯子房下|下层梯子|Lower Popdog', 392,592, 445,600, 366,596],
        ['b-entry', 'B厅入口', 'B Entrance', 'B厅|内场入口|Lower Halls B', 277,607, 322,653, 405,646],
      ],
    },
    overpass: {
      projection: [-4831, 1781, 5.2],
      main: [
        ['t-spawn', '匪家', 'T Spawn', '', 636,976, 690,926, 748,877, 809,830],
        ['ct-spawn', '警家', 'CT Spawn', '警家后场', 464,63, 520,112, 582,112],
        ['a-site', 'A包点', 'A Site', 'A默认|A大包|Default A', 474,189, 520,191, 491,228, 554,214],
        ['truck', '卡车', 'Truck', 'A车|A卡车|A Truck', 431,209, 458,218],
        ['bank', '银行', 'Bank', '银行口|Bank Stairs', 411,58, 445,110],
        ['dumpster', '垃圾桶', 'Dumpster', '垃圾箱|垃圾车|Bins', 565,150],
        ['long', 'A大', 'A Long', 'A大路|Long A|Long', 241,771, 211,682, 202,595, 202,518, 207,415, 274,383, 314,314, 345,246, 382,185],
        ['tree', '树位', 'Tree', '大树|A大树|Long Tree', 246,436, 264,474],
        ['toilets', '厕所', 'Bathrooms', '洗手间|公厕|WC|Toilets|Restrooms', 277,499, 337,522, 414,520, 449,472, 449,403, 430,368],
        ['a-short', 'A小', 'A Short', '厕所外|A小道|Short A|A Ramp', 427,310, 480,346, 492,401, 502,488, 444,259],
        ['mid', '中路', 'Middle', '公园|Park', 417,582, 484,556, 387,625],
        ['party', '气球', 'Party', '派对|气球位|Balloons', 348,620, 340,555],
        ['fountain', '喷泉', 'Fountain', '喷泉广场|中路喷泉', 449,718, 375,734, 513,716, 303,761],
        ['playground', '游乐场', 'Playground', '儿童乐园|滑梯|Play', 410,844, 471,838, 376,896, 558,820],
        ['t-stairs', '匪家楼梯', 'T Stairs', '匪家通道|楼梯|Tunnels|T Ramp', 638,806, 636,753, 698,753, 775,756, 828,758],
        ['connector', '下水道', 'Connector', '连接|链接|下水|Con|Stairs', 574,552, 559,603, 575,679, 604,714],
        ['heaven', '天堂', 'Heaven', 'B二楼|B天堂|B Heaven', 580,253, 547,236],
        ['water', '水下', 'Water', '工地水下|水池|Water Pit|Pit', 555,305, 570,385, 563,445],
        ['b-short', 'B小', 'B Short', 'B小道|工地|沙袋|Short B|Construction|Sandbags', 622,467, 664,478, 604,408, 663,390],
        ['pipe', '短管', 'Short Pipe', '小水管|B小管|Short Tunnel|Pipe', 621,529, 686,530],
        ['canal', '匪水', 'Canal', '水道|B外|B水下|Canals', 802,652, 874,606, 853,534, 833,701, 899,721],
        ['monster', '长管', 'Monster', 'B大|怪兽|大水管|Monster Tunnel|B Long', 832,475, 822,414, 814,354, 849,302],
        ['b-site', 'B包点', 'B Site', 'B默认|B包内|B Default', 696,328, 734,302, 703,362, 669,294],
        ['pillar', '柱子', 'Pillar', 'B柱子|B柱|B Pillar', 752,335, 760,374],
        ['barrels', '油桶', 'Barrels', '木桶|油桶位|Toxic', 770,276],
        ['bridge', '桥上', 'Bridge', 'B桥|木桥|Graffiti|涂鸦', 621,335, 619,272],
      ],
    },
  };

  const shared = {
    'a-site': ['A包', 'A点', 'A区', 'A包区', 'A Site', 'ASite', 'Bombsite A', 'Site A'],
    'b-site': ['B包', 'B点', 'B区', 'B包区', 'B Site', 'BSite', 'Bombsite B', 'Site B'],
    't-spawn': ['匪家出生点', '匪复活点', '匪出生点', 'T家', 'T出生点', 'T Start', 'TSpawn'],
    'ct-spawn': ['警家出生点', '警复活点', '警出生点', 'CT家', 'CT出生点', 'CT Start', 'CTSpawn'],
    mid: ['中场', 'Mid', '中区'],
  };

  // Each 64px bucket only checks nearby anchors. Limit extrapolation into
  // voids/outside the radar, including elevated grenade explosions.
  const radius = 74;
  const empty = Object.freeze([]);
  function grid(rows, areas) {
    const cells = Array.from({length: 256}, () => []);
    for (const [id, zh, en, words, ...coords] of rows) {
      const aliases = [...new Set([...words.split('|'), ...(shared[id] || [])])].filter(word => word && word !== zh && word !== en);
      if (!areas.has(id)) areas.set(id, Object.freeze({id, zh, en, aliases: Object.freeze(aliases)}));
      for (let k = 0; k < coords.length; k += 2) {
        const x = coords[k], y = coords[k+1], point = {x, y, area: areas.get(id)};
        for (let j = Math.max(0, (y - radius) >> 6); j <= Math.min(15, (y + radius) >> 6); j++) {
          for (let i = Math.max(0, (x - radius) >> 6); i <= Math.min(15, (x + radius) >> 6); i++) {
            cells[j * 16 + i].push(point);
          }
        }
      }
    }
    return cells;
  }

  function nearest(cells, x, y) {
    let min = radius * radius, found = null;
    for (const point of cells[(y >> 6) * 16 + (x >> 6)]) {
      const dx = point.x - x, dy = point.y - y, d = dx * dx + dy * dy;
      if (d < min) {
        min = d;
        found = point.area;
      }
    }
    return found;
  }

  const built = new Map();
  function lookup(name) {
    if (built.has(name)) return built.get(name);
    if (typeof name !== 'string') return null;
    let key = name.trim().toLowerCase().replace(/^de_/, '');
    if (key === 'dust ii' || key === 'dust 2') key = 'dust2';
    if (!Object.hasOwn(maps, key)) return null;
    if (!built.has(key)) {
      const {projection, main, lower, both = [], stacked = []} = maps[key];
      const areas = new Map();
      const upperGrid = grid([...both, ...main], areas);
      const lowerGrid = lower ? grid([...both, ...lower], areas) : null;
      built.set(key, {projection, upperGrid, lowerGrid, stacked, areas, list: Object.freeze([...areas.values()])});
    }
    const data = built.get(key);
    built.set('de_' + key, data);
    return data;
  }

  function list(name) {
    return lookup(name)?.list || empty;
  }

  function locate(name, x, y, z) {
    const data = lookup(name);
    if (!data || !Number.isFinite(x) || !Number.isFinite(y)) return null;
    const [left, top, scale, split] = data.projection;
    const u = (x - left) / scale, v = (top - y) / scale;
    if (u < 0 || v < 0 || u >= 1024 || v >= 1024) return null;
    if (data.lowerGrid && !Number.isFinite(z)) {
      const upper = nearest(data.upperGrid, u, v), lower = nearest(data.lowerGrid, u, v);
      return upper && lower && upper !== lower ? null : upper || lower;
    }
    for (const [x1,y1,x2,y2,maxZ,id] of data.stacked) {
      if (u >= x1 && u <= x2 && v >= y1 && v <= y2 && Number.isFinite(z) && z < maxZ) return data.areas.get(id);
    }
    return nearest(data.lowerGrid && z < split ? data.lowerGrid : data.upperGrid, u, v);
  }

  return Object.freeze({list, locate});
});
