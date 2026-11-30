import releaseSync from "@jitl/quickjs-wasmfile-release-sync";
import runtimeUrl from "@jitl/quickjs-wasmfile-release-sync/wasm?url&no-inline";
import { newQuickJSWASMModuleFromVariant, newVariant } from "quickjs-emscripten-core";

const environment = `
    const document = (() => {
        const { select, read, write } = globalThis;
        delete globalThis.select;
        delete globalThis.read;
        delete globalThis.write;
        function element(index) {
            if (!index) return null;
            index = String(index);
            return {
                get textContent() { return read(index, 'text'); },
                set textContent(value) { write(index, 'text', String(value)); },
                get innerText() { return this.textContent; },
                set innerText(value) { this.textContent = value; },
                get className() { return read(index, 'class'); },
                set className(value) { write(index, 'class', String(value)); },
                get hidden() { return read(index, 'hidden') === 'true'; },
                set hidden(value) { write(index, 'hidden', String(Boolean(value))); },
                style: {
                    get display() { return read(index, 'display'); },
                    set display(value) { write(index, 'display', String(value)); },
                    get visibility() { return read(index, 'visibility'); },
                    set visibility(value) { write(index, 'visibility', String(value)); },
                },
                classList: {
                    add(...names) {
                        const classes = new Set(read(index, 'class').split(/\\s+/).filter(Boolean));
                        for (const name of names) classes.add(name);
                        write(index, 'class', Array.from(classes).join(' '));
                    },
                    remove(...names) {
                        const classes = read(index, 'class').split(/\\s+/);
                        write(index, 'class', classes.filter((name) => !names.includes(name)).join(' '));
                    },
                },
            };
        }
        return {
            getElementById: (id) => element(Number(select('id', String(id)))),
            querySelector: (selector) => element(Number(select('one', String(selector)))),
            querySelectorAll: (selector) => select('all', String(selector)).split(',').filter(Boolean).map((id) => element(Number(id))),
        };
    })();
    const window = globalThis;
`;

let engine: ReturnType<typeof newQuickJSWASMModuleFromVariant> | undefined;

export async function runTemplateScripts(content: HTMLElement, scripts: string[]): Promise<void> {
    if (!scripts.length) return;
    engine ??= newQuickJSWASMModuleFromVariant(newVariant(releaseSync, {
        wasmLocation: new URL(runtimeUrl, document.baseURI).href,
    }));
    const module = await engine;
    const runtime = module.newRuntime();
    runtime.setMemoryLimit(4 * 1024 * 1024);
    runtime.setMaxStackSize(128 * 1024);
    const vm = runtime.newContext();
    const elements = [content, ...Array.from(content.querySelectorAll<HTMLElement>("*")).slice(0, 2000)];
    const positions = new Map(elements.map((element, index) => [element, index + 1]));
    let budget = 400;
    let deadline = performance.now() + 50;
    runtime.setInterruptHandler(() => performance.now() > deadline);

    function expose(name: string, fn: (...args: string[]) => string) {
        const handle = vm.newFunction(name, (...args) => {
            if (budget-- <= 0 || args.some((arg) => vm.typeof(arg) !== "string")) return vm.newString("");
            return vm.newString(fn(...args.map((arg) => vm.getString(arg))));
        });
        vm.setProp(vm.global, name, handle);
        handle.dispose();
    }
    try {
        expose("select", (mode, selector) => {
            if (!selector || selector.length > 256) return "";
            try {
                const found = mode === "id" ? elements.filter((element) => element.id === selector).slice(0, 1)
                    : mode === "one" ? [content.querySelector<HTMLElement>(selector)]
                    : Array.from(content.querySelectorAll<HTMLElement>(selector)).slice(0, 200);
                return found.map((element) => element ? positions.get(element) : undefined).filter(Boolean).join(",");
            } catch {
                return "";
            }
        });
        expose("read", (index, key) => {
            const node = elements[Number(index) - 1];
            if (!node || !content.contains(node)) return "";
            switch (key) {
                case "text": return (node.textContent ?? "").slice(0, 8192);
                case "class": return node.getAttribute("class") ?? "";
                case "hidden": return String(node.hasAttribute("hidden"));
                case "display": return node.style?.display ?? "";
                case "visibility": return node.style?.visibility ?? "";
                default: return "";
            }
        });
        expose("write", (index, key, value) => {
            const node = elements[Number(index) - 1];
            if (!node || !content.contains(node) || value.length > 8192) return "";
            if (key === "text" && !/^(style|xmp|plaintext|noembed|noframes|noscript)$/.test(node.localName)) node.textContent = value;
            if (key === "class") node.setAttribute("class", value);
            if (key === "hidden") node.toggleAttribute("hidden", value === "true");
            if (key === "display" && node.style && /^(|none|block|inline|inline-block|flex|grid)$/.test(value)) node.style.display = value;
            if (key === "visibility" && node.style && /^(|hidden|visible|collapse)$/.test(value)) node.style.visibility = value;
            return "";
        });
        const setup = vm.evalCode(environment);
        if (setup.error) {
            setup.error.dispose();
            return;
        }
        setup.value.dispose();
        deadline = performance.now() + 50;
        for (const script of scripts.slice(0, 16)) {
            if (script.length > 32_768 || performance.now() >= deadline) continue;
            const result = vm.evalCode(script);
            if (result.error) result.error.dispose();
            else result.value.dispose();
        }
    } finally {
        vm.dispose();
        runtime.dispose();
    }
}
