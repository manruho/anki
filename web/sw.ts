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

type AssetMap = Record<string, string>; // absolute href -> content hash

interface SwMeta {
    activeVersion: string;
    previousVersion: string | null;
    rolledBackFrom: string | null;
    versions: Record<string, AssetMap>;
    updatedAt: number;
}

// Replaced at build time by scripts/generate-sw-manifest.mjs.
const BUILD_MANIFEST = "__ANKI_SW_MANIFEST__" as unknown as SwManifest;

const META_PATH = "./__sw_meta__";
const BLOB_PATH_PREFIX = "./__blob__/";

let cachedMeta: SwMeta | null = null;

function scopeId(): string {
    return encodeURIComponent(new URL(self.registration.scope).pathname);
}

function legacyCachePrefix(): string {
    return `anki-app::${scopeId()}::`;
}

function blobCacheName(): string {
    return `anki-blobs::${scopeId()}`;
}

function metaCacheName(): string {
    return `anki-sw-meta::${scopeId()}`;
}

function blobUrl(hash: string): string {
    return new URL(`${BLOB_PATH_PREFIX}${hash}`, self.registration.scope).href;
}

function metaUrl(): string {
    return new URL(META_PATH, self.registration.scope).href;
}

function buildAssetMap(assets: SwAsset[]): AssetMap {
    const map: AssetMap = {};
    for (const asset of assets) {
        map[new URL(asset.url, self.registration.scope).href] = asset.hash;
    }
    return map;
}

