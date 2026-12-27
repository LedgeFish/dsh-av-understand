import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  bilibiliRefFromUrl, detectPlatform, douyinIdFromUrl, douyinMetadata, extractFirstUrl,
  pickDouyinVideo, uniq, followRedirects,
} from '../src/links.js';
import { JobManager } from '../src/jobs.js';

const SHARE = '4.69 O@K.wS eoQ:/ 04/30 :9pm 这次我是真怕了# 抽象 # 大学生  https://v.douyin.com/-EFIbF2IgwA/ 复制此链接，打开Dou音搜索，直接观看视频！';

test('extractFirstUrl pulls the URL out of a douyin share text', () => {
  assert.equal(extractFirstUrl(SHARE), 'https://v.douyin.com/-EFIbF2IgwA/');
  assert.equal(extractFirstUrl('看这个 https://www.bilibili.com/video/BV1xx411c7mD?p=2。'), 'https://www.bilibili.com/video/BV1xx411c7mD?p=2');
  assert.equal(extractFirstUrl('D:\\videos\\a.mp4'), null);
  assert.equal(extractFirstUrl(''), null);
});

test('detectPlatform recognizes douyin and bilibili hosts only', () => {
  assert.equal(detectPlatform('https://v.douyin.com/-EFIbF2IgwA/'), 'douyin');
  assert.equal(detectPlatform('https://www.iesdouyin.com/share/video/7701657969537431282/'), 'douyin');
  assert.equal(detectPlatform('https://www.douyin.com/video/7701657969537431282'), 'douyin');
  assert.equal(detectPlatform('https://www.bilibili.com/video/BV1xx411c7mD'), 'bilibili');
  assert.equal(detectPlatform('https://b23.tv/abc123'), 'bilibili');
  assert.equal(detectPlatform('https://m.bilibili.com/video/BV1xx411c7mD'), 'bilibili');
  assert.equal(detectPlatform('https://www.youtube.com/watch?v=x'), null);
  assert.equal(detectPlatform('not a url'), null);
  assert.equal(detectPlatform('https://evil-douyin.com/video/1'), null);
});

test('douyinIdFromUrl handles video, share and modal_id forms', () => {
  assert.equal(douyinIdFromUrl('https://www.douyin.com/video/7701657969537431282'), '7701657969537431282');
  assert.equal(douyinIdFromUrl('https://www.iesdouyin.com/share/video/7701657969537431282/?region=CN'), '7701657969537431282');
  assert.equal(douyinIdFromUrl('https://www.douyin.com/jingxuan?modal_id=7701657969537431282'), '7701657969537431282');
  assert.equal(douyinIdFromUrl('https://v.douyin.com/-EFIbF2IgwA/'), null);
});

test('bilibiliRefFromUrl handles BV, av and page number', () => {
  assert.deepEqual(bilibiliRefFromUrl('https://www.bilibili.com/video/BV1xx411c7mD'), { bvid: 'BV1xx411c7mD', page: 1 });
  assert.deepEqual(bilibiliRefFromUrl('https://www.bilibili.com/video/BV1xx411c7mD?p=3&spm_id_from=x'), { bvid: 'BV1xx411c7mD', page: 3 });
  assert.deepEqual(bilibiliRefFromUrl('https://www.bilibili.com/video/av170001'), { aid: '170001', page: 1 });
  assert.equal(bilibiliRefFromUrl('https://b23.tv/abc'), null);
});

test('pickDouyinVideo prefers the highest-bitrate mp4 and dedups fallbacks', () => {
  const video = {
    width: 720, height: 1280,
    play_addr: { url_list: ['https://cdn/play', 'https://cdn/dup'] },
    bit_rate: [
      { gear_name: 'low', bit_rate: 100, format: 'dash', play_addr: { url_list: ['https://cdn/dash'] } },
      { gear_name: 'normal_720', bit_rate: 900, format: 'mp4', play_addr: { url_list: ['https://cdn/a'], width: 720, height: 1280 } },
      { gear_name: 'normal_1080', bit_rate: 2000, format: 'mp4', play_addr: { url_list: ['https://cdn/b', 'https://cdn/a'], width: 1080, height: 1920 } },
    ],
  };
  const { urls, quality } = pickDouyinVideo(video);
  assert.deepEqual(urls, ['https://cdn/b', 'https://cdn/a', 'https://cdn/play', 'https://cdn/dup']);
  assert.equal(quality.gearName, 'normal_1080');
  assert.equal(quality.bitrate, 2000);
  assert.equal(quality.width, 1080);
  assert.equal(quality.height, 1920);
  assert.deepEqual(pickDouyinVideo({}).urls, []);
});

