import {
  PDFArray,
  PDFCheckBox,
  PDFDocument,
  PDFDropdown,
  PDFForm,
  PDFName,
  PDFOptionList,
  PDFRadioGroup,
  PDFRawStream,
  PDFTextField,
  decodePDFRawStream,
  degrees,
  type PDFField,
  type PDFObject,
  type PDFPage,
} from "pdf-lib";

// PDF work that needs no browser and no model: read text and AcroForm fields, fill them, and merge,
// split or rotate pages. XFA forms (the XML forms only Acrobat renders) are refused with
// XFA_UNSUPPORTED instead of being filled silently wrong.

export type PdfFieldKind = "text" | "checkbox" | "radio" | "dropdown" | "list" | "other";

export interface PdfField {
  name: string;
  kind: PdfFieldKind;
  value: string | boolean | string[] | undefined;
  options?: string[];
  readOnly: boolean;
  required: boolean;
}

export interface PdfInspection {
  pages: number;
  encrypted: boolean;
  xfa: boolean;
  fields: PdfField[];
  text: string[];
}

export type PdfFillValue = string | boolean | string[];

export class PdfError extends Error {
  constructor(
    readonly code: "XFA_UNSUPPORTED" | "UNKNOWN_FIELD" | "BAD_VALUE" | "BAD_RANGE",
    message: string,
  ) {
    super(`${code}: ${message}`);
  }
}

const load = (bytes: Uint8Array) => PDFDocument.load(bytes, { ignoreEncryption: true });

// doc.getForm() strips XFA data with a console warning, so the form is opened from the catalog.
function formOf(doc: PDFDocument): { form: PDFForm; xfa: boolean } {
  const acroForm = doc.catalog.getOrCreateAcroForm();
  return { form: PDFForm.of(acroForm, doc), xfa: acroForm.dict.has(PDFName.of("XFA")) };
}

export async function inspectPdf(bytes: Uint8Array): Promise<PdfInspection> {
  const doc = await load(bytes);
  const { form, xfa } = formOf(doc);
  return {
    pages: doc.getPageCount(),
    encrypted: doc.isEncrypted,
    xfa,
    fields: form.getFields().map(describeField),
    text: doc.getPages().map(pageText),
  };
}

function describeField(field: PDFField): PdfField {
  const base = {
    name: field.getName(),
    readOnly: field.isReadOnly(),
    required: field.isRequired(),
  };
  if (field instanceof PDFTextField) return { ...base, kind: "text", value: field.getText() ?? "" };
  if (field instanceof PDFCheckBox) return { ...base, kind: "checkbox", value: field.isChecked() };
  if (field instanceof PDFRadioGroup)
    return { ...base, kind: "radio", value: field.getSelected(), options: field.getOptions() };
  if (field instanceof PDFDropdown)
    return { ...base, kind: "dropdown", value: field.getSelected(), options: field.getOptions() };
  if (field instanceof PDFOptionList)
    return { ...base, kind: "list", value: field.getSelected(), options: field.getOptions() };
  return { ...base, kind: "other", value: undefined };
}

/** Fills AcroForm fields by name; `flatten` bakes the values into the page. */
export async function fillPdf(
  bytes: Uint8Array,
  values: Record<string, PdfFillValue>,
  options: { flatten?: boolean } = {},
): Promise<Uint8Array> {
  const doc = await load(bytes);
  const { form, xfa } = formOf(doc);
  if (xfa)
    throw new PdfError(
      "XFA_UNSUPPORTED",
      "this PDF is an XFA form; only AcroForm fields can be filled. Open it in a browser tab and fill the page instead.",
    );
  const byName = new Map(form.getFields().map((field) => [field.getName(), field]));
  for (const [name, value] of Object.entries(values)) {
    const field = byName.get(name);
    if (!field)
      throw new PdfError("UNKNOWN_FIELD", `${name}; fields: ${[...byName.keys()].join(", ")}`);
    setField(field, value);
  }
  if (options.flatten) form.flatten();
  return doc.save();
}

function setField(field: PDFField, value: PdfFillValue): void {
  const name = field.getName();
  if (field instanceof PDFTextField) return field.setText(String(value));
  if (field instanceof PDFCheckBox) return truthy(value) ? field.check() : field.uncheck();
  const choice = Array.isArray(value) ? value : [String(value)];
  if (field instanceof PDFRadioGroup) return field.select(oneOf(name, field.getOptions(), choice));
  if (field instanceof PDFDropdown) return field.select(oneOf(name, field.getOptions(), choice));
  if (field instanceof PDFOptionList) {
    for (const item of choice) oneOf(name, field.getOptions(), [item]);
    return field.select(choice);
  }
  throw new PdfError("BAD_VALUE", `${name} is not a field Graft can fill`);
}

