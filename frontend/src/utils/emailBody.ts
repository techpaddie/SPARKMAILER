/** Clipboard and composer helpers. Sending still uses the API's own conversion. */

const ANY_HTML = /<\/?[a-z][\s\S]{0,40}>/i;

export function looksLikeHtml(value: string): boolean {
  return /<\/?(?:p|br|div|span|html|body|table|thead|tbody|tr|td|th|a|h[1-6]|ul|ol|li|img|strong|em|b|i|u|blockquote|style|head|font|center|hr|section|article|meta|link)\b/i.test(value);
}

export function isRichHtml(value: string): boolean {
  if (!value || !looksLikeHtml(value)) return false;
  return /<(table|img)\b/i.test(value);
}

/** Word, Google Docs, and LibreOffice paste HTML that is really a letter. */
export function isOfficeHtml(value: string): boolean {
  return /mso-|urn:schemas-microsoft-com|docs-internal-guid|google-docs|LibreOffice/i.test(value);
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function preserveSpaces(line: string): string {
  return escapeHtml(line).replace(/ {2,}/g, (run) => '&nbsp;'.repeat(run.length));
}

export function plainTextToEmailHtml(text: string): string {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const html = normalized
    .split('\n')
    .map((line) => (line.length === 0 ? '&nbsp;' : preserveSpaces(line)))
    .join('<br>\n');
  return `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.65;color:#1f2937">${html || '&nbsp;'}</div>`;
}

export function htmlToPlainText(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script,style,meta,link,noscript').forEach((node) => node.remove());
  const blocks = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'TR', 'BLOCKQUOTE']);
  let out = '';

  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += (node.textContent || '').replace(/[ \t\f\v]+/g, ' ');
      return;
    }
    if (!(node instanceof HTMLElement)) {
      node.childNodes.forEach(walk);
      return;
    }
    if (node.tagName === 'BR') {
      out += '\n';
      return;
    }
    const block = blocks.has(node.tagName);
    if (block && out.length > 0 && !out.endsWith('\n')) out += '\n';
    node.childNodes.forEach(walk);
    if (node.tagName === 'DIV' && !out.endsWith('\n')) out += '\n';
    if (block) out += '\n';
  };

  walk(doc.body);
  return out
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function sanitizeEmailHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script,iframe,object,embed,link,meta').forEach((node) => node.remove());
  doc.querySelectorAll('*').forEach((el) => {
    [...el.attributes].forEach((attr) => {
      const name = attr.name.toLowerCase();
      const value = attr.value.trim().toLowerCase();
      if (name.startsWith('on') || value.startsWith('javascript:')) el.removeAttribute(attr.name);
    });
  });
  return doc.body.innerHTML.trim();
}

export function normalizeNewlines(value: string): string {
  return value.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

/** Prefer the clipboard form that still has paragraph breaks. */
export function plainTextFromClipboard(html: string, text: string): string {
  const plain = normalizeNewlines(text);
  const fromHtml = html && ANY_HTML.test(html) ? htmlToPlainText(html) : '';
  if (plain.includes('\n')) return plain;
  if (fromHtml.includes('\n')) return fromHtml;
  return plain || fromHtml;
}
