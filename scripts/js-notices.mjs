import { readFileSync } from "node:fs";

const licenses = {
    "@bufbuild/protobuf@1.10.1": {
        copyright: "Copyright 2021-2024 Buf Technologies, Inc.",
        files: ["protobuf-LICENSE", "protobuf-varint-LICENSE"],
    },
    "katex@0.19.1": {
        copyright: "Copyright (c) 2013-2020 Khan Academy and other contributors",
        files: ["../node_modules/katex/LICENSE"],
    },
    "mathjax-full@3.2.2": {
        copyright: "Copyright (c) 2017-2022 The MathJax Consortium",
        files: ["../node_modules/mathjax-full/LICENSE"],
    },
    "mhchemparser@4.2.1": {
        copyright: "Copyright (c) 2015-2023 Martin Hensel",
        files: ["../node_modules/mhchemparser/LICENSE.txt"],
    },
    ...Object.fromEntries([
        "quickjs-emscripten", "quickjs-emscripten-core", "@jitl/quickjs-ffi-types", "@jitl/quickjs-wasmfile-release-sync",
    ].map((name) => [`${name}@0.31.0`, {
        copyright: "Copyright (c) 2019-2024 Jake Teton-Landis",
        files: [`../node_modules/${name}/LICENSE`],
    }])),
};

const { outputs } = JSON.parse(readFileSync(process.argv[2], "utf8"));
const packages = new Set();
for (const { inputs } of Object.values(outputs)) {
    for (const [file, { bytesInOutput }] of Object.entries(inputs)) {
        const match = /^((?:.*\/)?node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(file);
        if (bytesInOutput > 0 && match) packages.add(match[1]);
    }
}

console.log("\nBundled JavaScript packages\n===========================\n");
const emitted = new Set();
for (const path of [...packages].sort()) {
    const { name, version, license } = JSON.parse(readFileSync(`${path}/package.json`, "utf8"));
    const id = `${name}@${version}`;
    if (emitted.has(id)) continue;
    const notice = licenses[id];
    if (!notice) throw new Error(`Missing third-party notices for bundled package ${id}`);
    emitted.add(id);
    console.log(`${id} — ${license}\n${notice.copyright}\n`);
    for (const file of notice.files) {
        console.log(readFileSync(new URL(file, import.meta.url), "utf8"));
    }
}
