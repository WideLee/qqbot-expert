import { Resvg } from '@resvg/resvg-js';
import type { PosterRenderer } from './types.js';

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function createResvgPosterRenderer(): PosterRenderer {
  return {
    renderSvgToPng(svg: string): Buffer {
      const resvg = new Resvg(svg, {
        fitTo: { mode: 'width', value: 760 },
        font: {
          loadSystemFonts: true,
          defaultFontFamily:
            process.platform === 'darwin'
              ? 'STHeiti'
              : process.platform === 'win32'
                ? 'Microsoft YaHei'
                : 'Noto Sans CJK SC',
        },
      });
      const rendered = resvg.render();
      const pngBuffer = Buffer.from(rendered.asPng());
      if (pngBuffer.length < 8 || !pngBuffer.subarray(0, 8).equals(PNG_MAGIC)) {
        throw new Error('Rendered poster buffer is not a valid PNG');
      }
      return pngBuffer;
    },
  };
}
