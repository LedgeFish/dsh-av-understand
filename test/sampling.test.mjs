import test from 'node:test';
import assert from 'node:assert/strict';
import { coarseSamplingForDuration, COARSE_DURATION_TIERS, COARSE_GRID, coarseFloorSecOf } from '../src/sampling.js';
import { parseShareText, extractLastUrl, extractFirstUrl, pickDouyinCover, pickBilibiliCover } from '../src/links.js';

test('S3.4 duration tiers: 10-30 / 15-40 / 24-40 / 35-50 / 40-60 at exact boundaries', () => {
  const cases = [
    [0.5, '<=30s', 10, 30], [30, '<=30s', 10, 30],
    [30.001, '30s-3min', 15, 40], [180, '30s-3min', 15, 40],
    [180.001, '3-10min', 24, 40], [600, '3-10min', 24, 40],
    [600.001, '10-20min', 35, 50], [1200, '10-20min', 35, 50],
    [1200.001, '>20min', 40, 60], [7200, '>20min', 40, 60],
  ];
  for (const [d, tier, min, max] of cases) {
    const s = coarseSamplingForDuration(d, {});
    assert.equal(s.tier, tier, `tier at ${d}s`);
    assert.equal(s.minFrames, min);
    assert.equal(s.maxFrames, max);
    assert.equal(s.maxSheets, 4);
    assert.equal(s.capacity, 60);
    assert.equal(s.capacityConflict, false);
  }
  assert.equal(COARSE_DURATION_TIERS.length, 5);
  assert.deepEqual(COARSE_GRID, { cols: 3, rows: 5, cellsPerSheet: 15 });
});

test('S3.4: integralSeconds is 6 for every tier (no duration stretching); floor config is clamped', () => {
  for (const d of [15, 60, 600, 1200, 7200]) {
    const s = coarseSamplingForDuration(d, {});
    assert.equal(s.integralSeconds, 6);
    assert.equal(s.floorSec, 5);
    assert.equal(s.budget, 2400000);
    assert.equal(s.maxCanvasSide, 1900);
  }
  assert.equal(coarseSamplingForDuration(60, { integralSeconds: 4 }).integralSeconds, 4);
  assert.equal(coarseSamplingForDuration(7200, { integralSeconds: 4 }).integralSeconds, 4, 'no longer stretched');
  assert.equal(coarseFloorSecOf({}), 5);
  assert.equal(coarseFloorSecOf({ coarseFloorSec: 0 }), 0, '0 = off');
  assert.equal(coarseFloorSecOf({ coarseFloorSec: 1 }), 2);
  assert.equal(coarseFloorSecOf({ coarseFloorSec: 99 }), 30);
  assert.equal(coarseFloorSecOf({ coarseFloorSec: -1 }), 2);
});

test('S3.4: maxSheets*15 caps maxFrames and a capacity below minFrames is flagged as a conflict', () => {
  const s2 = coarseSamplingForDuration(500, { maxSheets: 2 });
  assert.equal(s2.tier, '3-10min');
  assert.equal(s2.capacity, 30);
  assert.equal(s2.maxFrames, 30, 'min(tier max 40, capacity 30)');
  assert.equal(s2.capacityConflict, false);

  const low = coarseSamplingForDuration(2000, { maxSheets: 2 });
  assert.equal(low.tier, '>20min');
  assert.equal(low.minFrames, 40);
  assert.equal(low.capacity, 30);
  assert.equal(low.capacityConflict, true);
  assert.equal(low.minSheetsNeeded, 3);
  assert.equal(coarseSamplingForDuration(2000, { maxSheets: 4 }).capacityConflict, false);

  const one = coarseSamplingForDuration(500, { maxSheets: 1 });
  assert.equal(one.capacity, 15);
  assert.equal(one.capacityConflict, true, '15 < minFrames 24');
  assert.equal(one.minSheetsNeeded, 2);
  assert.equal(coarseSamplingForDuration(10, { maxSheets: 1 }).capacityConflict, false, '15 >= minFrames 10');
  assert.equal(coarseSamplingForDuration(10, { maxSheets: 1 }).maxFrames, 15);

  // The old maxFrames/durationTiers knobs no longer change the tier table.
  const ignored = coarseSamplingForDuration(10, { maxFrames: 4, durationTiers: false });
  assert.deepEqual([ignored.minFrames, ignored.maxFrames], [10, 30]);
});

