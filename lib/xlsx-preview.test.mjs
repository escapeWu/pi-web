import assert from "node:assert/strict";
import test from "node:test";
import JSZip from "jszip";

async function loadSubject() {
  return import("./xlsx-preview.ts");
}

const NS = `xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"`;

async function workbook(sheets, { sharedStrings = "", styles = "", workbookPr = "" } = {}) {
  const zip = new JSZip();
  zip.file("xl/workbook.xml", `<workbook ${NS}>${workbookPr}<sheets>${sheets
    .map((s, i) => `<sheet name="${s.name}" sheetId="${i + 1}"${s.state ? ` state="${s.state}"` : ""} r:id="rId${i + 1}"/>`)
    .join("")}</sheets></workbook>`);
  zip.file("xl/_rels/workbook.xml.rels", `<Relationships>${sheets
    .map((s, i) => `<Relationship Id="rId${i + 1}" Type="x" Target="worksheets/sheet${i + 1}.xml"/>`)
    .join("")}</Relationships>`);
  if (sharedStrings) zip.file("xl/sharedStrings.xml", `<sst ${NS}>${sharedStrings}</sst>`);
  if (styles) zip.file("xl/styles.xml", `<styleSheet ${NS}>${styles}</styleSheet>`);
  sheets.forEach((s, i) => zip.file(`xl/worksheets/sheet${i + 1}.xml`, `<worksheet ${NS}>${s.xml}</worksheet>`));
  return zip.generateAsync({ type: "nodebuffer" });
}

test("reads shared and inline strings, numbers, booleans, and skips hidden sheets", async () => {
  const { parseXlsx } = await loadSubject();
  const data = await workbook(
    [
      {
        name: "客户",
        xml: `<sheetData>
          <row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>inline &amp; more</t></is></c></row>
          <row r="3"><c r="B3"><v>15.544000000000002</v></c><c r="C3" t="b"><v>1</v></c><c r="D3" s="1"/></row>
        </sheetData>`,
      },
      { name: "Hidden", state: "hidden", xml: `<sheetData/>` },
    ],
    { sharedStrings: `<si><t>奥琳</t></si>` },
  );
  const { sheets } = await parseXlsx(data);
  assert.equal(sheets.length, 1);
  const [sheet] = sheets;
  assert.equal(sheet.name, "客户");
  assert.equal(sheet.rows.length, 3);
  assert.equal(sheet.rows[0][0].text, "奥琳");
  assert.equal(sheet.rows[0][2].text, "inline & more");
  assert.equal(sheet.rows[1], undefined);
  assert.equal(sheet.rows[2][1].text, "15.544");
  assert.equal(sheet.rows[2][1].numeric, true);
  assert.equal(sheet.rows[2][2].text, "TRUE");
  assert.equal(sheet.columnCount, 3);
});

test("applies number formats: dates, percents, decimals, thousands, currency text", async () => {
  const { parseXlsx } = await loadSubject();
  const styles = `<numFmts count="3">
      <numFmt numFmtId="164" formatCode="0.00"/>
      <numFmt numFmtId="165" formatCode="&quot;¥&quot;#,##0.00"/>
      <numFmt numFmtId="166" formatCode="yyyy&quot;年&quot;m&quot;月&quot;d&quot;日&quot;"/>
    </numFmts>
    <cellXfs count="6">
      <xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="10"/><xf numFmtId="164"/><xf numFmtId="165"/><xf numFmtId="166"/>
    </cellXfs>`;
  const data = await workbook(
    [{
      name: "S",
      xml: `<sheetData><row r="1">
        <c r="A1" s="1"><v>45962</v></c>
        <c r="B1" s="2"><v>0.1234</v></c>
        <c r="C1" s="3"><v>3</v></c>
        <c r="D1" s="4"><v>1234567.891</v></c>
        <c r="E1" s="5"><v>45962</v></c>
        <c r="F1" s="0"><v>0.1</v></c>
      </row></sheetData>`,
    }],
    { styles },
  );
  const [{ rows }] = (await (await loadSubject()).parseXlsx(data)).sheets;
  assert.deepEqual(rows[0].map((c) => c.text), ["2025-11-01", "12.34%", "3.00", "¥1,234,567.89", "2025年11月1日", "0.1"]);
});

