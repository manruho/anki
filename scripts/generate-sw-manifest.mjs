import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, posix, relative } from "node:path";

const distDir = process.argv[2] ?? "dist";
const EXCLUDED = new Set(["sw.js", "sw-manifest.json"]);

function walk(dir, base = dir) {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    const files = [];
    for (const entry of entries) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
            files.push(...walk(full, base));
        } else if (entry.isFile()) {
            const rel = relative(base, full).split("\\").join("/");
            if (EXCLUDED.has(rel) || rel.endsWith(".map")) continue;
            files.push({ full, rel });
        }
    }
    return files;
}

const files = walk(distDir);
const versionHasher = createHash("sha256");
const assets = files.map(({ full, rel }) => {
    const bytes = readFileSync(full);
    const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
    const size = statSync(full).size;
    const url = "./" + posix.normalize(rel);
    versionHasher.update(`${url}:${hash}\n`);
    return { url, hash, size };
});

const version = versionHasher.digest("hex").slice(0, 12);
const manifest = { version, assets };

writeFileSync(join(distDir, "sw-manifest.json"), JSON.stringify(manifest, null, 2) + "\n");

const swPath = join(distDir, "sw.js");
const swSource = readFileSync(swPath, "utf8");
const sentinel = '"__ANKI_SW_MANIFEST__"';
if (!swSource.includes(sentinel)) {
    console.error(`Expected sentinel ${sentinel} in ${swPath}`);
    process.exit(1);
}
writeFileSync(swPath, swSource.replace(sentinel, JSON.stringify(manifest)));
console.log(`Generated PWA manifest v${version} (${assets.length} assets)`);