test('share text: Douyin title/tags/url split at the last :/ and last http', () => {
  const a = parseShareText('4.12 V@Y.mq :6pm 02/16 EUy:/ 传奇吃辣王   https://v.douyin.com/uN1x4so0ZuU/ 复制此链接，打开Dou音搜索，直接观看视频！');
  assert.equal(a.platform, 'douyin');
  assert.equal(a.url, 'https://v.douyin.com/uN1x4so0ZuU/');
  assert.equal(a.shareTitle, '传奇吃辣王');
  assert.deepEqual(a.shareTags, []);
  const b = parseShareText('9.48 08/02 b@A.GI :9pm jCU:/ 我的世界：老哥挑战在服务器上一直挖洞，直到被管理员封禁 # 我的世界 # minecraft  https://v.douyin.com/7b5gh3hQNWM/ 复制此链接，打开Dou音搜索，直接观看视频！');
  assert.equal(b.shareTitle, '我的世界：老哥挑战在服务器上一直挖洞，直到被管理员封禁');
  assert.deepEqual(b.shareTags, ['我的世界', 'minecraft']);
  const c = parseShareText('7.99 x@f.BG 10/28 VYm:/ :2pm 最被看不起的伪灵根，到了化神反而最占便宜？ 修仙界最被看不起的灵根，叫伪灵根。 *你是什么灵根？# 修仙 # 知识科普 # 灵根  https://v.douyin.com/DKYGm9BnifI/ 复制此链接，打开Dou音搜索，直接观看视频！');
  assert.match(c.shareTitle, /^最被看不起的伪灵根/);
  assert.deepEqual(c.shareTags, ['修仙', '知识科普', '灵根']);
});

test('share text: all five real Douyin samples drop leading share noise', () => {
  // Verbatim contents of 测试资料/dy链接/*.txt (one entry per source file).
  const cases = [
    {
      name: '吃辣椒比赛',
      raw: '4.12 V@Y.mq :6pm 02/16 EUy:/ 传奇吃辣王   https://v.douyin.com/uN1x4so0ZuU/ 复制此链接，打开Dou音搜索，直接观看视频！',
      title: '传奇吃辣王',
      tags: [],
    },
    {
      name: '我的世界挖坑',
      raw: '9.48 08/02 b@A.GI :9pm jCU:/ 我的世界：老哥挑战在服务器上一直挖洞，直到被管理员封禁 # 我的世界 # minecraft  https://v.douyin.com/7b5gh3hQNWM/ 复制此链接，打开Dou音搜索，直接观看视频！',
      title: '我的世界：老哥挑战在服务器上一直挖洞，直到被管理员封禁',
      tags: ['我的世界', 'minecraft'],
    },
    {
      name: '灵根',
      raw: '7.99 x@f.BG 10/28 VYm:/ :2pm 最被看不起的伪灵根，到了化神反而最占便宜？ 修仙界最被看不起的灵根，叫伪灵根。可到了化神往上，修士们多半都在想办法，把自己的灵根补齐成五种。 *这节课讲灵根：灵根是什么，天根、真灵根、伪灵根差在哪，伪灵根为什么卡在三四层，冲炼虚为什么要五行合一，谁要补的最少。 *你是什么灵根？评论区说说。我是一介散修。# 修仙 # 知识科普 # 灵根 # 伪灵根 # 凡人修仙传  https://v.douyin.com/DKYGm9BnifI/ 复制此链接，打开Dou音搜索，直接观看视频！',
      title: '最被看不起的伪灵根，到了化神反而最占便宜？ 修仙界最被看不起的灵根，叫伪灵根。可到了化神往上，修士们多半都在想办法，把自己的灵根补齐成五种。 *这节课讲灵根：灵根是什么，天根、真灵根、伪灵根差在哪，伪灵根为什么卡在三四层，冲炼虚为什么要五行合一，谁要补的最少。 *你是什么灵根？评论区说说。我是一介散修。',
      tags: ['修仙', '知识科普', '灵根', '伪灵根', '凡人修仙传'],
    },
    {
      name: '超快语速',
      raw: '0.28 02/05 a@n.DH :4pm kpd:/ 跨国奔现第一天# 回国# vlog # 英国留学生 # 美食  https://v.douyin.com/dbhnbIQi2Lg/ 复制此链接，打开Dou音搜索，直接观看视频！',
      title: '跨国奔现第一天',
      tags: ['回国', 'vlog', '英国留学生', '美食'],
    },
    {
      name: '阿斯塔特2超长解析',
      raw: '3.89 02/04 SLw:/ :2pm H@v.fb 万众期待阿斯塔特II第二集：无畏机甲智库登场！# 阿斯塔特II # 战锤40k # 科幻片  https://v.douyin.com/2coTegKpu8M/ 复制此链接，打开Dou音搜索，直接观看视频！',
      title: '万众期待阿斯塔特II第二集：无畏机甲智库登场！',
      tags: ['阿斯塔特II', '战锤40k', '科幻片'],
    },
  ];
  for (const c of cases) {
    const r = parseShareText(c.raw);
    assert.equal(r.platform, 'douyin', c.name);
    assert.equal(r.shareTitle, c.title, c.name);
    assert.deepEqual(r.shareTags, c.tags, c.name);
    // No time marker or random share-code token at the start of the title.
    assert.doesNotMatch(r.shareTitle, /^:\d{1,2}(?:am|pm)\s/i, c.name);
    assert.doesNotMatch(r.shareTitle, /^[A-Za-z0-9]{1,4}@[A-Za-z0-9.-]+\s/, c.name);
    assert.doesNotMatch(r.shareTitle, /H@v\.fb/, c.name);
  }
  assert.equal(parseShareText(cases[4].raw).shareTitle, '万众期待阿斯塔特II第二集：无畏机甲智库登场！');
  assert.equal(parseShareText(cases[4].raw).url, 'https://v.douyin.com/2coTegKpu8M/');
});

