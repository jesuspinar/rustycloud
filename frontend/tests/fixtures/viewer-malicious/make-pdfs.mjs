// Writes the PDF security fixtures next to this script (specs/004-file-preview-viewer quickstart
// §7). Each is a minimal one-page PDF 1.4 with a Helvetica text line; the xref offsets are
// computed here rather than typed by hand. Run: `node tests/fixtures/viewer-malicious/make-pdfs.mjs`.

import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/** Builds a PDF from object bodies (object n is `objects[n - 1]`); object 1 is the catalog. */
function pdf(objects) {
  let out = "%PDF-1.4\n%\xe2\xe3\xcf\xd3\n";
  const offsets = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, "latin1"));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

function stream(text) {
  const content = `BT /F1 14 Tf 40 760 Td (${text}) Tj ET`;
  return `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
}

const FONT = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";

/** A page (object 3) with optional extra page entries, its content (4) and font (5). */
function page(text, extra = "") {
  return [
    `<< /Type /Pages /Kids [3 0 R] /Count 1 >>`,
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> ${extra}>>`,
    stream(text),
    FONT,
  ];
}

const files = {
  // Document-level JavaScript run on open: must never execute.
  "js-openaction.pdf": pdf([
    "<< /Type /Catalog /Pages 2 0 R /OpenAction 6 0 R >>",
    ...page("js-openaction.pdf: no alert may appear"),
    "<< /S /JavaScript /JS (app.alert\\('openaction'\\); this.submitForm\\('https://example.org/'\\);) >>",
  ]),
  // A link whose action is a javascript: URI: must not become clickable.
  "js-link.pdf": pdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    ...page("js-link.pdf: the box below must not be a link", "/Annots [6 0 R] "),
    "<< /Type /Annot /Subtype /Link /Rect [40 600 300 640] /Border [0 0 1] /A << /S /URI /URI (javascript:alert\\(1\\)) >> >>",
  ]),
  // An ordinary web link: must open in a new tab without an opener or referrer.
  "web-link.pdf": pdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    ...page("web-link.pdf: the box below links to example.org", "/Annots [6 0 R] "),
    "<< /Type /Annot /Subtype /Link /Rect [40 600 300 640] /Border [0 0 1] /A << /S /URI /URI (https://example.org/) >> >>",
  ]),
  // An AcroForm text field with a JavaScript keystroke action: drawn, never editable or run.
  "form.pdf": pdf([
    "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [6 0 R] >> >>",
    ...page("form.pdf: the field below must not be editable", "/Annots [6 0 R] "),
    "<< /Type /Annot /Subtype /Widget /FT /Tx /T (name) /V (read only here) /Rect [40 600 300 630] /P 3 0 R /AA << /K << /S /JavaScript /JS (app.alert\\('keystroke'\\)) >> >> >>",
  ]),
};

for (const [name, bytes] of Object.entries(files)) writeFileSync(join(here, name), bytes);
console.log(`wrote ${Object.keys(files).join(", ")}`);
