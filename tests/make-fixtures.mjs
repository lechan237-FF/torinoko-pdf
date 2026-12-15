import { PDFDocument, StandardFonts, rgb, PDFName, PDFHexString } from 'pdf-lib';
import { writeFileSync, readFileSync } from 'node:fs';
const dir = new URL('./fixtures/', import.meta.url);
const w = (n, b) => writeFileSync(new URL(n, dir), b);
// basic 5 pages with outline
{
  const doc = await PDFDocument.create();
  const f = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= 5; i++) {
    const p = doc.addPage([595, 842]);
    p.drawText(`Chapter ${i}`, { x: 60, y: 760, size: 28, font: f });
    p.drawText(`This is page ${i}. The quick brown fox jumps over the lazy dog.`, { x: 60, y: 700, size: 12, font: f });
    p.drawText(`Searchable keyword: torinoko${i}`, { x: 60, y: 680, size: 12, font: f, color: rgb(0.2, 0.2, 0.6) });
  }
  doc.setTitle('Sample document');
  w('basic.pdf', await doc.save());
}
// many pages
{
  const doc = await PDFDocument.create();
  const f = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= 1200; i++) {
    const p = doc.addPage([595, 842]);
    p.drawText(`Page ${i} of 1200`, { x: 60, y: 760, size: 20, font: f });
  }
  w('many-pages.pdf', await doc.save());
}
// rotated page
{
  const doc = await PDFDocument.create();
  const f = await doc.embedFont(StandardFonts.Helvetica);
  const p = doc.addPage([595, 842]);
  p.drawText('Rotated page text', { x: 60, y: 760, size: 20, font: f });
  p.setRotation({ type: 'degrees', angle: 90 });
  w('rotated.pdf', await doc.save());
}
writeFileSync(new URL('empty.pdf', dir), new Uint8Array());
writeFileSync(new URL('not-a-pdf.pdf', dir), 'This is plain text, not a PDF.');
const basic = readFileSync(new URL('basic.pdf', dir));
writeFileSync(new URL('truncated.pdf', dir), basic.subarray(0, Math.floor(basic.length * 0.6)));
// garbage after header
const g = Buffer.from(basic); for (let i = 300; i < 900; i++) g[i] = (i * 7) & 255; writeFileSync(new URL('corrupted.pdf', dir), g);
console.log('ok');