test('share text: new-link Douyin samples strip leading dates/codes; pre-:/ dates stay out of the title', () => {
  // Verbatim contents of 测试资料/新链接/dy-*.txt: 阿斯塔特2 / 鸡皮提拟人 fix cases + 坦克打怪 / 鉴别外挂 regressions.
  const cases = [
    {
      name: '阿斯塔特2（修复项）',
      raw: '2.38 q@E.Ul WMW:/ :7pm 03/12 《阿斯塔特2》第二集剧情详解 # 战锤40K # 阿斯塔特 # 阿斯塔特2 # 星际战士 # 战斗  https://v.douyin.com/5iW-J7DvFuI/ 复制此链接，打开Dou音搜索，直接观看视频！',
      url: 'https://v.douyin.com/5iW-J7DvFuI/',
      title: '《阿斯塔特2》第二集剧情详解',
      titlePrefix: '《阿斯塔特2》第二集剧情详解',
      tags: ['战锤40K', '阿斯塔特', '阿斯塔特2', '星际战士', '战斗'],
    },
    {
      name: '鸡皮提拟人（修复项）',
      raw: '2.05 :8pm LJi:/ 10/04 G@v.Fh 这就是异世界吗...太可怕了！ 内容纯属虚构，无不良诱导，谨慎观看# 伪纪录片# 原创幻想生物# 萝莉# 龙娘  https://v.douyin.com/HqhlEPQaMOQ/ 复制此链接，打开Dou音搜索，直接观看视频！',
      url: 'https://v.douyin.com/HqhlEPQaMOQ/',
      title: '这就是异世界吗...太可怕了！ 内容纯属虚构，无不良诱导，谨慎观看',
      titlePrefix: '这就是异世界吗...太可怕了！ 内容纯属',
      tags: ['伪纪录片', '原创幻想生物', '萝莉', '龙娘'],
    },
    {
      name: '坦克打怪（01/10 在 :/ 之前）',
      raw: '1.25 :0pm D@U.YM 01/10 EuS:/ 区区魔种？高炮放平！！ 全片由即梦短剧制作 # 即梦AI创作者成长计划 # 造神计划 # 热武器不相信碳基生物 # 抖音精选APP # AI创作浪潮计划  https://v.douyin.com/KP6aX2csjTU/ 复制此链接，打开Dou音搜索，直接观看视频！',
      url: 'https://v.douyin.com/KP6aX2csjTU/',
      title: '区区魔种？高炮放平！！ 全片由即梦短剧制作',
      titlePrefix: '区区魔种？高炮放平！！ 全片由即梦短剧制',
      tags: ['即梦AI创作者成长计划', '造神计划', '热武器不相信碳基生物', '抖音精选APP', 'AI创作浪潮计划'],
    },
    {
      name: '鉴别外挂（10/02 在 :/ 之前）',
      raw: '6.69 10/02 :8pm aNj:/ w@s.EH [鉴定高手第31期]Miku 3届PL第一 上海CAC期间出的那期小镇的主人公就是Miku，那个时候我还不认识他，也没怎么看过他的demo，那个视频是我看的他唯一的demo，我全程没有看出来任何问题，但是大家好像觉得我是在暗示什么，其实并没有。最近我看了不少他的demo，整体看下来的感觉就是首先狙击枪使用得非常熟练，反应很快，并且空枪不多，游戏经验还有意识也都是非常到位的，经常也玩脑子，确实是一位优秀的玩家。还有些小细节我没有展示，因为不适合视频的节奏，总之他是一位非常细腻的玩家，水平很高，另外，@Miku（csgo） 也是三届PL第一。 # cs2鉴定高手 # cs2鉴挂 # cs2鉴定外挂 # cs2教学 # Miku  https://v.douyin.com/cnLbYKYQMMI/ 复制此链接，打开Dou音搜索，直接观看视频！',
      url: 'https://v.douyin.com/cnLbYKYQMMI/',
      title: '[鉴定高手第31期]Miku 3届PL第一 上海CAC期间出的那期小镇的主人公就是Miku，那个时候我还不认识他，也没怎么看过他的demo，那个视频是我看的他唯一的demo，我全程没有看出来任何问题，但是大家好像觉得我是在暗示什么，其实并没有。最近我看了不少他的demo，整体看下来的感觉就是首先狙击枪使用得非常熟练，反应很快，并且空枪不多，游戏经验还有意识也都是非常到位的，经常也玩脑子，确实是一位',
      titlePrefix: '[鉴定高手第31期]Miku 3届PL第',
      tags: ['cs2鉴定高手', 'cs2鉴挂', 'cs2鉴定外挂', 'cs2教学', 'Miku'],
    },
  ];
  for (const c of cases) {
    const r = parseShareText(c.raw);
    assert.equal(r.platform, 'douyin', c.name);
    assert.equal(r.url, c.url, c.name);
    assert.equal(r.shareTitle, c.title, c.name);
    assert.deepEqual(r.shareTags, c.tags, c.name);
    assert.ok(r.shareTitle.startsWith(c.titlePrefix), c.name);
    // Returned title must not start with a time marker, MM/DD date marker, or random share code.
    assert.doesNotMatch(r.shareTitle, /^:\d{1,2}(?:am|pm)\s+/i, c.name);
    assert.doesNotMatch(r.shareTitle, /^\d{1,2}\/\d{1,2}\s+/, c.name);
    assert.doesNotMatch(r.shareTitle, /^[A-Za-z0-9]{1,4}@[A-Za-z0-9.-]+\s/, c.name);
  }
});

