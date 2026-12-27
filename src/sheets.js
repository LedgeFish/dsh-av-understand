// Actual per-cell geometry from a storyboard result.
// storyboard's sheet.cellW/cellH is the smallest/base cell and can disagree with cells on a
// multi-tier or row-grown sheet. Each cell in sheet.cells[] carries its own rendered size.
export function sheetCellInfo(sheet) {
  const fallbackW = Number(sheet?.cellW) || 0;
  const fallbackH = Number(sheet?.cellH) || 0;
  const cells = [];
  for (const c of Array.isArray(sheet?.cells) ? sheet.cells : []) {
    const cell = Number(c?.i);
    const width = Number(c?.cell?.w) || fallbackW;
    const height = Number(c?.cell?.h) || fallbackH;
    if (!Number.isFinite(cell) || !(width > 0) || !(height > 0)) continue;
    cells.push({ cell, width, height });
  }
  cells.sort((a, b) => a.cell - b.cell);
  const first = cells[0];
  const cellW = first ? first.width : fallbackW;
  const cellH = first ? first.height : fallbackH;
  const cellUniform = cells.length > 0
    && cells.every((c) => c.width === cellW && c.height === cellH);
  return { cellW, cellH, cellUniform, cells };
}
