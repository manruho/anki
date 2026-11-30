/// <reference lib="webworker" />

declare const self: ServiceWorkerGlobalScope;

interface SwAsset {
    url: string;
    hash: string;
    size: number;
}

interface SwManifest {
    version: string;
    assets: SwAsset[];
}

interface SwMeta {
    activeVersion: string;
    previousVersion: string | null;
    rolledBackFrom: string | null;
    updatedAt: number;
}

// Replaced at build time by scripts/generate-sw-manifest.mjs.
const BUILD_MANIFEST = "__ANKI_SW_MANIFEST__" as unknown as SwManifest;

const META_PATH = "./__sw_meta__";

let cachedMeta: SwMeta | null = null;

function scopeId(): string {
    return encodeURIComponent(new URL(self.registration.scope).pathname);
}

function cachePrefix(): string {
    return `anki-app::${scopeId()}::`;
}

function metaCacheName(): string {
    return `anki-sw-meta::${scopeId()}`;
}

function cacheName(version: string): string {
    return `${cachePrefix()}${version}`;
}

function metaUrl(): string {
    return new URL(META_PATH, self.registration.scope).href;
}

async function readMeta(): Promise<SwMeta | null> {
    if (cachedMeta) return cachedMeta;
    const cache = await caches.open(metaCacheName());
    const response = await cache.match(metaUrl());
    if (!response) return null;
    try {
        cachedMeta = (await response.json()) as SwMeta;
        return cachedMeta;
    } catch {
        return null;
    }
}

async function writeMeta(meta: SwMeta): Promise<void> {
    cachedMeta = meta;
    const cache = await caches.open(metaCacheName());
    await cache.put(
        metaUrl(),
        new Response(JSON.stringify(meta), {
            headers: { "content-type": "application/json; charset=utf-8" },
        }),
    );
}

async function precacheAssets(version: string, assets: SwAsset[]): Promise<void> {
    const cache = await caches.open(cacheName(version));
    const concurrency = 6;
    let cursor = 0;
    const workers = Array.from({ length: Math.min(concurrency, assets.length) }, async () => {
        while (cursor < assets.length) {
            const asset = assets[cursor++];
            const url = new URL(asset.url, self.registration.scope).href;
            const response = await fetch(new Request(url, { cache: "reload" }));
            if (!response.ok) {
                throw new Error(`Failed to precache ${asset.url} (${response.status})`);
            }
            await cache.put(url, response);
        }
    });
    await Promise.all(workers);
}

self.addEventListener("install", (event) => {
    event.waitUntil((async () => {
        const prefix = cachePrefix();
        const existingKeys = (await caches.keys()).filter((key) => key.startsWith(prefix));
        await precacheAssets(BUILD_MANIFEST.version, BUILD_MANIFEST.assets);
        // Activate immediately on first install so the first visit is offline-ready;
        // on updates, wait for the user's "Update now" confirmation to avoid disrupting study.
        if (existingKeys.length === 0) {
            await self.skipWaiting();
        }
    })());
});

self.addEventListener("activate", (event) => {
    event.waitUntil((async () => {
        const existingMeta = await readMeta();
        const prefix = cachePrefix();
        const keys = (await caches.keys()).filter((key) => key.startsWith(prefix));
        const currentCache = cacheName(BUILD_MANIFEST.version);

        let previousVersion: string | null = null;
        if (
            existingMeta?.activeVersion
            && existingMeta.activeVersion !== BUILD_MANIFEST.version
            && keys.includes(cacheName(existingMeta.activeVersion))
        ) {
            previousVersion = existingMeta.activeVersion;
        } else {
            const other = keys.find((key) => key !== currentCache);
            if (other) previousVersion = other.slice(prefix.length);
        }

        await writeMeta({
            activeVersion: BUILD_MANIFEST.version,
            previousVersion,
            rolledBackFrom: null,
            updatedAt: Date.now(),
        });

        const keep = new Set<string>([currentCache]);
        if (previousVersion) keep.add(cacheName(previousVersion));
        await Promise.all(
            keys.filter((key) => !keep.has(key)).map((key) => caches.delete(key)),
        );
        await self.clients.claim();
    })());
});