test('share text: Bilibili title in 【】 and nested brackets', () => {
  const a = parseShareText('【🔥让银河燃烧吧🔥《大肥鱼之乱》电影式预告片】 https://www.bilibili.com/video/BV1gm4a6yEor/?share_source=copy_web&vd_source=70b3e89b7a7a6d40b86c2058da25c023');
  assert.equal(a.platform, 'bilibili');
  assert.equal(a.shareTitle, '🔥让银河燃烧吧🔥《大肥鱼之乱》电影式预告片');
  assert.equal(a.url, 'https://www.bilibili.com/video/BV1gm4a6yEor/?share_source=copy_web&vd_source=70b3e89b7a7a6d40b86c2058da25c023');
  const b = parseShareText('【【COD】24小时随时开局！这款网页射击游戏有点上头！cpFb54h4J1】 https://www.bilibili.com/video/BV1qcCFz9EqD/?share_source=copy_web');
  assert.equal(b.shareTitle, '【COD】24小时随时开局！这款网页射击游戏有点上头！cpFb54h4J1');
});

test('extractLastUrl picks the final link; extractFirstUrl kept for compatibility', () => {
  const s = '前言 https://example.com/a 正文 http://example.com/b).';
  assert.equal(extractLastUrl(s), 'http://example.com/b');
  assert.equal(extractFirstUrl(s), 'https://example.com/a');
  assert.equal(extractLastUrl('no link here'), null);
  assert.equal(parseShareText('no link'), null);
});

