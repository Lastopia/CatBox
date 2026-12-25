import katex from "katex";

export type ConceptCard = {
  id: string;
  title: string;
  type?: string;
  link?: string;
  html: string;
};

export type LinkCard = {
  id: string;
  title: string;
  type?: string;
  date?: string;
  authors?: string;
  link?: string;
  html: string;
};

type RenderOptions = {
  resolveImage?: (src: string) => string | undefined;
};

const cardLibraryHeading = /^##\s+概念卡片库\s*$/m;
const cardHeading = /^###\s+\[\[card:([^\]]+)\]\]\s*$/gm;
const linkCardHeading = /^##\s+(.+)$/gm;

function stripFrontmatter(markdown: string) {
  return markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
}

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function renderMath(formula: string, displayMode = false) {
  return katex.renderToString(formula.trim(), {
    displayMode,
    throwOnError: false,
    strict: false,
  });
}

function renderTextInline(markdown: string) {
  return escapeHtml(markdown)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\[([^\]]+)\]\(([^)\s]*)\)/g, (_match, label, href) => {
      return `<a href="${href || "#"}">${label}</a>`;
    });
}

function renderInline(markdown: string) {
  const mathPlaceholders: string[] = [];
  const withPlaceholders = markdown.replace(/(^|[^\\])\$([^$\n]+?)\$/g, (_match, prefix, formula) => {
    const token = `\u0000MATH${mathPlaceholders.length}\u0000`;
    mathPlaceholders.push(renderMath(formula));
    return `${prefix}${token}`;
  });

  const formatted = renderTextInline(withPlaceholders);
  return formatted.replace(/\u0000MATH(\d+)\u0000/g, (_match, idx) => mathPlaceholders[Number(idx)] ?? "");
}

function renderDisplayMath(formula: string) {
  return renderMath(formula, true);
}

function renderImage(src: string, alt: string, options: RenderOptions) {
  const resolvedSrc = options.resolveImage?.(src) ?? src;
  return `<figure><img src="${escapeHtml(resolvedSrc)}" alt="${escapeHtml(alt)}" loading="lazy" /></figure>`;
}