function truthy(value: PdfFillValue): boolean {
  if (typeof value === "boolean") return value;
  return ["true", "yes", "on", "1", "x"].includes(String(value).toLowerCase());
}

function oneOf(name: string, options: string[], choice: string[]): string {
  const [picked] = choice;
  if (picked === undefined || !options.includes(picked))
    throw new PdfError("BAD_VALUE", `${name} takes one of: ${options.join(", ")}`);
  return picked;
}

export async function mergePdfs(inputs: Uint8Array[]): Promise<Uint8Array> {
  const out = await PDFDocument.create();
  for (const bytes of inputs) {
    const doc = await load(bytes);
    const pages = await out.copyPages(doc, doc.getPageIndices());
    for (const page of pages) out.addPage(page);
  }
  return out.save();
}

/** "1-3,5" (1-based, inclusive) → zero-based page indexes. Empty means every page. */
export function pageRange(spec: string | undefined, count: number): number[] {
  if (!spec) return [...Array(count).keys()];
  const out: number[] = [];
  for (const part of spec.split(",")) {
    const [from = NaN, to = from] = part.trim().split("-").map(Number);
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to > count || from > to)
      throw new PdfError("BAD_RANGE", `${part.trim()} (the PDF has ${count} pages)`);
    for (let page = from; page <= to; page += 1) out.push(page - 1);
  }
  return out;
}

/** One new PDF per range; a missing range list gives one PDF per page. */
export async function splitPdf(bytes: Uint8Array, ranges?: string[]): Promise<Uint8Array[]> {
  const doc = await load(bytes);
  const groups = ranges?.length
    ? ranges.map((range) => pageRange(range, doc.getPageCount()))
    : doc.getPageIndices().map((index) => [index]);
  const out: Uint8Array[] = [];
  for (const indexes of groups) {
    const part = await PDFDocument.create();
    for (const page of await part.copyPages(doc, indexes)) part.addPage(page);
    out.push(await part.save());
  }
  return out;
}

export async function rotatePdf(
  bytes: Uint8Array,
  angle: number,
  pages?: string,
): Promise<Uint8Array> {
  if (angle % 90 !== 0) throw new PdfError("BAD_VALUE", "rotation is a multiple of 90");
  const doc = await load(bytes);
  for (const index of pageRange(pages, doc.getPageCount())) {
    const page = doc.getPage(index);
    page.setRotation(degrees((page.getRotation().angle + angle + 360) % 360));
  }
  // Saving with appearance updates would open the form through getForm and drop XFA data.
  return doc.save({ updateFieldAppearances: false });
}

// Text: the strings shown by Tj, TJ, ' and " in each page's content streams. Enough for search,
// checks and labels; layout and non-Latin font encodings are out of scope.
export function pageText(page: PDFPage): string {
  return contentStreams(page)
    .map((stream) =>
      showTextOperands(Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1")),
    )
    .join("")
    .replace(/[ \t]+/g, " ")
    .trim();
}

function contentStreams(page: PDFPage): PDFRawStream[] {
  const contents: PDFObject | undefined = page.node.Contents();
  const items = contents instanceof PDFArray ? contents.asArray() : contents ? [contents] : [];
  return items
    .map((item) => page.doc.context.lookup(item))
    .filter((item): item is PDFRawStream => item instanceof PDFRawStream);
}

const STRING = /\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]*>/g;
const SHOW =
  /(\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]*>|\[(?:\\.|[^\]])*\])\s*(Tj|TJ|'|")|(T\*|ET|Td|TD)\b/g;

export function showTextOperands(content: string): string {
  let text = "";
  for (const match of content.matchAll(SHOW)) {
    if (match[3]) {
      if (text && !/\s$/.test(text)) text += match[3] === "ET" || match[3] === "T*" ? "\n" : " ";
      continue;
    }
    text += [...(match[1] ?? "").matchAll(STRING)].map((s) => decodeString(s[0])).join("");
  }
  return text;
}

function decodeString(token: string): string {
  if (token.startsWith("(")) return unescape(token);
  const hex = token.slice(1, -1).replace(/\s/g, "");
  return Buffer.from(hex.length % 2 ? `${hex}0` : hex, "hex").toString("latin1");
}

function unescape(literal: string): string {
  const escapes: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" };
  return literal
    .slice(1, -1)
    .replace(/\\([0-7]{1,3}|.)/g, (_, code: string) =>
      /^[0-7]+$/.test(code) ? String.fromCharCode(parseInt(code, 8)) : (escapes[code] ?? code),
    );
}
