export type BodyFormat = 'text' | 'html';

const HTML_TAG =
  /<\/?(?:p|br|div|span|html|body|table|thead|tbody|tr|td|th|a|h[1-6]|ul|ol|li|img|strong|em|b|i|u|blockquote|style|head|font|center|hr|section|article|meta|link)\b/i;

export function looksLikeHtml(value: string): boolean {
  return HTML_TAG.test(value);
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Keep runs of spaces that HTML would otherwise collapse. */
function preserveSpaces(line: string): string {
  return escapeHtml(line).replace(/ {2,}/g, (run) => '&nbsp;'.repeat(run.length));
}

/**
 * Turn the text the user typed into HTML that keeps the same line breaks,
 * blank lines, and paragraph spacing.
 */
export function plainTextToEmailHtml(text: string): string {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const html = normalized
    .split('\n')
    .map((line) => (line.length === 0 ? '&nbsp;' : preserveSpaces(line)))
    .join('<br>\n');
  return `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.65;color:#1f2937">${html || '&nbsp;'}</div>`;
}

export function htmlToPlainText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<\/div>/gi, '\n')
    .replace(/<\/h[1-6]>/gi, '\n\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<\/li>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function resolveCampaignMessage(input: {
  customBody?: string | null;
  bodyFormat?: string | null;
  templateHtml?: string | null;
}): { html: string; text: string } {
  const custom = input.customBody?.replace(/^\uFEFF/, '').trim() ?? '';
  const template = input.templateHtml?.trim() ?? '';
  const source = custom || template;
  if (!source) {
    return { html: '<p>No content</p>', text: 'No content' };
  }

  const format: BodyFormat = custom
    ? input.bodyFormat === 'html' || (input.bodyFormat !== 'text' && looksLikeHtml(custom))
      ? 'html'
      : 'text'
    : 'html';

  if (format === 'text') {
    const plain = custom.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    return { html: plainTextToEmailHtml(plain), text: plain };
  }

  return { html: source, text: htmlToPlainText(source) || source };
}