function renderSimpleMarkdown(markdown: string, options: RenderOptions = {}) {
  const lines = markdown.trim().split(/\r?\n/);
  const blocks: string[] = [];
  let paragraph: string[] = [];
  let list: string[] = [];
  let orderedList: string[] = [];
  let quote: string[] = [];
  let displayMath: string[] | null = null;

  const flushParagraph = () => {
    if (paragraph.length === 0) return;
    blocks.push(`<p>${renderInline(paragraph.join(" "))}</p>`);
    paragraph = [];
  };

  const flushList = () => {
    if (list.length === 0) return;
    blocks.push(`<ul>${list.map((item) => `<li>${renderInline(item)}</li>`).join("")}</ul>`);
    list = [];
  };

  const flushOrderedList = () => {
    if (orderedList.length === 0) return;
    blocks.push(`<ol>${orderedList.map((item) => `<li>${renderInline(item)}</li>`).join("")}</ol>`);
    orderedList = [];
  };

  const flushQuote = () => {
    if (quote.length === 0) return;
    blocks.push(`<blockquote><p>${renderInline(quote.join(" "))}</p></blockquote>`);
    quote = [];
  };

  const flushOpenBlocks = () => {
    flushParagraph();
    flushList();
    flushOrderedList();
    flushQuote();
  };

  for (const line of lines) {
    const trimmed = line.trim();

    if (displayMath) {
      if (trimmed === "$$") {
        blocks.push(renderDisplayMath(displayMath.join("\n")));
        displayMath = null;
      } else {
        displayMath.push(line);
      }
      continue;
    }

    if (!trimmed) {
      flushOpenBlocks();
      continue;
    }

    const oneLineMath = trimmed.match(/^\$\$\s*([\s\S]+?)\s*\$\$$/);
    if (oneLineMath) {
      flushOpenBlocks();
      blocks.push(renderDisplayMath(oneLineMath[1]));
      continue;
    }

    if (trimmed === "$$") {
      flushOpenBlocks();
      displayMath = [];
      continue;
    }

    const headingMatch = trimmed.match(/^(#{3,6})\s+(.+)$/);
    const imageMatch = trimmed.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    const wikilinkImageMatch = trimmed.match(/^!\[\[([^\]]+)\]\]$/);
    const listMatch = trimmed.match(/^[-*]\s+(.+)$/);
    const orderedListMatch = trimmed.match(/^\d+\.\s+(.+)$/);
    const quoteMatch = trimmed.match(/^>\s?(.+)$/);

    if (headingMatch) {
      flushOpenBlocks();
      const level = headingMatch[1].length;
      blocks.push(`<h${level}>${renderInline(headingMatch[2])}</h${level}>`);
      continue;
    }

    if (imageMatch) {
      flushOpenBlocks();
      blocks.push(renderImage(imageMatch[2].trim(), imageMatch[1].trim(), options));
      continue;
    }

    if (wikilinkImageMatch) {
      flushOpenBlocks();
      const src = wikilinkImageMatch[1].trim();
      blocks.push(renderImage(src, src, options));
      continue;
    }

    if (listMatch) {
      flushParagraph();
      flushOrderedList();
      flushQuote();
      list.push(listMatch[1]);
      continue;
    }

    if (orderedListMatch) {
      flushParagraph();
      flushList();
      flushQuote();
      orderedList.push(orderedListMatch[1]);
      continue;
    }

    if (quoteMatch) {
      flushParagraph();
      flushList();
      flushOrderedList();
      quote.push(quoteMatch[1]);
      continue;
    }

    flushList();
    flushOrderedList();
    flushQuote();
    paragraph.push(trimmed);
  }

  if (displayMath) {
    blocks.push(renderDisplayMath(displayMath.join("\n")));
  }

  flushOpenBlocks();

  return blocks.join("");
}

function readFields(lines: string[]) {
  const fields: Record<string, string> = {};
  const contentLines: string[] = [];
  let readingFields = true;

  for (const line of lines) {
    const fieldMatch = line.match(/^([A-Za-z][A-Za-z0-9_-]*|[\u4e00-\u9fff]+)\s*:\s*(.*)$/);

    if (readingFields && fieldMatch) {
      fields[fieldMatch[1].toLowerCase()] = fieldMatch[2].trim();
      continue;
    }

    if (readingFields && line.trim() === "") {
      readingFields = false;
      continue;
    }

    readingFields = false;
    contentLines.push(line);
  }

  return { fields, contentLines };
}

function parseCardBody(body: string, fallbackTitle: string, options: RenderOptions = {}) {
  const { fields, contentLines } = readFields(body.trim().split(/\r?\n/));

  return {
    title: fields.title || fields["标题"] || fallbackTitle,
    type: fields.type || fields["类型"],
    link: fields.link || fields.url || fields["链接"],
    html: renderSimpleMarkdown(contentLines.join("\n"), options),
  };
}

export function parseConceptCards(markdown: string, options: RenderOptions = {}): ConceptCard[] {
  const content = stripFrontmatter(markdown);
  const headingMatch = content.match(cardLibraryHeading);
  if (!headingMatch || headingMatch.index === undefined) return [];

  const libraryStart = headingMatch.index + headingMatch[0].length;
  const rest = content.slice(libraryStart);
  const nextHeading = rest.search(/^##\s+/m);
  const library = nextHeading === -1 ? rest : rest.slice(0, nextHeading);
  const matches = [...library.matchAll(cardHeading)];

  return matches.map((match, index) => {
    const next = matches[index + 1];
    const id = match[1].trim();
    const bodyStart = (match.index ?? 0) + match[0].length;
    const bodyEnd = next?.index ?? library.length;
    const parsed = parseCardBody(library.slice(bodyStart, bodyEnd), id, options);

    return {
      id,
      ...parsed,
    };
  });
}

export function parseLinkCards(markdown: string, options: RenderOptions = {}): LinkCard[] {
  const content = stripFrontmatter(markdown);
  const matches = [...content.matchAll(linkCardHeading)];

  return matches.map((match, index) => {
    const next = matches[index + 1];
    const id = match[1].trim();
    const bodyStart = (match.index ?? 0) + match[0].length;
    const bodyEnd = next?.index ?? content.length;
    const body = content.slice(bodyStart, bodyEnd);
    const { fields, contentLines } = readFields(body.trim().split(/\r?\n/));

    return {
      id,
      title: id,
      type: fields.type || fields["类型"],
      date: fields.date || fields.published || fields.publishedat || fields["发表时间"] || fields["发表时间点"] || fields["时间"],
      authors: fields.authors || fields.author || fields["作者"],
      link: fields.link || fields.url || fields["链接"],
      html: renderSimpleMarkdown(contentLines.join("\n"), options),
    };
  });
}

export type CardKind = "keyword" | "concept" | "paper";

export function cardKind(type?: string): CardKind {
  const value = type ?? "";
  if (value.includes("关键词")) return "keyword";
  if (value.includes("概念")) return "concept";
  if (value.includes("论文")) return "paper";
  return "paper";
}

function stripUnlinkedSource(markdown: string) {
  return markdown.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]+`/g, "");
}

export function cardsReferencedByNote(markdown: string, cards: LinkCard[]) {
  const source = stripUnlinkedSource(markdown);
  const pattern = /(^|[^!])\[([^\]]+)\]\(([^)]*)\)/g;
  const hits: LinkCard[] = [];
  const seen = new Set<string>();
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(source)) !== null) {
    const text = match[2].trim().toLowerCase();
    const href = match[3].trim().toLowerCase();
    const card = cards.find((item) => {
      const id = item.id.trim().toLowerCase();
      const link = (item.link ?? "").trim().toLowerCase();
      return text === id || (link !== "" && href === link);
    });

    if (!card || seen.has(card.id)) continue;
    seen.add(card.id);
    hits.push(card);
  }

  return hits;
}
