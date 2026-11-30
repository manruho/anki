import { fileURLToPath } from "node:url";
import { writeFileSync } from "node:fs";
import svg from "@poppanator/sveltekit-svg";
import { svelte, vitePreprocess } from "@sveltejs/vite-plugin-svelte";
import preprocess from "svelte-preprocess";
import { defineConfig } from "vite";

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));

function bundledPackages() {
    return {
        name: "bundled-packages",
        generateBundle(_options, bundle) {
            const packages = new Set(["bootstrap", "@mdi/svg", "bootstrap-icons"].map((name) => path(`../node_modules/${name}`)));
            for (const entry of Object.values(bundle)) {
                if (entry.type !== "chunk") continue;
                for (const [id, module] of Object.entries(entry.modules)) {
                    const dir = /^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(id.replace(/^\0/, ""))?.[1];
                    if (dir && module.renderedLength > 0) packages.add(dir);
                }
            }
            writeFileSync(path("../.build/vite-packages.json"), JSON.stringify([...packages]));
        },
    };
}

export default defineConfig({
    root: path("./"),
    envDir: path("../"),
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
        bundledPackages(),
    ],
    build: {
        outDir: path("../dist"),
        emptyOutDir: true,
        target: "es2022",
        sourcemap: false,
    },
});
