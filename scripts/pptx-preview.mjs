// Makes boards/powerpoint-viewer/lib/pptx-preview.umd.js from the file that npm has.
//
//   node scripts/pptx-preview.mjs <folder of pptx-preview 1.0.7>/dist/pptx-preview.umd.js
//
// The library leaves out or gets wrong much of what nearly every deck has: fonts, bullets, the sizes of body text, colours of charts. What is
// small is repaired right here. Where more is needed, the library calls `window.pptxHooks`, which is readable code of the board:
// boards/powerpoint-viewer/src/hooks.js. Each text below has to be found, and as often as it says, so a new version of the library can't be
// patched by half without a word.

import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PATCHES = [
    // ---- What can't be read ----
    ["a picture whose file isn't known is left out, and not the whole slide with it", 'g=r.rels[f].target,y=new Mr(g,p,n,r,i),t.push(y);', '(g=(r.rels[f]||{}).target)&&(y=new Mr(g,p,n,r,i),t.push(y));'],
    ["a damaged presentation.xml is an error", "case 4:return a.sent(),[3,5];", "case 4:throw a.sent();"],
    [
        "a damaged part is reported as parseError; without any slide it is an error",
        "case 22:return u.sent(),[3,23];",
        'case 22:b=u.sent(),this.parseError={part:m||"[Content_Types].xml",error:b};if(0===this.slides.length)throw b;return[3,23];',
    ],
    ["a slide or a layout that fails keeps what was read of it, and the others are read too", "(b=new Pr(m,_,this)).load()", "(b=new Pr(m,_,this)).load().catch(t=>{this.parseError={part:m,error:t}})"],
    ["", "(g=new Rr(m,_,this)).load()", "(g=new Rr(m,_,this)).load().catch(t=>{this.parseError={part:m,error:t}})"],
    ["a deck may have no default style of texts", "e=this.pptx.defaultTextStyleSource;", "e=this.pptx.defaultTextStyleSource||{};"],
    ["a placeholder that the layout doesn't have", "r=Yn.get(n.source,e);return r||this.slideLayout", "r=n&&Yn.get(n.source,e);return r||this.slideLayout", 2],
    ["pictures with another name than image…", 'filter((function(t){return t.startsWith("ppt/media/image")}))', "filter((function(t){return/^ppt\\/media\\/.+\\.(?:png|jpe?g|gif|bmp|webp|svg|tiff?|emf|wmf)$/i.test(t)}))"],
    ["a picture in a placeholder has its place from the layout", 'var o=Yn.get(t,["p:nvSpPr","p:nvPr"]);if(o)', 'var o=Yn.get(t,["p:nvSpPr","p:nvPr"])||Yn.get(t,["p:nvPicPr","p:nvPr"]);if(o)'],
    ["the type of a picture", 'default:e="image/*"', 'default:e=pptxHooks.pictureType(t)'],

    // ---- Which style a text has ----
    ["texts that aren't titles have the style for body text", '["subTitle","ctrTitle","title"].includes(i)&&Object.assign(n,Yn.get(r.slideLayout.slideMaster,["textStyles","titleStyle",', 'Object.assign(n,Yn.get(r.slideLayout.slideMaster,["textStyles",pptxHooks.styleOf(i),', 2],
    ["a placeholder with only a number is body text in the master, where the same number is another thing", "r.slideLayout.slideMaster.getNodeByIdx(o)", 'r.slideLayout.slideMaster.getNodeByType("body")', 2],
    ["the same for its margins", "e.slideLayout.slideMaster.getNodeByIdx(r)", 'e.slideLayout.slideMaster.getNodeByType("body")'],
    ["the master has one title and one body, whatever they are called in a slide", "e.type===t}))},t.prototype.getNodeByIdx=function(t){return this.nodes.find((function(e){return e.idx===t}))},t.prototype.getNodeInheritAttrsByType=function(t,e){},", "e.type===pptxHooks.masterType(t)}))},t.prototype.getNodeByIdx=function(t){return this.nodes.find((function(e){return e.idx===t}))},t.prototype.getNodeInheritAttrsByType=function(t,e){},"],
    ["bullets and distances, in the styles of the master", "lineHeight=parseInt(t[\"a:lnSpc\"][\"a:spcPct\"].attrs.val)/1e5),e}function Lr", "lineHeight=parseInt(t[\"a:lnSpc\"][\"a:spcPct\"].attrs.val)/1e5),pptxHooks.readParagraph(t,e,h,r)}function Lr"],
    ["they need the theme for the colour of a bullet", "function kr(t){var e={}", "function kr(t,h,r){var e={}"],
    ["", "r[n].props=kr(i[e])", "r[n].props=kr(i[e],t.theme,t)"],
    ["", "props:kr(e[n])", "props:kr(e[n],t.theme,t)"],
    ["and in the text itself", "(e.defRPr=this._formatRPr(Yn.get(t,[\"a:defRPr\"]))),e}", "(e.defRPr=this._formatRPr(Yn.get(t,[\"a:defRPr\"]))),pptxHooks.readParagraph(t,e,this.node.theme,this.node)}"],
    ["and in a table", "(e.spaceAfter=tr(parseInt(t[\"a:spcAft\"][\"a:spcPts\"].attrs.val))),e},e.prototype._formatRPr", "(e.spaceAfter=tr(parseInt(t[\"a:spcAft\"][\"a:spcPts\"].attrs.val))),pptxHooks.readParagraph(t,e,this.theme,this.ctx)},e.prototype._formatRPr"],
    ["fonts and links, in the styles of the master", "return o&&(r.color=ir(o,e,n)),r}function Dr", "return o&&(r.color=ir(o,e,n)),pptxHooks.readRun(t,r,e)}function Dr"],
    ["and in the text itself", 'e.background=ir(i,this.node.theme,this.node)),e.typeface=Yn.get(t,["a:ea","attrs","typeface"]),e}', "e.background=ir(i,this.node.theme,this.node)),pptxHooks.readRun(t,e,this.node.theme)}"],
    ["and in a table", 'e.background=ir(i,this.theme,this.ctx)),e.typeface=Yn.get(t,["a:ea","attrs","typeface"]),e}', "e.background=ir(i,this.theme,this.ctx)),pptxHooks.readRun(t,e,this.theme)}"],
    ["fields, such as the number of the slide, are texts too", 'var o=Yn.get(t,["a:r"])||[];', "var o=pptxHooks.runsOf(t);", 2],

    // ---- How a text looks ----
    ["a text is a text, and no HTML", 'l.innerHTML="string"==typeof o?o:"";', "l.textContent=pptxHooks.decode(o);"],
    ["the font of the theme", "switch(l.style.fontFamily=a.typeface,a.typeface)", "switch(l.style.fontFamily=pptxHooks.family(a.typeface),a.typeface)"],
    ["letters keep their distance", '}else h.test(o)&&(l.style.letterSpacing=-.04*u+"px");return', "}return"],
    ["raised, struck out, in capitals", 'l.style.wordBreak="break-word",l}', 'l.style.wordBreak="break-word",pptxHooks.finishRun(l,a)}'],
    ["a line is as high as its font wants", 'f.style.margin="".concat(Math.floor(.2*p()),"px  0 0 0")', 'f.style.margin="0"'],
    ["", 'v.style.lineHeight=m+""', 'v.style.lineHeight=1.2*m+""'],
    ["a distance may be a part of the height", "g=n.isFirst?0:d.spaceBefore||0,y=n.isLast?0:d.spaceAfter||0;", "g=n.isFirst?0:d.spaceBefore||p()*(d.spaceBeforePart||0),y=n.isLast?0:d.spaceAfter||p()*(d.spaceAfterPart||0);"],
    ["a text begins at the left", '{ctr:"center",l:"left",r:"right",dist:"justify"}[d.align]||"center"', '{ctr:"center",r:"right",dist:"justify",just:"justify"}[d.align]||"left"'],
    ["bullets hang before the text", 'v.style.paddingLeft=(d.marginLeft||0)+(d.indent||0)+"px"', "pptxHooks.finishParagraph(v,d,e)"],
    ["an empty line is as high as it says", 'w.style.fontSize=u.size+"px"', 'w.style.fontSize=((t.endParaRProps||{}).size||u.size||18)+"px"'],
    ["a text begins at the top", 'default:n?u.style.top=e.top+"px":(u.style.top=e.top+e.h/2+"px",u.style.transform="translateY(-50%)")', 'default:u.style.top=e.top+"px"'],
    ["a text that doesn't wrap, that is turned, or that has a place of its own", 'u.style.padding=c.join(" ");for(var h={}', 'u.style.padding=c.join(" "),pptxHooks.finishText(u,l,e,t.node);for(var h={}'],

    ["a shape without a line has none, whatever its style says", "i&&Object.assign(this.border,wr(i,this.theme,this))", 'i&&(i["a:noFill"]?this.border={}:Object.assign(this.border,wr(i,this.theme,this)))'],

    // ---- Pictures and charts ----
    ["what is on a picture, for those who can't see it", "p.src=i,p.width=l", "p.src=i,p.alt=pptxHooks.altOf(t),p.width=l"],
    ["a picture may be turned, round, framed or see-through", "g.src=a,g.controls=!0,s.append(g)}return s}", "g.src=a,g.controls=!0,s.append(g)}return pptxHooks.finishPicture(s,d,t)}"],
    ["a chart keeps what it was read from", 'i=Yn.get(n,["c:chartSpace","c:chart"]),', 'i=(this.chartSpace=Yn.get(n,["c:chartSpace"]),Yn.get(n,["c:chartSpace","c:chart"])),'],
    ["", "a=t.rotate,s=t.options,l=r.x", "a=t.rotate,s=pptxHooks.chartOptions(t),l=r.x"],
    ["colours, for the hooks", "t.init=function(t,e){return new NZ(t,e)}", "t.colorOf=function(t,e,n){return t?dr(ir(t,e,n)):\"\"},t.readColor=ir,t.init=function(t,e){return new NZ(t,e)}"],
];

const source = process.argv[2];
if (!source) throw new Error("Usage: pptx-preview.mjs <file of pptx-preview 1.0.7>");
let text = await readFile(source, "utf8");
for (const [why, from, to, times = 1] of PATCHES) {
    const found = text.split(from).length - 1;
    if (found !== times) throw new Error(`Found ${found} times instead of ${times}: ${why || from}\n${from}`);
    text = text.replaceAll(from, () => to);
}
await writeFile(join(dirname(fileURLToPath(import.meta.url)), "..", "boards/powerpoint-viewer/lib/pptx-preview.umd.js"), text);
console.log(`${PATCHES.length} patches`);
