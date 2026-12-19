/** Ties a closure notice on a list page to the listing it sits in, so one closed job never closes its neighbour. */
import { CLOSED_MARKERS } from "../enrich/page.js";
import { decodeEntities } from "./entities.js";

/** Elements that hold one listing each on a list page. */
const CELL = new Set(["li", "tr", "article"]);

/** Elements that flow inside a line of text, so a notice split across them is still one notice. */
const INLINE = new Set(["b", "strong", "i", "em", "span", "u", "small", "mark", "font", "br", "wbr", "abbr", "time"]);

/** Link and heading text that names a page action rather than a job. */
const ACTION =
  /^(?:apply|share|back|save|view|home|menu|log ?in|sign ?in|email|print|search|see|all|careers?|jobs?)\b/i;

/** Words that introduce a notice without naming a job. */
const LEAD_IN =
  /\b(?:we(?:'|’)?re|we are|sorry|unfortunately|notice|status|note|this|the|that|but|and|we)\b|[^a-z0-9]+/gi;

interface Block {
  text: string;
  cell: number;
}

interface Label {
  text: string;
  cell: number;
  /** The block being read when this label opened. */
  block: number;
}

/** True when the text opens with the whole title, so "Senior QA Engineer" and "QA Engineer II" are not "QA Engineer". */
function names(text: string, title: string): boolean {
  const lowered = text.trim().toLowerCase();
  return lowered.startsWith(title) && !/^\s*[a-z0-9&+]/i.test(lowered.slice(title.length));
}

/** Splits a page into blocks of text, noting which listing each is in and every heading or link. */
function readBlocks(html: string): { blocks: Block[]; labels: Label[] } {
  const clean = html.replace(/<!--[\s\S]*?-->/g, " ").replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, " ");
  const blocks: Block[] = [{ text: "", cell: 0 }];
  const labels: Label[] = [];
  const cells: number[] = [0];
  let cellCount = 0;
  let label: { tag: string; text: string; block: number; cell: number } | null = null;
  const openBlock = () => {
    if (blocks.at(-1)!.text.trim()) blocks.push({ text: "", cell: cells.at(-1)! });
    else blocks.at(-1)!.cell = cells.at(-1)!;
  };
  for (const [, close, name, run] of clean.matchAll(/<(\/?)([a-z][a-z0-9]*)[^>]*>|([^<]+)/gi)) {
    if (run !== undefined) {
      const text = decodeEntities(run).replace(/\s+/g, " ");
      blocks.at(-1)!.text += text;
      if (label) label.text += text;
      continue;
    }
    const tag = name!.toLowerCase();
    if (CELL.has(tag)) {
      if (!close) cells.push(++cellCount);
      else if (cells.length > 1) cells.pop();
      openBlock();
    } else if (tag === "a" || /^h[1-6]$/.test(tag)) {
      // A heading breaks the line; a link does not, since a notice may follow it on the same one.
      if (tag !== "a") openBlock();
      if (!close && !label) label = { tag, text: "", block: blocks.length - 1, cell: cells.at(-1)! };
      else if (close && label?.tag === tag) {
        const text = label.text.trim();
        if (text && !ACTION.test(text)) labels.push({ text, cell: label.cell, block: label.block });
        label = null;
      }
    } else if (!INLINE.has(tag)) openBlock();
  }
  return { blocks, labels };
}

/** The closure notice that belongs to the listing with this title, or null when every notice on the page belongs to another listing or to none that can be told. */
export function closureForTitle(html: string, title: string): string | null {
  const wanted = title.replace(/\s+/g, " ").trim().toLowerCase();
  const { blocks, labels } = readBlocks(html);
  for (const [index, block] of blocks.entries()) {
    const text = block.text.toLowerCase();
    for (const marker of CLOSED_MARKERS) {
      for (let at = text.indexOf(marker); at >= 0; at = text.indexOf(marker, at + 1)) {
        // The nearest heading or link before the notice, in the same listing, names the job it is about.
        const owner = labels
          .filter(
            (l) =>
              l.cell === block.cell &&
              (l.block < index || (l.block === index && text.indexOf(l.text.toLowerCase()) < at)),
          )
          .at(-1);
        if (owner) {
          if (names(owner.text, wanted)) return marker;
          continue;
        }
        // With no heading or link, the listing's own words decide, then the words on the notice's own line.
        const before = text.slice(0, at);
        const listing = block.cell
          ? blocks
              .slice(0, index)
              .filter((b) => b.cell === block.cell)
              .map((b) => b.text)
              .join(" ") + before
          : before;
        if (listing.replace(LEAD_IN, "")) {
          if (names(listing, wanted)) return marker;
          continue;
        }
        // A bare notice outside any listing is the page's own, so it speaks for the one job the page names next.
        const next = labels.find((l) => l.block >= index);
        if (!block.cell && next && names(next.text, wanted)) return marker;
      }
    }
  }
  return null;
}
