import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createServer } from 'node:http';
import { JSDOM } from 'jsdom';
import type { AddressInfo } from 'node:net';

type FetchFixture = (url: string, options: RequestInit & { signal: AbortSignal }) => Promise<Response>;
type IntersectionFixtureCallback = (entries: { isIntersecting: boolean }[]) => void;
interface LoadingWindow {
 document: Document; eval(source: string): unknown; Event: typeof Event;
 addEventListener: Window['addEventListener']; dispatchEvent: Window['dispatchEvent'];
 SitePreferences: { getState(): Pick<SitePreferencesState, 'language'> };
 SiteTextLoader: Pick<Window['SiteTextLoader'], 'load'>;
 SiteSkeletonUI: Window['SiteSkeletonUI']; SiteComponentInclude: Window['SiteComponentInclude'];
 __siteInitialLoadTracker: SiteLoadTracker; __siteInitialLoadComplete: boolean;
 IntersectionObserver: new (callback: IntersectionFixtureCallback) => { observe(): void; disconnect(): void };
 requestAnimationFrame(callback: () => void): number; matchMedia(): Pick<MediaQueryList, 'matches'>;
}

const source = (name: string) => readFileSync(`js/${name}.js`, 'utf8');
function textLoader(fetch: FetchFixture) {
 const timers = new Map<number, () => void>(); let sequence = 0;
 const window = { setTimeout(callback: () => void) { const id = ++sequence; timers.set(id, callback); return id; }, clearTimeout(id: number) { timers.delete(id); } };
 vm.runInNewContext(source('text-loader'), { window, fetch, AbortController, DOMException, TextDecoder });
 return { load: (window as typeof window & Pick<Window, 'SiteTextLoader'>).SiteTextLoader.load, timers };
}
test('text loaderは分割UTF8と未知の長さを正しく扱いtimerを解放する', async () => {
 const bytes = new TextEncoder().encode('読み込み'); let index = 0;
 const response = new Response(new ReadableStream({ pull(controller) { if (index < bytes.length) controller.enqueue(bytes.slice(index, ++index)); else controller.close(); } }));
 const { load, timers } = textLoader(async () => response); const progress: SiteTextProgress[] = [];
 assert.equal(await load('/component', {}, state => progress.push(state)), '読み込み');
 assert.equal(progress.at(-1)!.loadedBytes, bytes.length); assert.equal(progress.at(-1)!.isIndeterminate, true); assert.equal(timers.size, 0);
});
test('text loaderはHTTP失敗、期限切れ、呼出元cancelを成功扱いしない', async () => {
 const failed = textLoader(async () => new Response('missing', { status: 404 }));
 await assert.rejects(failed.load('/missing'), /404/); assert.equal(failed.timers.size, 0);
 const pendingFetch: FetchFixture = (_url, { signal }) => new Promise<Response>((_resolve, reject) => { if (signal.aborted) reject(signal.reason); else signal.addEventListener('abort', () => reject(signal.reason), { once: true }); });
 const timed = textLoader(pendingFetch); const result = timed.load('/pending'); required([...timed.timers.values()][0])();
 await assert.rejects(result, error => (error as Error).name === 'TimeoutError'); assert.equal(timed.timers.size, 0);
 const caller = new AbortController(); const canceled = textLoader(pendingFetch); const cancellation = canceled.load('/pending', { signal: caller.signal }); caller.abort();
 await assert.rejects(cancellation, error => (error as Error).name === 'AbortError'); assert.equal(canceled.timers.size, 0);
});
function dom(markup: string) {
 const value = new JSDOM(markup, { url: 'https://mc.snkisk.com/', runScripts: 'outside-only' });
 const timers = new Map<number, () => void>(); let sequence = 0;
 value.window.setTimeout = callback => { const id = ++sequence; timers.set(id, callback as () => void); return id; };
 value.window.clearTimeout = id => timers.delete(id!);
 value.window.scrollTo = () => {};
 for (const file of ['media-ready', 'load-tracker', 'media-messages']) value.window.eval(source(file));
 return { value, window: value.window as unknown as LoadingWindow, timers };
}
test('壊れたcomplete画像は失敗として終端化しoverlayを解除する', () => {
 const { value, window } = dom('<body><img data-initial-load-media></body>');
 const image = window.document.querySelector<HTMLImageElement>('img')!; Object.defineProperty(image, 'complete', { value: true }); Object.defineProperty(image, 'naturalWidth', { value: 0 });
 let completions = 0; window.addEventListener('site:initial-load-complete', () => completions++);
 window.eval(source('initial-loading')); const state = window.__siteInitialLoadTracker.getProgress();
 assert.equal(state.isComplete, true); assert.equal(required(state.tasks[0]).isFailed, true); assert.equal(window.document.body.classList.contains('is-initial-loading'), false); assert.equal(completions, 1);
 image.dispatchEvent(new window.Event('load')); assert.equal(completions, 1); value.window.close();
});
test('無応答の画像にも期限があり、Skeleton再試行も期限後に操作可能になる', () => {
 const { value, window, timers } = dom('<body><div data-skeleton-media><img src="/image.webp" alt="冒険"></div></body>');
 const image = window.document.querySelector<HTMLImageElement>('img')!; const wrapper = image.parentElement!;
 Object.defineProperty(image, 'complete', { configurable: true, value: false });
 window.SitePreferences = { getState: () => ({ language: 'en' }) };
 window.eval(source('skeleton-ui')); window.SiteSkeletonUI.init();
 required([...timers.values()][0])(); const button = wrapper.querySelector<HTMLElement>('button'); assert.ok(button);
 assert.equal(button.textContent, 'Reload'); assert.equal(wrapper.getAttribute('aria-busy'), 'false');
 button.click(); const firstSource = image.src; button.click(); assert.equal(image.src, firstSource); assert.equal(button.getAttribute('aria-disabled'), 'true');
 required([...timers.values()][0])(); assert.equal(button.getAttribute('aria-disabled'), 'false'); assert.equal(button.textContent, 'Reload');
 Object.defineProperty(image, 'complete', { value: true }); Object.defineProperty(image, 'naturalWidth', { value: 100 });
 image.dispatchEvent(new window.Event('load')); assert.equal(wrapper.classList.contains('is-media-loaded'), true); assert.equal(wrapper.querySelector<HTMLElement>('button')!, null); assert.equal(timers.size, 0);
 wrapper.__siteSkeletonCleanup!(); value.window.close();
});
test('component取得失敗時に同じbuild原本でnavを復旧し未知のpathを拒否する', async () => {
 const { value, window } = dom('<body><div id="target"></div></body>');
 window.eval(source('component-fallbacks')); window.eval(source('component-include'));
 window.SiteTextLoader = { load: async () => { throw new Error('network unavailable'); } };
 const target = window.document.getElementById('target')!;
 await window.SiteComponentInclude.loadIntoTarget(target, 'components/header.html'); assert.ok(target.querySelector<HTMLElement>('header')!); assert.equal(target.querySelector<HTMLElement>('script')!, null);
 await assert.rejects(window.SiteComponentInclude.loadIntoTarget(target, 'https://other.example/component.html'), /Unknown component/); value.window.close();
});