test("formats times and the 1904 date system", async () => {
  const { excelSerialToParts, parseXlsx } = await loadSubject();
  assert.deepEqual(excelSerialToParts(45962.5, false), { y: 2025, mo: 11, d: 1, h: 12, mi: 0, s: 0, weekday: 6 });
  assert.equal(excelSerialToParts(0, true).y, 1904);
  const data = await workbook(
    [{ name: "S", xml: `<sheetData><row r="1"><c r="A1" s="1"><v>0.75</v></c><c r="B1" s="2"><v>1</v></c></row></sheetData>` }],
    { styles: `<cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="20"/><xf numFmtId="14"/></cellXfs>`, workbookPr: `<workbookPr date1904="1"/>` },
  );
  const [{ rows }] = (await parseXlsx(data)).sheets;
  assert.equal(rows[0][0].text, "18:00");
  assert.equal(rows[0][1].text, "1904-01-02");
});

test("keeps merges and column widths and renders escaped HTML with tabs", async () => {
  const { parseXlsx, renderXlsxPreviewHtml } = await loadSubject();
  const data = await workbook([
    {
      name: "A&lt;b&gt;",
      xml: `<cols><col min="2" max="2" width="20" customWidth="1"/><col min="3" max="3" hidden="1"/></cols>
        <sheetData>
          <row r="1"><c r="A1" t="inlineStr"><is><t>&lt;script&gt;alert(1)&lt;/script&gt;</t></is></c></row>
          <row r="2"><c r="A2" t="inlineStr"><is><t>x</t></is></c><c r="B2" t="inlineStr"><is><t>hidden col neighbor</t></is></c><c r="C2" t="inlineStr"><is><t>gone</t></is></c></row>
        </sheetData>
        <mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells>`,
    },
    { name: "Two", xml: `<sheetData><row r="1"><c r="A1"><v>2</v></c></row></sheetData>` },
  ]);
  const html = renderXlsxPreviewHtml(await parseXlsx(data), "a.xlsx");
  assert.ok(html.includes(`colspan="2"`));
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(!html.includes("<script"));
  assert.ok(html.includes("A&lt;b&gt;"));
  assert.ok(html.includes(`width:145px`));
  assert.ok(!html.includes("gone"));
  assert.ok(html.includes(`id="s1"`));
  assert.ok(html.includes(">Two</label>"));
});

test("caps rows, ignores styled blank rows past the cap, and trims trailing blanks", async () => {
  const { XLSX_MAX_ROWS, parseXlsx } = await loadSubject();
  const rows = [];
  for (let r = 1; r <= XLSX_MAX_ROWS + 2; r++) {
    rows.push(`<row r="${r}"><c r="A${r}" t="inlineStr"><is><t>${r}</t></is></c></row>`);
  }
  const [capped] = (await parseXlsx(await workbook([{ name: "S", xml: `<sheetData>${rows.join("")}</sheetData>` }]))).sheets;
  assert.equal(capped.rows.length, XLSX_MAX_ROWS);
  assert.equal(capped.truncatedRows, true);

  const blanks = `<sheetData><row r="1"><c r="A1"><v>1</v></c></row><row r="2"><c r="A2" s="1"/></row><row r="9000"><c r="A9000" s="1"/></row></sheetData>`;
  const [trimmed] = (await parseXlsx(await workbook([{ name: "S", xml: blanks }]))).sheets;
  assert.equal(trimmed.rows.length, 1);
  assert.equal(trimmed.truncatedRows, false);
});

test("rejects a zip that is not a workbook", async () => {
  const { parseXlsx } = await loadSubject();
  const zip = new JSZip();
  zip.file("hello.txt", "hi");
  await assert.rejects(parseXlsx(await zip.generateAsync({ type: "nodebuffer" })), /xl\/workbook\.xml/);
  await assert.rejects(parseXlsx(Buffer.from("not a zip")));
});
