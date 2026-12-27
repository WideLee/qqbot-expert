export interface PosterContentInput {
  titlePrefix: string;
  groupName: string;
  dateLabel: string;
  headline: string;
  tldr: string;
  highlights: string[];
  actionItems: string[];
  mood: string;
  messageCount: number;
  participantCount: number;
  model: string;
}

function escapeXml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function wrapText(text: string, maxChars: number): string[] {
  const result: string[] = [];
  let line = '';
  for (const ch of text) {
    line += ch;
    if (line.length >= maxChars) {
      result.push(line);
      line = '';
    }
  }
  if (line) result.push(line);
  return result;
}

export function buildSummaryPosterSvg(input: PosterContentInput): string {
  const width = 760;
  const height = 1020;

  const tldrLines = wrapText(input.tldr, 24).slice(0, 4);
  const headlineLines = wrapText(input.headline, 15).slice(0, 2);

  let y = 390;
  const tldrSvg = tldrLines
    .map((line) => {
      const node = `<text x="72" y="${y}" font-family="STHeiti, PingFang SC, Hiragino Sans GB, sans-serif" font-size="22" fill="#3B3E45">${escapeXml(line)}</text>`;
      y += 34;
      return node;
    })
    .join('\n');

  let hy = Math.max(y + 42, 540);
  const highlightsSvg = input.highlights
    .slice(0, 3)
    .map((item, idx) => {
      const lines = wrapText(item, 22).slice(0, 2);
      const cardHeight = 46 + lines.length * 28;
      const textNodes = lines
        .map(
          (l, li) =>
            `<text x="112" y="${hy + 42 + li * 28}" font-family="STHeiti, PingFang SC, Hiragino Sans GB, sans-serif" font-size="20" fill="#1A1C1F">${escapeXml(l)}</text>`,
        )
        .join('\n');
      const block = `
        <rect x="72" y="${hy}" width="616" height="${cardHeight}" rx="14" fill="#F5F7FA" stroke="#E4E4E5" stroke-width="1"/>
        <circle cx="92" cy="${hy + 34}" r="10" fill="#0099FF"/>
        <text x="92" y="${hy + 39}" text-anchor="middle" font-family="STHeiti, sans-serif" font-size="13" font-weight="bold" fill="#FFFFFF">${idx + 1}</text>
        ${textNodes}
      `;
      hy += cardHeight + 16;
      return block;
    })
    .join('\n');

  const headlineSvg = headlineLines
    .map(
      (line, idx) =>
        `<text x="72" y="${250 + idx * 54}" font-family="STHeiti, PingFang SC, Hiragino Sans GB, sans-serif" font-size="40" font-weight="bold" fill="#1A1C1F">${escapeXml(line)}</text>`,
    )
    .join('\n');

  const footerTop = 890;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="${width}" height="${height}" fill="#F5F5F7"/>
  <rect x="32" y="32" width="696" height="956" rx="24" fill="#FFFFFF" stroke="#E4E4E5" stroke-width="2"/>
  <rect x="32" y="32" width="696" height="12" rx="6" fill="#0099FF"/>

  <text x="72" y="102" font-family="STHeiti, PingFang SC, sans-serif" font-size="20" font-weight="bold" fill="#0099FF">${escapeXml(input.titlePrefix)}</text>
  <text x="688" y="102" text-anchor="end" font-family="STHeiti, PingFang SC, sans-serif" font-size="18" fill="#6A6B6D">${escapeXml(input.dateLabel)}</text>

  <text x="72" y="156" font-family="STHeiti, PingFang SC, sans-serif" font-size="26" font-weight="bold" fill="#1A1C1F">${escapeXml(input.groupName)}</text>
  <line x1="72" y1="184" x2="688" y2="184" stroke="#EDEDED" stroke-width="2"/>

  ${headlineSvg}
  ${tldrSvg}

  <text x="72" y="${Math.max(y + 14, 512)}" font-family="STHeiti, PingFang SC, sans-serif" font-size="18" font-weight="bold" fill="#6A6B6D">核心要点</text>
  ${highlightsSvg}

  <line x1="72" y1="${footerTop - 24}" x2="688" y2="${footerTop - 24}" stroke="#EDEDED" stroke-width="2"/>
  <text x="72" y="${footerTop + 14}" font-family="STHeiti, PingFang SC, sans-serif" font-size="20" font-weight="bold" fill="#1A1C1F">${input.messageCount} 条消息</text>
  <text x="230" y="${footerTop + 14}" font-family="STHeiti, PingFang SC, sans-serif" font-size="20" font-weight="bold" fill="#1A1C1F">${input.participantCount} 位成员</text>
  <text x="390" y="${footerTop + 14}" font-family="STHeiti, PingFang SC, sans-serif" font-size="20" fill="#6A6B6D">氛围：${escapeXml(input.mood)}</text>
  <text x="72" y="${footerTop + 54}" font-family="STHeiti, PingFang SC, sans-serif" font-size="15" fill="#888888">由 QQBot 群聊总结助手自动生成 · 模型 ${escapeXml(input.model)}</text>
</svg>`;
}
