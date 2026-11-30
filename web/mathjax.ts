import { liteAdaptor } from "mathjax-full/js/adaptors/liteAdaptor.js";
import { SerializedMmlVisitor } from "mathjax-full/js/core/MmlTree/SerializedMmlVisitor.js";
import { RegisterHTMLHandler } from "mathjax-full/js/handlers/html.js";
import { TeX } from "mathjax-full/js/input/tex.js";
import "mathjax-full/js/input/tex/ams/AmsConfiguration.js";
import "mathjax-full/js/input/tex/amscd/AmsCdConfiguration.js";
import "mathjax-full/js/input/tex/bbox/BboxConfiguration.js";
import "mathjax-full/js/input/tex/boldsymbol/BoldsymbolConfiguration.js";
import "mathjax-full/js/input/tex/cancel/CancelConfiguration.js";
import "mathjax-full/js/input/tex/mathtools/MathtoolsConfiguration.js";
import "mathjax-full/js/input/tex/mhchem/MhchemConfiguration.js";
import "mathjax-full/js/input/tex/newcommand/NewcommandConfiguration.js";
import "mathjax-full/js/input/tex/physics/PhysicsConfiguration.js";
import "mathjax-full/js/input/tex/upgreek/UpgreekConfiguration.js";
import { mathjax } from "mathjax-full/js/mathjax.js";

RegisterHTMLHandler(liteAdaptor());

export function createMathJaxRenderer() {
    const input = new TeX({
        packages: ["base", "ams", "amscd", "bbox", "boldsymbol", "cancel", "mathtools", "mhchem", "newcommand", "physics", "upgreek"],
        maxMacros: 1000,
        maxBuffer: 5120,
    });
    const document = mathjax.document("", { InputJax: input });
    const visitor = new SerializedMmlVisitor();
    return (latex: string, display: boolean): string | undefined => {
        const math = document.convert(latex, { display, end: 20 });
        if (!math) return;
        const output = visitor.visitTree(math);
        if (/<merror\b/.test(output)) return;
        return output;
    };
}
