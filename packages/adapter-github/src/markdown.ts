/**
 * GitHub-specific format conversion using AST-based parsing.
 *
 * GitHub uses GitHub Flavored Markdown (GFM) which is very close to standard markdown.
 * This converter primarily passes through standard markdown, with special handling for:
 * - @mentions (user references)
 * - #refs (issue/PR references)
 * - SHA references (commit links)
 * - Preserving safe HTTPS destinations from images/links (uploaded files etc.)
 */

import {
  type AdapterPostableMessage,
  BaseFormatConverter,
  parseMarkdown,
  type Root,
  stringifyMarkdown,
  toPlainText,
} from "chat";

/**
 * Validate and normalize a Markdown URL for inclusion in plain text.
 * Only safe HTTPS URLs without credentials are returned.
 */
function safeGitHubMarkdownUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > 2048) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
    return null;
  }
  return parsed.href;
}

/**
 * Extract unique safe HTTPS URLs from link/image/definition nodes in the AST.
 */
function extractSafeUrls(formatted: Root): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  const stack: unknown[] = [formatted];
  let visited = 0;
  while (stack.length > 0 && urls.length < 32 && visited < 10000) {
    const node = stack.pop();
    visited += 1;
    if (node && typeof node === "object") {
      const n = node as { type?: string; url?: string; children?: unknown[] };
      if (
        n.type === "link" ||
        n.type === "image" ||
        n.type === "definition"
      ) {
        const url = safeGitHubMarkdownUrl(n.url);
        if (url && !seen.has(url)) {
          seen.add(url);
          urls.push(url);
        }
      }
      if (Array.isArray(n.children)) {
        for (let index = n.children.length - 1; index >= 0; index -= 1) {
          stack.push(n.children[index]);
        }
      }
    }
  }
  return urls;
}

/**
 * Produce plain text that includes safe HTTPS destinations dropped by the
 * shared toPlainText converter (e.g. uploaded file image URLs).
 */
function normalizedGitHubCommentText(formatted: Root): string {
  const plainText = toPlainText(formatted);
  const urls = extractSafeUrls(formatted);
  const missingUrls = urls.filter((url) => !plainText.includes(url));
  if (missingUrls.length === 0) return plainText;
  return [plainText, ...missingUrls].filter(Boolean).join("\n");
}

export class GitHubFormatConverter extends BaseFormatConverter {
  /**
   * GitHub uses standard GFM, so we can use remark-stringify directly.
   * We just need to ensure @mentions are preserved.
   */
  fromAst(ast: Root): string {
    // Use standard markdown stringification
    // remark-stringify handles GFM well
    return stringifyMarkdown(ast).trim();
  }

  /**
   * Parse GitHub markdown into an AST.
   * GitHub uses standard GFM, so we use the standard parser.
   */
  toAst(markdown: string): Root {
    return parseMarkdown(markdown);
  }

  /**
   * Override parseIncoming so that Message.text retains safe HTTPS destinations
   * from images and links (GitHub uploaded files appear as Markdown images).
   */
  override parseIncoming(platformText: string): { formatted: Root; text: string } {
    const result = super.parseIncoming(platformText);
    return {
      formatted: result.formatted,
      text: normalizedGitHubCommentText(result.formatted),
    };
  }

  /**
   * Override renderPostable to handle @mentions in plain strings.
   * GitHub @mentions are already in the correct format (@username).
   */
  override renderPostable(message: AdapterPostableMessage): string {
    if (typeof message === "string") {
      return message;
    }
    if ("raw" in message) {
      return message.raw;
    }
    if ("markdown" in message) {
      return this.fromMarkdown(message.markdown);
    }
    if ("ast" in message) {
      return this.fromAst(message.ast);
    }
    // Handle cards via base class
    return super.renderPostable(message);
  }
}
