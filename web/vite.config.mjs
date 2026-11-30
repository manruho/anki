import { fileURLToPath } from "node:url";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import svg from "@poppanator/sveltekit-svg";
import { svelte, vitePreprocess } from "@sveltejs/vite-plugin-svelte";
import preprocess from "svelte-preprocess";
import { defineConfig } from "vite";

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));

function browserNotices() {
    return {
        name: "browser-notices",
        generateBundle(_options, bundle) {
            const packages = new Set(["bootstrap", "@mdi/svg", "bootstrap-icons"]);
            for (const entry of Object.values(bundle)) {
                if (entry.type !== "chunk") continue;
                for (const [id, module] of Object.entries(entry.modules)) {
                    const name = /\/node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(id)?.[1];
                    if (name && module.renderedLength > 0) packages.add(name);
                }
            }
            const notices = [...packages].sort().map((name) => {
                const dir = path(`../node_modules/${name}`);
                const { version, license } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
                const files = readdirSync(dir).filter((file) => /^(licen[sc]e|copying|notice)([._-]|$)/i.test(file));
                const contents = files.map((file) => readFileSync(join(dir, file), "utf8"));
                if (name === "@bufbuild/protobuf") {
                    contents.push(
                        "Copyright 2021–2024 Buf Technologies, Inc.",
                        readFileSync(path("../scripts/apache-2.0.txt"), "utf8"),
                        readFileSync(path("../scripts/protobuf-es-varint-BSD.txt"), "utf8"),
                    );
                } else if (name === "@fluent/bundle" || name === "@mdi/svg") {
                    contents.push(readFileSync(path("../scripts/apache-2.0.txt"), "utf8"));
                }
                if (!contents.length) this.error(`No license text found for bundled package ${name}`);
                return `${name} ${version} (${license})\n${contents.join("\n")}`;
            });
            writeFileSync(path("../.build/web-licenses.txt"), `\nBundled browser components:\n\n${notices.join("\n\n")}\n`);
        },
    };
}

export default defineConfig({
    root: path("./"),
    base: "./",
    publicDir: false,
    esbuild: { tsconfigRaw: JSON.stringify({ compilerOptions: { verbatimModuleSyntax: true } }) },
    resolve: {
        alias: {
            "@anki": path("../.build/anki/ts"),
            "@generated": path("../.build/generated"),
            "@tslib": path("../.build/anki/ts/lib/tslib"),
            "$lib": path("../.build/anki/ts/lib"),
        },
    },
    css: {
        preprocessorOptions: {
            scss: { api: "legacy", includePaths: [path("../node_modules")] },
        },
    },
    plugins: [
        svelte({
            configFile: false,
            preprocess: [
                vitePreprocess(),
                preprocess({ typescript: { tsconfigFile: false, compilerOptions: { target: "es2022", verbatimModuleSyntax: true } } }),
            ],
        }),
        svg({}),
        browserNotices(),
    ],
    build: {
        outDir: path("../dist"),
        emptyOutDir: true,
        target: "es2022",
        sourcemap: false,
    },
});
