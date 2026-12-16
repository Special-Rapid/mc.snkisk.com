import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { PNG } from "pngjs";
import { join } from "node:path";
import { chromium } from "playwright";
const out = "test-results/browser";
const site = "https://page.invalid";
const hero = ".firstview [data-skeleton-media]";
const deferred = "#pvp [data-skeleton-media]";
const overlay = "[data-loading-overlay]";
const movie = execFileSync("ffmpeg", [
    "-nostdin",
    "-loglevel",
    "error",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=320x180:rate=12:duration=3",
    "-c:v",
    "libvpx-vp9",
    "-threads",
    "1",
    "-deadline",
    "realtime",
    "-cpu-used",
    "6",
    "-an",
    "-f",
    "webm",
    "pipe:1",
], { timeout: 30000, maxBuffer: 2 * 1024 * 1024 });
const graphic = '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#297c93"/><path d="M0 320L190 110 300 220 435 65 640 310V360H0Z" fill="#224357"/><circle cx="282" cy="76" r="41" fill="#ffd488"/></svg>';
const assets = {
    html: "text/html; charset=utf-8",
    css: "text/css",
    js: "text/javascript",
    svg: "image/svg+xml",
    woff2: "font/woff2",
};
function latch() {
    let release = () => { };
    const ready = new Promise((resolve) => {
        release = resolve;
    });
    async function wait() {
        let timeout;
        try {
            await Promise.race([
                ready,
                new Promise((_, reject) => {
                    timeout = setTimeout(() => reject(new Error("No response at test gate")), 8000);
                }),
            ]);
        }
        finally {
            clearTimeout(timeout);
        }
    }
    return { release, ready, wait };
}
async function videoResponse(route) {
    const request = route.request();
    const range = request.headers()["range"];
    const headers = {
        "accept-ranges": "bytes",
        "cache-control": "no-store",
        "access-control-allow-origin": "*",
    };
    if (!range)
        return route.fulfill({ contentType: "video/webm", body: movie, headers });
    const match = /^bytes=(\d+)-(\d*)$/.exec(range);
    if (!match)
        throw new Error("Unknown video range");
    const from = Number(match[1]), end = match[2]
        ? Math.min(movie.length - 1, Number(match[2]))
        : movie.length - 1;
    if (from > end)
        return route.fulfill({
            status: 416,
            headers: { ...headers, "content-range": "bytes */" + movie.length },
        });
    return route.fulfill({
        status: 206,
        contentType: "video/webm",
        headers: {
            ...headers,
            "content-range": "bytes " + from + "-" + end + "/" + movie.length,
        },
        body: movie.subarray(from, end + 1),
    });
}
async function snapshot(page, name) {
    await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(overflow <= 1, name + " horizontal overflow " + overflow);
    await page.screenshot({
        path: join(out, name + ".png"),
        animations: "disabled",
    });
}
async function visibleProgress(page) {
    const bar = page.locator("[data-loading-progress]");
    await bar.locator("svg path").first().waitFor({ state: "attached" });
    await page.waitForFunction(() => {
        const n = parseInt(document.querySelector("[data-loading-progress]")?.textContent || "", 10);
        return n > 0 && n < 100;
    });
    return parseInt(await bar.innerText(), 10);
}
async function advancing(page) {
    const video = page.locator(hero + " video");
    await page.waitForFunction(() => {
        const v = document.querySelector("video");
        return (v &&
            !v.paused &&
            v.videoWidth > 0 &&
            v.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA);
    });
    const first = await video.evaluate((v) => v.getVideoPlaybackQuality().totalVideoFrames);
    await page.waitForFunction((n) => {
        const v = document.querySelector("video");
        return (v && !v.paused && v.getVideoPlaybackQuality().totalVideoFrames >= n + 2);
    }, first);
}
const base = process.env['MC_COMPARE_REF'];
if (base !== undefined && !/^[0-9a-f]{40}$/.test(base))
    throw new Error("Expected full base commit");