function isControlFile(url: URL): boolean {
    const scopePath = new URL(self.registration.scope).pathname;
    const rel = url.pathname.startsWith(scopePath) ? url.pathname.slice(scopePath.length) : url.pathname;
    return rel === "sw.js" || rel === "sw-manifest.json";
}

self.addEventListener("fetch", (event) => {
    const { request } = event;
    if (request.method !== "GET") return;

    const url = new URL(request.url);
    if (url.origin !== self.location.origin) return;
    if (!url.href.startsWith(self.registration.scope)) return;
    if (isControlFile(url)) return;

    event.respondWith((async () => {
        const meta = await readMeta();
        const activeVersion = meta?.activeVersion ?? BUILD_MANIFEST.version;
        const cache = await caches.open(cacheName(activeVersion));

        const cached = await cache.match(request);
        if (cached) return cached;

        // Also match clean URL without query string if precached (e.g. cache-busted or hash-routed links).
        if (url.search) {
            const cleanUrl = `${url.origin}${url.pathname}`;
            const cachedClean = await cache.match(cleanUrl);
            if (cachedClean) return cachedClean;
        }

        if (request.mode === "navigate") {
            const scopePath = new URL(self.registration.scope).pathname;
            if (url.pathname === scopePath || url.pathname === `${scopePath}index.html` || !url.pathname.slice(scopePath.length).includes(".")) {
                const indexUrl = new URL("./index.html", self.registration.scope).href;
                const cachedIndex = await cache.match(indexUrl);
                if (cachedIndex) return cachedIndex;
            }
            return fetch(request);
        }

        return fetch(request);
    })());
});

function reply(event: ExtendableMessageEvent, payload: unknown): void {
    const port = event.ports?.[0];
    if (port) {
        port.postMessage(payload);
    } else if (event.source && "postMessage" in event.source) {
        (event.source as Client).postMessage(payload);
    }
}

self.addEventListener("message", (event) => {
    const data = event.data as { type?: string } | undefined;
    if (!data?.type) return;

    if (data.type === "SKIP_WAITING") {
        event.waitUntil(self.skipWaiting());
        return;
    }

    if (data.type === "GET_STATUS") {
        event.waitUntil((async () => {
            const meta = await readMeta();
            const activeVersion = meta?.activeVersion ?? BUILD_MANIFEST.version;
            const previousVersion = meta?.previousVersion ?? null;
            const hasPrevious = previousVersion ? await caches.has(cacheName(previousVersion)) : false;
            reply(event, {
                version: BUILD_MANIFEST.version,
                activeVersion,
                previousVersion: hasPrevious ? previousVersion : null,
                rolledBackFrom: meta?.rolledBackFrom ?? null,
                assetCount: BUILD_MANIFEST.assets.length,
            });
        })());
        return;
    }

    if (data.type === "ROLLBACK") {
        event.waitUntil((async () => {
            const meta = await readMeta();
            const currentActive = meta?.activeVersion ?? BUILD_MANIFEST.version;
            const target = meta?.previousVersion ?? null;
            if (!target || !(await caches.has(cacheName(target)))) {
                reply(event, { ok: false, reason: "No previous app version is cached for rollback." });
                return;
            }
            await writeMeta({
                activeVersion: target,
                previousVersion: null,
                rolledBackFrom: currentActive,
                updatedAt: Date.now(),
            });
            await caches.delete(cacheName(currentActive));
            reply(event, { ok: true, activeVersion: target, rolledBackFrom: currentActive });
        })());
        return;
    }

    if (data.type === "CLEAR_CACHES") {
        event.waitUntil((async () => {
            const prefix = cachePrefix();
            const metaName = metaCacheName();
            const keys = await caches.keys();
            await Promise.all(
                keys
                    .filter((key) => key.startsWith(prefix) || key === metaName)
                    .map((key) => caches.delete(key)),
            );
            cachedMeta = null;
            reply(event, { ok: true });
        })());
    }
});