async function readMeta(fresh = false): Promise<SwMeta | null> {
    if (!fresh && cachedMeta) return cachedMeta;
    const cache = await caches.open(metaCacheName());
    const response = await cache.match(metaUrl());
    if (!response) {
        cachedMeta = null;
        return null;
    }
    try {
        const parsed = (await response.json()) as Partial<SwMeta>;
        if (!parsed.activeVersion || !parsed.versions || typeof parsed.versions !== "object") {
            cachedMeta = null;
            return null;
        }
        cachedMeta = {
            activeVersion: parsed.activeVersion,
            previousVersion: parsed.previousVersion ?? null,
            rolledBackFrom: parsed.rolledBackFrom ?? null,
            versions: parsed.versions,
            updatedAt: parsed.updatedAt ?? 0,
        };
        return cachedMeta;
    } catch {
        cachedMeta = null;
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

async function precacheBlobs(assets: SwAsset[]): Promise<AssetMap> {
    const cache = await caches.open(blobCacheName());
    const map = buildAssetMap(assets);
    const concurrency = 6;
    let cursor = 0;
    const workers = Array.from({ length: Math.min(concurrency, assets.length) }, async () => {
        while (cursor < assets.length) {
            const asset = assets[cursor++];
            const targetBlobUrl = blobUrl(asset.hash);
            // Content-addressed deduplication: reuse unchanged blobs (e.g. ~27 MB WASM) across versions.
            if (await cache.match(targetBlobUrl)) continue;
            const url = new URL(asset.url, self.registration.scope).href;
            const response = await fetch(new Request(url, { cache: "reload" }));
            if (!response.ok) {
                throw new Error(`Failed to precache ${asset.url} (${response.status})`);
            }
            await cache.put(targetBlobUrl, response);
        }
    });
    await Promise.all(workers);
    return map;
}

async function pruneUnreferencedBlobs(versions: Record<string, AssetMap>): Promise<void> {
    const keepUrls = new Set<string>();
    for (const map of Object.values(versions)) {
        for (const hash of Object.values(map)) {
            keepUrls.add(blobUrl(hash));
        }
    }
    const cache = await caches.open(blobCacheName());
    const requests = await cache.keys();
    await Promise.all(
        requests
            .filter((req) => !keepUrls.has(req.url))
            .map((req) => cache.delete(req)),
    );
}

async function hasAllBlobs(map: AssetMap | undefined): Promise<boolean> {
    if (!map) return false;
    const cache = await caches.open(blobCacheName());
    const hashes = new Set(Object.values(map));
    for (const hash of hashes) {
        if (!(await cache.match(blobUrl(hash)))) return false;
    }
    return hashes.size > 0;
}

async function readLegacyActiveVersion(): Promise<string | null> {
    const cache = await caches.open(metaCacheName());
    const response = await cache.match(metaUrl());
    if (!response) return null;
    try {
        const parsed = (await response.json()) as { activeVersion?: string };
        return typeof parsed.activeVersion === "string" ? parsed.activeVersion : null;
    } catch {
        return null;
    }
}

async function hashResponse(response: Response): Promise<string> {
    const bytes = await response.clone().arrayBuffer();
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest).slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function migrateLegacyCache(legacyKey: string): Promise<AssetMap> {
    const legacyCache = await caches.open(legacyKey);
    const blobCache = await caches.open(blobCacheName());
    const requests = await legacyCache.keys();
    const map: AssetMap = {};
    for (const req of requests) {
        const response = await legacyCache.match(req);
        if (!response) continue;
        const hash = await hashResponse(response);
        const target = blobUrl(hash);
        if (!(await blobCache.match(target))) {
            await blobCache.put(target, response);
        }
        map[req.url] = hash;
    }
    return map;
}

self.addEventListener("install", (event) => {
    event.waitUntil((async () => {
        const existingMeta = await readMeta(true);
        const legacyPrefix = legacyCachePrefix();
        const hasLegacy = (await caches.keys()).some((key) => key.startsWith(legacyPrefix));
        await precacheBlobs(BUILD_MANIFEST.assets);
        // Activate immediately on first install so the first visit is offline-ready;
        // on updates (including upgrades from legacy caches), wait for user confirmation.
        if (!existingMeta && !hasLegacy) {
            await self.skipWaiting();
        }
    })());
});

self.addEventListener("activate", (event) => {
    event.waitUntil((async () => {
        const existingMeta = await readMeta(true);
        const currentMap = await precacheBlobs(BUILD_MANIFEST.assets);
        const legacyPrefix = legacyCachePrefix();
        const allKeys = await caches.keys();
        const legacyKeys = allKeys.filter((key) => key.startsWith(legacyPrefix));

        let previousVersion: string | null = null;
        let rolledBackFrom: string | null = null;
        const versions: Record<string, AssetMap> = {
            [BUILD_MANIFEST.version]: currentMap,
        };

        if (
            existingMeta?.activeVersion
            && existingMeta.activeVersion !== BUILD_MANIFEST.version
            && existingMeta.versions[existingMeta.activeVersion]
        ) {
            previousVersion = existingMeta.activeVersion;
            versions[previousVersion] = existingMeta.versions[previousVersion];
        } else if (existingMeta?.activeVersion === BUILD_MANIFEST.version) {
            // SW-only update with unchanged asset manifest: keep existing rollback/re-apply targets intact.
            if (existingMeta.previousVersion && existingMeta.versions[existingMeta.previousVersion]) {
                previousVersion = existingMeta.previousVersion;
                versions[previousVersion] = existingMeta.versions[previousVersion];
            }
            if (existingMeta.rolledBackFrom && existingMeta.versions[existingMeta.rolledBackFrom]) {
                rolledBackFrom = existingMeta.rolledBackFrom;
                versions[rolledBackFrom] = existingMeta.versions[rolledBackFrom];
            }
        } else if (!existingMeta && legacyKeys.length > 0) {
            const legacyActive = await readLegacyActiveVersion();
            const activeLegacyKey = legacyActive
                ? legacyKeys.find((k) => k === `${legacyPrefix}${legacyActive}`) ?? legacyKeys[0]
                : legacyKeys[0];
            const legacyVer = activeLegacyKey.slice(legacyPrefix.length);
            if (legacyVer && legacyVer !== BUILD_MANIFEST.version) {
                const migratedMap = await migrateLegacyCache(activeLegacyKey);
                if (Object.keys(migratedMap).length > 0) {
                    previousVersion = legacyVer;
                    versions[previousVersion] = migratedMap;
                }
            }
        }

        await writeMeta({
            activeVersion: BUILD_MANIFEST.version,
            previousVersion,
            rolledBackFrom,
            versions,
            updatedAt: Date.now(),
        });

        await pruneUnreferencedBlobs(versions);

        // Clean up legacy per-version caches after migrating the active legacy version for rollback.
        await Promise.all(legacyKeys.map((key) => caches.delete(key)));

        await self.clients.claim();
    })());
});

function isControlFile(url: URL): boolean {
    const scopePath = new URL(self.registration.scope).pathname;
    const rel = url.pathname.startsWith(scopePath) ? url.pathname.slice(scopePath.length) : url.pathname;
    return rel === "sw.js" || rel === "sw-manifest.json";
}

async function matchVersionedAsset(href: string, assetMap: AssetMap, blobCache: Cache): Promise<Response | undefined> {
    const hash = assetMap[href];
    if (!hash) return undefined;
    return blobCache.match(blobUrl(hash));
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
        const assetMap = meta?.versions[activeVersion] ?? buildAssetMap(BUILD_MANIFEST.assets);
        const blobCache = await caches.open(blobCacheName());

        const exact = await matchVersionedAsset(request.url, assetMap, blobCache);
        if (exact) return exact;

        if (url.search) {
            const clean = await matchVersionedAsset(`${url.origin}${url.pathname}`, assetMap, blobCache);
            if (clean) return clean;
        }

        if (request.mode === "navigate") {
            const scopePath = new URL(self.registration.scope).pathname;
            if (url.pathname === scopePath || url.pathname === `${scopePath}index.html` || !url.pathname.slice(scopePath.length).includes(".")) {
                const indexUrl = new URL("./index.html", self.registration.scope).href;
                const cachedIndex = await matchVersionedAsset(indexUrl, assetMap, blobCache);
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
            const meta = await readMeta(true);
            const activeVersion = meta?.activeVersion ?? BUILD_MANIFEST.version;
            const previousVersion = meta?.previousVersion ?? null;
            const rolledBackFrom = meta?.rolledBackFrom ?? null;
            const hasPrevious = previousVersion ? await hasAllBlobs(meta?.versions[previousVersion]) : false;
            const hasRolledBack = rolledBackFrom ? await hasAllBlobs(meta?.versions[rolledBackFrom]) : false;
            const blobCache = await caches.open(blobCacheName());
            const uniqueBlobCount = (await blobCache.keys()).length;
            const activeAssets = meta?.versions[activeVersion];
            reply(event, {
                version: BUILD_MANIFEST.version,
                activeVersion,
                previousVersion: hasPrevious ? previousVersion : null,
                rolledBackFrom: hasRolledBack ? rolledBackFrom : null,
                assetCount: activeAssets ? Object.keys(activeAssets).length : BUILD_MANIFEST.assets.length,
                uniqueBlobCount,
            });
        })());
        return;
    }

    if (data.type === "ROLLBACK") {
        event.waitUntil((async () => {
            const meta = await readMeta(true);
            const currentActive = meta?.activeVersion ?? BUILD_MANIFEST.version;
            const target = meta?.previousVersion ?? null;
            if (!meta || !target || !(await hasAllBlobs(meta.versions[target]))) {
                reply(event, { ok: false, reason: "No previous app version is cached for rollback." });
                return;
            }
            // Keep both versions' manifests and deduplicated blobs so the user can re-apply the newer version later.
            await writeMeta({
                activeVersion: target,
                previousVersion: null,
                rolledBackFrom: currentActive,
                versions: meta.versions,
                updatedAt: Date.now(),
            });
            reply(event, { ok: true, activeVersion: target, rolledBackFrom: currentActive });
        })());
        return;
    }

    if (data.type === "REAPPLY_UPDATE") {
        event.waitUntil((async () => {
            const meta = await readMeta(true);
            const currentActive = meta?.activeVersion ?? BUILD_MANIFEST.version;
            const target = meta?.rolledBackFrom ?? (currentActive !== BUILD_MANIFEST.version ? BUILD_MANIFEST.version : null);
            if (!meta || !target || target === currentActive) {
                reply(event, { ok: false, reason: "Already running the newest cached version." });
                return;
            }
            const versions = { ...meta.versions };
            if (!(await hasAllBlobs(versions[target]))) {
                if (target === BUILD_MANIFEST.version) {
                    versions[target] = await precacheBlobs(BUILD_MANIFEST.assets);
                } else {
                    reply(event, { ok: false, reason: "The newer version is no longer cached." });
                    return;
                }
            }
            await writeMeta({
                activeVersion: target,
                previousVersion: currentActive,
                rolledBackFrom: null,
                versions,
                updatedAt: Date.now(),
            });
            reply(event, { ok: true, activeVersion: target, previousVersion: currentActive });
        })());
        return;
    }

    if (data.type === "CLEAR_CACHES") {
        event.waitUntil((async () => {
            const legacyPrefix = legacyCachePrefix();
            const blobs = blobCacheName();
            const metaName = metaCacheName();
            const keys = await caches.keys();
            await Promise.all(
                keys
                    .filter((key) => key.startsWith(legacyPrefix) || key === blobs || key === metaName)
                    .map((key) => caches.delete(key)),
            );
            cachedMeta = null;
            reply(event, { ok: true });
        })());
    }
});