test('failed footer fetch restores exactly one complete preference group from the generated fallback', async () => {
 const { value, window } = dom('<body><div id="header"></div><div id="footer"></div></body>');
 try {
  window.eval(source('component-fallbacks')); window.eval(source('component-include'));
  window.SiteTextLoader = { load: async () => { throw new Error('network unavailable'); } };
  const header = window.document.getElementById('header')!;
  const footer = window.document.getElementById('footer')!;
  await window.SiteComponentInclude.loadIntoTarget(header, 'components/header.html');
  await window.SiteComponentInclude.loadIntoTarget(footer, 'components/footer.html');
  assert.equal(header.querySelector('[data-site-preferences]'), null);
  assert.equal(window.document.querySelectorAll('[data-site-preferences]').length, 1);
  for (const selector of ['[data-theme-select]', '[data-language-select]']) {
   assert.equal(footer.querySelectorAll(selector).length, 1);
  }
  assert.equal(footer.querySelector('[data-site-preferences]')!.getAttribute('role'), 'group');
 } finally { value.window.close(); }
});

test('header fallback stays available while the initial footer request is pending', async () => {
 const { value, window } = dom('<body><div id="site-header"></div><div id="footer"></div></body>');
 try {
  const header = window.document.getElementById('site-header')!;
  const footer = window.document.getElementById('footer')!;
  header.dataset['headerConfig'] = JSON.stringify({ links: [{ text: 'Survival', href: '#survival' }] });
  let resolveFooter: (text: string) => void = () => assert.fail('Footer response is not pending');
  const footerResponse = new Promise<string>(resolve => { resolveFooter = resolve; });
  window.SiteTextLoader = { load: async url => {
   if (url === 'components/header.html') throw new Error('header network unavailable');
   assert.equal(url, 'components/footer.html');
   return footerResponse;
  } };
  let completions = 0;
  window.addEventListener('site:initial-load-complete', () => completions++);
  const contentReady = (target: HTMLElement) => new Promise<void>(resolve => {
   const listener = (event: Event) => {
    if ((event as CustomEvent<{ target: HTMLElement }>).detail.target !== target) return;
    window.document.removeEventListener('sitepreferencescontentready', listener);
    resolve();
   };
   window.document.addEventListener('sitepreferencescontentready', listener);
  });
  const headerReady = contentReady(header);
  const footerReady = contentReady(footer);
  for (const script of ['safe-dom', 'component-fallbacks', 'component-include', 'initial-loading', 'header-include', 'footer-include']) {
   window.eval(source(script));
  }

  await headerReady;
  const navigation = header.querySelector<HTMLElement>('[data-header-nav]');
  assert.ok(navigation);
  assert.equal(navigation.hidden, false);
  assert.equal(navigation.querySelector('a[href="#survival"]')?.textContent, 'Survival');
  assert.equal(footer.querySelector('[data-site-preferences]'), null);
  const waiting = window.__siteInitialLoadTracker.getProgress();
  assert.equal(waiting.isComplete, false);
  assert.equal(waiting.tasks.find(task => task.id.startsWith('header:'))?.isFailed, true);
  assert.equal(waiting.tasks.find(task => task.id.startsWith('footer:'))?.isComplete, false);
  assert.equal(window.document.body.classList.contains('is-initial-loading'), true);
  assert.equal(completions, 0);

  resolveFooter(`${readFileSync('components/footer.html', 'utf8')}<span data-network-footer></span>`);
  await footerReady;
  assert.equal(header.querySelector('[data-header-nav]'), navigation);
  assert.equal(navigation.hidden, false);
  assert.equal(navigation.querySelector('a[href="#survival"]')?.textContent, 'Survival');
  assert.ok(footer.querySelector('[data-network-footer]'));
  assert.equal(footer.querySelectorAll('[data-site-preferences]').length, 1);
  const progress = window.__siteInitialLoadTracker.getProgress();
  assert.equal(progress.isComplete, true);
  assert.equal(progress.tasks.find(task => task.id.startsWith('header:'))?.isFailed, true);
  assert.equal(progress.tasks.find(task => task.id.startsWith('footer:'))?.isFailed, false);
  assert.equal(window.document.body.classList.contains('is-initial-loading'), false);
  assert.equal(completions, 1);
 } finally { value.window.close(); }
});

