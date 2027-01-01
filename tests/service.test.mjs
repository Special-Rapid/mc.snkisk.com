import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
test('the public listing supports the standard presentation and matches the Pages digest', () => {
    const source = readFileSync('service.json');
    const service = JSON.parse(source.toString('utf8'));
    assert.deepEqual(service, {
        "schemaVersion": 2,
        "id": "minecraft",
        "defaultLocale": "ja",
        "name": {
            "ja": "Minecraft Production",
            "en": "Minecraft Production"
        },
        "description": {
            "ja": "ゲームの中で起きることを、体験・映像・仕組みのすべてから組み立てる制作ライン。",
            "en": "Build what happens in a game through experiences, video, and the systems behind them."
        },
        "url": "https://mc.snkisk.com/",
        "lifecycle": "released",
        "visibility": "listed",
        "portfolio": {
            "gallery": [
                {
                    "url": "https://mc.snkisk.com/portfolio/1.1.0/a24f6e6fad9fa1b0660757fd222f65aa1e50405fc8325ea0d143d39020ebaac5.webp",
                    "sha256": "a24f6e6fad9fa1b0660757fd222f65aa1e50405fc8325ea0d143d39020ebaac5",
                    "alt": {
                        "ja": "Minecraft Productionのゲーム内風景",
                        "en": "An in-game scene from Minecraft Production"
                    }
                }
            ]
        }
    });
    const digest = createHash('sha256').update(source).digest('hex');
    const headers = readFileSync('_headers', 'utf8').trim().split(/\n(?=\/)/);
    assert.deepEqual(headers.filter(rule => /x-registry-sha256/i.test(rule)), [
        '/service.json\n  X-Registry-SHA256: ' + digest + '\n  Cache-Control: no-store',
    ]);
});