test('cover pickers: Douyin origin_cover first, Bilibili protocol-relative pic', () => {
  assert.deepEqual(pickDouyinCover({ cover: { url_list: ['https://c/cover.jpg'] }, origin_cover: { url_list: ['https://c/origin.jpg', 'https://c/origin.jpg'] } }), ['https://c/origin.jpg', 'https://c/cover.jpg']);
  assert.deepEqual(pickDouyinCover(null), []);
  assert.deepEqual(pickBilibiliCover({ pic: '//i0.hdslb.com/bfs/archive/x.jpg' }), ['https://i0.hdslb.com/bfs/archive/x.jpg']);
  assert.deepEqual(pickBilibiliCover({ pic: 'https://i1.hdslb.com/x.jpg' }), ['https://i1.hdslb.com/x.jpg']);
  assert.deepEqual(pickBilibiliCover({}), []);
});

test('0.17.0: embedded cover reserves one cell; capacity/conflict/minSheetsNeeded follow the frozen c=1/c=0 formulas', () => {
  const plain = coarseSamplingForDuration(100, { maxSheets: 1 });
  assert.equal(plain.coverReserved, 0);
  assert.equal(plain.cellCapacity, 15);
  assert.equal(plain.capacity, 15);
  assert.equal(plain.capacityConflict, false);
  assert.equal(plain.minSheetsNeeded, 1, '30s-3min tier minFrames 15 needs one sheet without cover');

  const cover = coarseSamplingForDuration(100, { maxSheets: 1 }, { cover: 1 });
  assert.equal(cover.tier, '30s-3min');
  assert.equal(cover.coverReserved, 1);
  assert.equal(cover.cellCapacity, 15);
  assert.equal(cover.capacity, 14, 'usable video sampling capacity = maxSheets*15 - c');
  assert.equal(cover.capacityConflict, true, '14 < minFrames 15');
  assert.equal(cover.minSheetsNeeded, 2, 'ceil((15+1)/15)=2');
  assert.equal(coarseSamplingForDuration(100, { maxSheets: 2 }, { cover: 1 }).minSheetsNeeded, 2, 'minSheetsNeeded is independent of maxSheets: ceil((15+1)/15)=2');
  assert.equal(coarseSamplingForDuration(100, { maxSheets: 2 }, { cover: 1 }).capacityConflict, false);

  const shortCover = coarseSamplingForDuration(20, { maxSheets: 1 }, { cover: 1 });
  assert.equal(shortCover.capacity, 14);
  assert.equal(shortCover.capacityConflict, false);
  assert.equal(shortCover.minSheetsNeeded, 1);
  assert.equal(shortCover.maxFrames, Math.min(shortCover.tierMaxFrames, 14));

  const defaultCover = coarseSamplingForDuration(2000, {}, { cover: 1 });
  assert.equal(defaultCover.capacity, 59);
  assert.equal(defaultCover.maxFrames, 59);
  assert.equal(defaultCover.capacityConflict, false);
  for (const d of [14, 15, 29, 30, 60]) {
    assert.equal(coarseSamplingForDuration(d, {}, { cover: 1 }).capacity, 59);
    assert.equal(coarseSamplingForDuration(d, {}, { cover: 0 }).capacity, 60);
  }
});