const git = promisify(execFile);
async function readAsset(path, ref) {
    if (!ref)
        return readFile("." + path);
    const { stdout } = await git("git", ["cat-file", "blob", ref + ":" + path.slice(1)], { encoding: "buffer", timeout: 10000, maxBuffer: 4 * 1024 * 1024 });
    return stdout;
}
async function difference(name) {
    const before = PNG.sync.read(await readFile(join(out, "base-" + name + ".png")));
    const after = PNG.sync.read(await readFile(join(out, name + ".png")));
    const { width, height } = after;
    assert.equal(before.width, width);
    assert.equal(before.height, height);
    const mask = new PNG({ width, height });
    let changed = 0;
    for (let i = 0; i < after.data.length; i += 4) {
        if (before.data.readUInt32BE(i) === after.data.readUInt32BE(i))
            mask.data.writeUInt32BE(0, i);
        else {
            mask.data.writeUInt32BE(0xe82c59ff, i);
            changed++;
        }
    }
    await writeFile(join(out, "diff-" + name + ".png"), PNG.sync.write(mask));
    return { name, width, height, changed, total: width * height };
}
const browser = await chromium.launch();
await mkdir(out, { recursive: true });
async function check(scenario, width, ref) {
    const context = await browser.newContext({
        viewport: { width, height: 800 },
        serviceWorkers: "block",
        reducedMotion: scenario === "delayed" ? "no-preference" : "reduce",
        locale: "ja-JP",
        colorScheme: "light",
    });
    const page = await context.newPage();
    page.setDefaultTimeout(8500);
    const footer = latch(), video = latch(), image = latch(), initial = latch(), scriptRequest = latch(), retry = latch(), retrySeen = latch();
    const problems = [];
    const name = (ref ? "base-" : "") + scenario + "-" + width;
    let requests = 0, footerRequested = false, retryStarted = false, retrying = false, scriptHeld = false;
    page.on("pageerror", (error) => problems.push(error.name + " " + error.message.slice(0, 100)));
    await page.addInitScript(() => {
        for (const type of [
            "site:initial-load-complete",
            "site:loading-overlay-hidden",
        ]) {
            let n = 0;
            window.addEventListener(type, () => document.documentElement.setAttribute("data-qa-" + type.split(":")[1], String(++n)));
        }
    });
    await context.route("**/*", async (route) => {
        const u = new URL(route.request().url());
        try {
            if (u.hostname === "fonts.googleapis.com")
                return await route.fulfill({ contentType: "text/css", body: "" });
            if (u.hostname === "images.snkisk.com") {
                if (u.pathname.endsWith(".mp4")) {
                    requests++;
                    if (retrying) {
                        retryStarted = true;
                        retrySeen.release();
                        await retry.ready;
                    }
                    else if (scenario !== "early-error")
                        await video.ready;
                    if (scenario !== "delayed" && !retrying)
                        return await route.fulfill({ status: 503, body: "Unavailable" });
                    return await videoResponse(route);
                }
                if (u.pathname.includes("/2c60b491-"))
                    await image.ready;
                return await route.fulfill({
                    contentType: "image/svg+xml",
                    body: graphic,
                });
            }
            if (u.origin === site &&
                /^\/(?:index\.html|(?:css|components|js|assets)\/[a-z0-9_./-]+)$/.test(u.pathname) &&
                !u.pathname.includes("..")) {
                if (u.pathname === "/components/footer.html") {
                    footerRequested = true;
                    if (scenario === "delayed")
                        await footer.ready;
                }
                if (u.pathname === "/js/initial-loading.js" &&
                    scenario === "early-error") {
                    scriptHeld = true;
                    scriptRequest.release();
                    await initial.ready;
                }
                const type = assets[u.pathname.split(".").pop() ?? ""];
                if (!type)
                    throw new Error("Unexpected content type");
                await route.fulfill({
                    body: await readAsset(u.pathname, ref),
                    contentType: type,
                });
                return;
            }
            throw new Error("Unexpected resource");
        }
        catch {
            if (!page.isClosed())
                problems.push(u.hostname + u.pathname);
            await route.abort().catch(() => { });
        }
    });
    try {
        console.log("Checking", name);
        await Promise.all([
            page.goto(site + "/index.html", { waitUntil: "domcontentloaded" }),
            (async () => {
                if (scenario !== "early-error")
                    return;
                await page.waitForFunction(() => document.querySelector("video")?.error != null);
                await scriptRequest.wait();
                assert.equal(scriptHeld, true);
                assert.equal(await page.evaluate(() => !!window.__siteInitialLoadTracker), false);
                initial.release();
            })(),
        ]);
        const progress = [];
        if (scenario !== "early-error") {
            await page.locator(hero + ".is-skeleton-active").waitFor();
            progress.push(await visibleProgress(page));
            assert.ok(requests > 0);
            assert.equal(await page.locator(overlay).isVisible(), true);
            assert.equal(await page
                .locator("body")
                .evaluate((el) => el.classList.contains("is-initial-loading")), true);
            await page.mouse.wheel(0, 440);
            await snapshot(page, name + "-progress");
            assert.equal(await page.evaluate(() => scrollY), 0);
            video.release();
            if (scenario === "delayed") {
                await page.waitForFunction(() => window.__siteInitialLoadTracker
                    ?.getProgress()
                    .tasks.some((t) => t.kind === "video" && t.isComplete && !t.isFailed));
                assert.ok(footerRequested);
                assert.equal(await page.locator("#footer footer").count(), 0);
                assert.equal(await page.locator(overlay).isVisible(), true);
                progress.push(await visibleProgress(page));
                assert.ok(progress[1] !== undefined && progress[0] !== undefined && progress[1] >= progress[0]);
                footer.release();
            }
        }
        await page
            .locator(overlay + "[data-loading-overlay-hidden=true]")
            .waitFor({ state: "attached" });
        assert.equal(await page.locator(overlay).isVisible(), false);
        const state = await page.evaluate(() => window.__siteInitialLoadTracker?.getProgress());
        assert.ok(state?.isComplete);
        const status = state.tasks.find((t) => t.kind === "video");
        assert.equal(status?.isFailed, scenario !== "delayed");
        assert.equal(state.progress, 1);
        assert.equal(await page
            .locator("body")
            .evaluate((el) => el.classList.contains("is-initial-loading")), false);
        await page
            .locator("#footer [data-theme-select]")
            .first()
            .waitFor({ state: "attached" });
        if (scenario !== "delayed") {
            const error = page.locator(hero + ".is-media-error");
            const button = error.locator("button.skeleton-media__retry");
            await button.waitFor();
            assert.ok((await error.locator("[role=status]").innerText()).trim());
            await snapshot(page, name + "-error");
            retrying = true;
            await button.focus();
            await page.keyboard.press("Enter");
            await page
                .locator(hero + "[aria-busy=true] .skeleton-media__retry[aria-disabled=true]")
                .waitFor();
            await retrySeen.wait();
            assert.equal(retryStarted, true);
            retry.release();
        }
        await page.locator(hero + ".is-media-loaded[aria-busy=false]").waitFor();
        assert.equal(await page.locator(hero + " .skeleton-media__retry").count(), 0);
        await advancing(page);
        await page.waitForFunction(() => !document.documentElement.matches(".home-reveal-pending,.home-reveal-running"));
        await snapshot(page, name + "-playing");
        if (scenario === "delayed") {
            await page
                .locator("#pvp")
                .evaluate((el) => el.scrollIntoView({ behavior: "instant" }));
            await page
                .locator(deferred + ".is-skeleton-active img")
                .waitFor({ state: "attached" });
            await page.locator(deferred + " .skeleton-media__placeholder").waitFor();
            await snapshot(page, name + "-skeleton");
            const box = await page.locator(deferred).boundingBox();
            assert.ok(box && box.width > 0 && box.y < 800 && box.y + box.height > 0);
            image.release();
            await page
                .locator(deferred + ".is-media-loaded[aria-busy=false]")
                .waitFor();
            await snapshot(page, name + "-loaded");
            assert.ok(await page
                .locator(deferred + " img")
                .evaluate((el) => el.naturalWidth === 640));
        }
        assert.equal(await page.locator("html").getAttribute("data-qa-initial-load-complete"), "1");
        assert.equal(await page.locator("html").getAttribute("data-qa-loading-overlay-hidden"), "1");
        assert.deepEqual(problems, []);
        return {
            source: ref ?? "working-tree",
            scenario,
            width,
            progress,
            requests,
            failed: state.tasks.filter((t) => t.isFailed).map((t) => t.kind),
            playing: true,
        };
    }
    catch (e) {
        console.error(name, problems, requests, scriptHeld, retryStarted, await page
            .evaluate(() => [
            window.__siteInitialLoadTracker
                ?.getProgress()
                .tasks.map((t) => [t.id, t.isComplete, t.isFailed, t.progress]),
            document.querySelector("video")?.readyState,
            document.querySelector(".firstview .skeleton-media")?.className,
        ])
            .catch(() => null));
        throw e;
    }
    finally {
        for (const gate of [footer, video, initial, retry, image])
            gate.release();
        await context.close();
    }
}
try {
    const results = [];
    const comparisons = [];
    for (const width of [375, 1280]) {
        for (const scenario of ["delayed", "retry", "early-error"]) {
            if (base && scenario !== "early-error")
                results.push(await check(scenario, width, base));
            results.push(await check(scenario, width));
            if (base && scenario !== "early-error") {
                for (const state of scenario === "delayed"
                    ? ["skeleton", "loaded"]
                    : ["error"]) {
                    comparisons.push(await difference(scenario + "-" + width + "-" + state));
                }
            }
        }
    }
    await writeFile(join(out, "results.json"), JSON.stringify({ results, comparisons }, null, 2) + "\n");
    console.log(results, comparisons);
    if (comparisons.some((c) => c.changed))
        console.log("::warning::Inspect visual differences in the browser artifact");
}
finally {
    await browser.close();
}
