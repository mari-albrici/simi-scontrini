const encoder = new TextEncoder();
const sheetType = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
const relationships = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const sheetNamespace = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';

function xml(value) {
  return String(value ?? '').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, '')
    .replace(/[&<>"']/g, character => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&apos;'}[character]));
}

function textCell(value) {
  return '<c t="inlineStr"><is><t xml:space="preserve">' + xml(value) + '</t></is></c>';
}

const crcTable = Uint32Array.from({length: 256}, (_, index) => {
  let crc = index;
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  return crc;
});

function zip(files) {
  const parts = [];
  const directory = [];
  let offset = 0;
  let directorySize = 0;
  for (const [path, content] of Object.entries(files)) {
    const name = encoder.encode(path);
    const data = encoder.encode(content);
    let crc = 0xffffffff;
    for (const byte of data) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
    crc = (crc ^ 0xffffffff) >>> 0;

    const entry = new DataView(new ArrayBuffer(30));
    entry.setUint32(0, 0x04034b50, true);
    entry.setUint16(4, 20, true);
    entry.setUint16(12, 33, true);
    entry.setUint32(14, crc, true);
    entry.setUint32(18, data.length, true);
    entry.setUint32(22, data.length, true);
    entry.setUint16(26, name.length, true);

    const index = new DataView(new ArrayBuffer(46));
    index.setUint32(0, 0x02014b50, true);
    index.setUint16(4, 20, true);
    new Uint8Array(index.buffer).set(new Uint8Array(entry.buffer, 4, 26), 6);
    index.setUint32(42, offset, true);

    parts.push(entry.buffer, name, data);
    directory.push(index.buffer, name);
    offset += entry.byteLength + name.length + data.length;
    directorySize += index.byteLength + name.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, directory.length / 2, true);
  end.setUint16(10, directory.length / 2, true);
  end.setUint32(12, directorySize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...directory, end.buffer]);
}

function receiptsWorkbook(receipts, origin) {
  const columns = ['Data spesa', 'Email dipendente', 'Tipo di spesa', 'Importo (€)', 'Pagamento', 'Ultime 4 cifre', 'Stato', 'Note', 'Allegato'];
  const files = {};
  const links = [];
  const rows = receipts.map((receipt, index) => {
    const row = index + 2;
    const date = Date.parse(receipt.day + 'T00:00:00Z') / 86400000 + 25569;
    const status = receipt.status.charAt(0).toUpperCase() + receipt.status.slice(1);
    const link = origin + '/api/receipts/' + encodeURIComponent(receipt.id) + '/file';
    links.push('<Relationship Id="rId' + row + '" Type="' + relationships + '/hyperlink" Target="' + xml(link) + '" TargetMode="External"/>');
    return '<row r="' + row + '">' + [
      '<c s="1"><v>' + date + '</v></c>',
      textCell(receipt.email),
      textCell(receipt.category),
      '<c s="2"><v>' + receipt.cents / 100 + '</v></c>',
      textCell(receipt.payment === 'carta' ? 'Carta' : 'Contanti'),
      textCell(receipt.last_four),
      textCell(status),
      textCell(receipt.notes),
      textCell('Scarica scontrino')
    ].join('') + '</row>';
  });
  files['[Content_Types].xml'] = '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="' + sheetType + '.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="' + sheetType + '.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="' + sheetType + '.styles+xml"/></Types>';
  const rels = content => '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + content + '</Relationships>';
  files['_rels/.rels'] = rels('<Relationship Id="rId1" Type="' + relationships + '/officeDocument" Target="xl/workbook.xml"/>');
  files['xl/workbook.xml'] = '<workbook xmlns="' + sheetNamespace + '" xmlns:r="' + relationships + '"><sheets><sheet name="Scontrini" sheetId="1" r:id="rId1"/></sheets></workbook>';
  files['xl/_rels/workbook.xml.rels'] = rels('<Relationship Id="rId1" Type="' + relationships + '/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="' + relationships + '/styles" Target="styles.xml"/>');
  files['xl/styles.xml'] = '<styleSheet xmlns="' + sheetNamespace + '"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" xfId="0"/><xf numFmtId="14" xfId="0" applyNumberFormat="1"/><xf numFmtId="4" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
  const widths = [15, 34, 24, 15, 14, 16, 15, 40, 22];
  const columnWidths = widths.map((width, index) => '<col min="' + (index + 1) + '" max="' + (index + 1) + '" width="' + width + '" customWidth="1"/>').join('');
  const hyperlinks = links.length ? '<hyperlinks>' + links.map((_, index) => '<hyperlink ref="I' + (index + 2) + '" r:id="rId' + (index + 2) + '"/>').join('') + '</hyperlinks>' : '';
  files['xl/worksheets/sheet1.xml'] = '<worksheet xmlns="' + sheetNamespace + '" xmlns:r="' + relationships + '"><cols>' + columnWidths + '</cols><sheetData><row r="1">' + columns.map(textCell).join('') + '</row>' + rows.join('') + '</sheetData><autoFilter ref="A1:I' + (rows.length + 1) + '"/>' + hyperlinks + '</worksheet>';
  if (links.length) files['xl/worksheets/_rels/sheet1.xml.rels'] = rels(links.join(''));
  return zip(files);
}