test('douyinMetadata keeps only safe summary fields', () => {
  const m = douyinMetadata({ aweme_id: '1', desc: '这次我是真怕了 #抽象', author: { nickname: '作者' }, video: { duration: 95365 }, text_extra: [{ hashtag_name: '抽象' }] });
  assert.equal(m.awemeId, '1');
  assert.equal(m.title, '这次我是真怕了');
  assert.equal(m.desc, '这次我是真怕了 #抽象');
  assert.equal(m.author, '作者');
  assert.equal(m.durationMs, 95365);
  assert.deepEqual(m.tags, ['抽象']);
  assert.ok(!JSON.stringify(m).includes('url_list'));
});

test('douyinMetadata strips hashtags from desc before truncating the 80-char title fallback', () => {
  const longTagDesc = '#' + '话'.repeat(90) + ' 真正的标题';
  const fallback = douyinMetadata({ aweme_id: '1', desc: longTagDesc });
  assert.equal(fallback.title, '真正的标题');
  assert.equal(fallback.desc, longTagDesc);
  const primary = douyinMetadata({ aweme_id: '1', item_title: '主标题', desc: '#标签 文案' });
  assert.equal(primary.title, '主标题');
  const longTitle = '标'.repeat(100);
  const truncated = douyinMetadata({ aweme_id: '1', desc: `#标签 ${longTitle}` });
  assert.equal(truncated.title, longTitle.slice(0, 80));
  assert.equal(truncated.title.length, 80);
});

test('uniq preserves order and drops empty values', () => {
  assert.deepEqual(uniq(['a', '', 'b', 'a', null, 'c']), ['a', 'b', 'c']);
});

test('followRedirects follows manual redirects and reports network errors as retryable', async () => {
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(url);
    if (url.endsWith('/short')) return new Response(null, { status: 302, headers: { location: 'https://www.douyin.com/video/1234567890123456' } });
    return new Response('ok', { status: 200 });
  };
  const final = await followRedirects('https://v.douyin.com/short', { fetchImpl });
  assert.equal(final, 'https://www.douyin.com/video/1234567890123456');
  assert.equal(seen.length, 2);
  const bad = async () => { throw new Error('offline'); };
  await assert.rejects(() => followRedirects('https://v.douyin.com/x', { fetchImpl: bad }), (e) => e.code === 'network_error' && e.retryable === true);
});

test('manager accepts a share text as a URL job without touching the filesystem and records platform', async () => {
  const root = await mkdtemp(join(tmpdir(), 'avu-test-'));
  try {
    const m = new JobManager({ outputRoot: join(root, 'out') });
    await m.init();
    let ran = null;
    m.onJob = async (job) => { ran = job; };
    const job = await m.submit(SHARE);
    assert.equal(job.inputKind, 'url');
    assert.equal(job.platform, 'douyin');
    assert.equal(job.inputUrl, 'https://v.douyin.com/-EFIbF2IgwA/');
    assert.equal(job.input, 'https://v.douyin.com/-EFIbF2IgwA/');
    assert.ok(job.dir.startsWith(join(root, 'out')));
    assert.match(job.dir, /抖音_\d{8}-\d{6}/);
    for (let i = 0; i < 200 && !ran; i += 1) await new Promise((r) => setTimeout(r, 10));
    assert.equal(ran?.id, job.id);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('manager marks unknown-platform URLs as URL jobs so the resolver fails them with a class', async () => {
  const root = await mkdtemp(join(tmpdir(), 'avu-test-'));
  try {
    const m = new JobManager({ outputRoot: join(root, 'out') });
    await m.init();
    m.onJob = async () => {};
    const job = await m.submit('看看这个 https://example.com/v/1');
    assert.equal(job.inputKind, 'url');
    assert.equal(job.platform, 'unknown');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('manager persists the cleaned douyin shareTitle in job.json inputShare', async () => {
  const root = await mkdtemp(join(tmpdir(), 'avu-test-'));
  try {
    const m = new JobManager({ outputRoot: join(root, 'out') });
    await m.init();
    m.onJob = async () => {};
    const raw = '3.89 02/04 SLw:/ :2pm H@v.fb 万众期待阿斯塔特II第二集：无畏机甲智库登场！# 阿斯塔特II # 战锤40k # 科幻片  https://v.douyin.com/2coTegKpu8M/ 复制此链接，打开Dou音搜索，直接观看视频！';
    const job = await m.submit(raw);
    const saved = JSON.parse(await readFile(join(job.dir, 'job.json'), 'utf8'));
    assert.equal(saved.inputShare.title, '万众期待阿斯塔特II第二集：无畏机甲智库登场！');
    assert.deepEqual(saved.inputShare.tags, ['阿斯塔特II', '战锤40k', '科幻片']);
    assert.equal(saved.platform, 'douyin');
  } finally { await rm(root, { recursive: true, force: true }); }
});
