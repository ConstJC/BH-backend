/**
 * One shared layout for every email, so they all look alike.
 * Table-based with inline styles, because email apps ignore most modern CSS.
 */

export interface EmailContent {
  /** Short line shown in the inbox list, next to the subject. */
  preheader: string;
  heading: string;
  /** Plain text paragraphs. Values are escaped; use `html` for rich text. */
  paragraphs: Array<string | { html: string }>;
  button?: { label: string; url: string };
  /** Small print under the button, e.g. when the link expires. */
  note?: string;
  /** Extra facts shown in a highlighted box, e.g. the property group and role. */
  details?: Array<{ label: string; value: string }>;
  /** Tone of the button and accent. */
  tone?: 'brand' | 'danger';
  /**
   * Absolute URL of the BHouse logo. Mail apps cannot load relative paths, so
   * without this the header falls back to the text name only.
   */
  logoUrl?: string;
}

const BRAND = 'BHouse';
const COLORS = {
  brand: '#0f766e',
  brandDark: '#115e59',
  danger: '#b91c1c',
  text: '#1e293b',
  muted: '#64748b',
  border: '#e2e8f0',
  page: '#f1f5f9',
  card: '#ffffff',
  tint: '#f0fdfa',
};
const FONT =
  "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderEmail(content: EmailContent): {
  html: string;
  text: string;
} {
  const accent = content.tone === 'danger' ? COLORS.danger : COLORS.brand;
  const year = new Date().getFullYear();

  const logo = content.logoUrl
    ? `<img src="${escapeHtml(content.logoUrl)}" alt="${BRAND}" height="40" style="display:block;height:40px;width:auto;border:0;">`
    : BRAND;

  const paragraphs = content.paragraphs
    .map((p) => {
      const body = typeof p === 'string' ? escapeHtml(p) : p.html;
      return `<p style="margin:0 0 16px;font-size:16px;line-height:24px;color:${COLORS.text};">${body}</p>`;
    })
    .join('');

  const details = content.details?.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 24px;background:${COLORS.tint};border:1px solid ${COLORS.border};border-radius:8px;">
        <tr><td style="padding:14px 18px;">
          ${content.details
            .map(
              (d) =>
                `<p style="margin:0;padding:3px 0;font-size:14px;line-height:20px;color:${COLORS.muted};">${escapeHtml(d.label)}: <strong style="color:${COLORS.text};">${escapeHtml(d.value)}</strong></p>`,
            )
            .join('')}
        </td></tr>
      </table>`
    : '';

  const button = content.button
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 24px;">
        <tr><td align="center" bgcolor="${accent}" style="border-radius:8px;">
          <a href="${escapeHtml(content.button.url)}" target="_blank" style="display:inline-block;padding:14px 28px;font-family:${FONT};font-size:16px;font-weight:600;line-height:20px;color:#ffffff;text-decoration:none;border-radius:8px;">${escapeHtml(content.button.label)}</a>
        </td></tr>
      </table>
      <p style="margin:0 0 4px;font-size:13px;line-height:20px;color:${COLORS.muted};">Button not working? Copy and paste this link into your browser:</p>
      <p style="margin:0 0 20px;font-size:13px;line-height:20px;word-break:break-all;"><a href="${escapeHtml(content.button.url)}" style="color:${accent};">${escapeHtml(content.button.url)}</a></p>`
    : '';

  const note = content.note
    ? `<p style="margin:0;padding-top:16px;border-top:1px solid ${COLORS.border};font-size:13px;line-height:20px;color:${COLORS.muted};">${escapeHtml(content.note)}</p>`
    : '';

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<title>${escapeHtml(content.heading)}</title>
</head>
<body style="margin:0;padding:0;background:${COLORS.page};font-family:${FONT};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${escapeHtml(content.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${COLORS.page};">
  <tr><td align="center" style="padding:32px 16px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">
      <tr><td style="padding:0 4px 16px;font-family:${FONT};font-size:20px;font-weight:700;color:${COLORS.brandDark};">${logo}</td></tr>
      <tr><td style="background:${COLORS.card};border:1px solid ${COLORS.border};border-top:4px solid ${accent};border-radius:12px;padding:32px 28px;font-family:${FONT};">
        <h1 style="margin:0 0 20px;font-size:24px;line-height:32px;font-weight:700;color:${COLORS.text};">${escapeHtml(content.heading)}</h1>
        ${paragraphs}
        ${details}
        ${button}
        ${note}
      </td></tr>
      <tr><td style="padding:20px 8px 0;text-align:center;font-family:${FONT};font-size:12px;line-height:18px;color:${COLORS.muted};">
        You received this email because of activity on your ${BRAND} account.<br>
        &copy; ${year} ${BRAND}
      </td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`;

  const text = [
    content.heading,
    '',
    ...content.paragraphs.map((p) =>
      typeof p === 'string' ? p : p.html.replace(/<[^>]+>/g, ''),
    ),
    ...(content.details?.map((d) => `${d.label}: ${d.value}`) ?? []),
    ...(content.button
      ? ['', `${content.button.label}: ${content.button.url}`]
      : []),
    ...(content.note ? ['', content.note] : []),
    '',
    `${BRAND}`,
  ].join('\n');

  return { html, text };
}