test('lazy画像は可視近傍で要求されるまで期限を開始しない', () => {
 const { value, window, timers } = dom('<body><div data-skeleton-media><img loading="lazy" src="/later.webp"></div></body>');
 const image = window.document.querySelector<HTMLImageElement>('img')!; image.loading = 'lazy'; Object.defineProperty(image, 'complete', { value: false });
 let intersection: IntersectionFixtureCallback | undefined; let disconnects = 0;
 window.IntersectionObserver = class { constructor(callback: IntersectionFixtureCallback) { intersection = callback; } observe() {} disconnect() { disconnects++; } };
 window.eval(source('skeleton-ui')); window.SiteSkeletonUI.init();
 assert.equal(timers.size, 0); assert.equal(image.parentElement!.querySelector<HTMLElement>('button')!, null);
 intersection!([{ isIntersecting: false }]); assert.equal(timers.size, 0);
 intersection!([{ isIntersecting: true }]); assert.equal(timers.size, 1); assert.equal(disconnects, 1);
 required([...timers.values()][0])(); assert.ok(image.parentElement); assert.equal(image.parentElement.classList.contains('is-media-error'), true);
 image.parentElement!.__siteSkeletonCleanup!(); assert.equal(timers.size, 0); value.window.close();
});
test('不正構文のcomponent URLも失敗として終端化し初期待機を残さない', async () => {
 const { value, window } = dom('<body><div id="target" data-header-include="http://["></div></body>');
 window.eval(source('component-fallbacks')); window.eval(source('component-include')); window.eval(source('initial-loading'));
 const target = window.document.getElementById('target')!;
 await assert.rejects(window.SiteComponentInclude.loadIntoTarget(target, 'http://['), /Unknown component/);
 const state = window.__siteInitialLoadTracker.getProgress(); assert.equal(state.isComplete, true); assert.equal(required(state.tasks[0]).isFailed, true);
 assert.equal(window.__siteInitialLoadComplete, true); assert.equal(window.document.body.classList.contains('is-initial-loading'), false); value.window.close();
});

for (const reason of ['timeout', 'caller-cancel']) {
 test(`native fetchの転送途中${reason}でbodyを中断し期限を解放する`, async () => {
  const server = createServer((_request, response) => { response.writeHead(200, { 'Content-Type': 'text/plain' }); response.write('partial body'); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
   const { load, timers } = textLoader(fetch); const caller = new AbortController(); let seen = false;
   const loading = load(`http://127.0.0.1:${(server.address() as AddressInfo).port}/stream`, { signal: caller.signal }, progress => {
    if (seen || !progress.loadedBytes) return; seen = true;
    if (reason === 'timeout') required([...timers.values()][0])(); else caller.abort();
   });
   await assert.rejects(loading, error => (error as Error).name === 'AbortError' || (error as Error).name === 'TimeoutError');
   assert.equal(seen, true); assert.equal(timers.size, 0);
  } finally { server.closeAllConnections(); await new Promise<Error | undefined>(resolve => server.close(resolve)); }
 });
}
test('動画40秒失敗終端後の遅着イベントは終端と完了通知を変えない', () => {
 const { value, window, timers } = dom('<body><video data-initial-load-media></video></body>');
 const video = window.document.querySelector<HTMLVideoElement>('video')!; Object.defineProperty(video, 'duration', { value: 10 });
 Object.defineProperty(video, 'readyState', { value: 1 }); let completions = 0;
 window.addEventListener('site:initial-load-complete', () => completions++); window.eval(source('initial-loading'));
 assert.equal(window.__siteInitialLoadTracker.getProgress().isComplete, false); required([...timers.values()][0])();
 assert.equal(required(window.__siteInitialLoadTracker.getProgress().tasks[0]).isFailed, true); assert.equal(completions, 1); assert.equal(timers.size, 0);
 for (const event of ['error', 'canplaythrough', 'progress']) video.dispatchEvent(new window.Event(event));
 assert.equal(completions, 1); assert.equal(required(window.__siteInitialLoadTracker.getProgress().tasks[0]).isFailed, true); value.window.close();
});
for (const reduced of [false, true]) {
 test(`ProgressBarとjQuery欠落でもoverlayを解除する（reduced=${reduced}）`, () => {
  const { value, window } = dom('<body><div data-loading-overlay><div data-loading-progress></div></div></body>');
  const frames: Array<() => void> = []; window.requestAnimationFrame = callback => { frames.push(callback); return frames.length; };
  window.matchMedia = () => ({ matches: reduced }); window.eval(source('loading-overlay'));
  window.dispatchEvent(new window.Event('site:initial-load-complete'));
  for (let index = 0; frames.length && index < 100; index++) frames.shift()!();
  assert.equal(window.document.querySelector<HTMLElement>('[data-loading-overlay]')!.style.display, 'none'); value.window.close();
 });
}

test('a video error already present before initialization settles once without a timeout', () => {
 const { value, window, timers } = dom('<body><video data-initial-load-media></video></body>');
 try {
  const video = window.document.querySelector('video');
  assert.ok(video);
  Object.defineProperty(video, 'error', { value: { code: 4 } });
  let completions = 0;
  window.addEventListener('site:initial-load-complete', () => completions++);
  window.eval(source('initial-loading'));
  const state = window.__siteInitialLoadTracker.getProgress();
  assert.ok(state.isComplete);
  assert.equal(state.tasks.length, 1);
  assert.equal(required(state.tasks[0])?.isFailed, true);
  assert.equal(timers.size, 0);
  video.dispatchEvent(new window.Event('error'));
  video.dispatchEvent(new window.Event('canplaythrough'));
  assert.equal(completions, 1);
 } finally {
  value.window.close();
 }
});

function required<T>(value: T | undefined): T {
    if (value === undefined) throw new Error('Missing fixture value');
    return value;
}
