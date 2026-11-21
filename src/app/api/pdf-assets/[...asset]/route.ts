import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { authorize, failure } from "../../../../modules/documents/http";
import { DocumentError } from "../../../../modules/documents/errors";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ asset: string[] }> }) {
  try {
    authorize(request, false);
    const { asset } = await context.params;
    let resource: Promise<Buffer>;
    let mime = "application/octet-stream";
    if (asset.length === 1 && asset[0] === "worker") {
      resource = readFile(join(process.cwd(), "node_modules/pdfjs-dist/build/pdf.worker.mjs"));
      mime = "text/javascript; charset=utf-8";
    } else if (asset.length === 2 && (
      (asset[0] === "cmaps" && /^[a-zA-Z0-9_-]+\.bcmap$/.test(asset[1]))
      || (asset[0] === "standard_fonts" && /^[a-zA-Z0-9_-]+\.(pfb|ttf)$/.test(asset[1]))
      || (asset[0] === "wasm" && /^[a-zA-Z0-9_-]+\.wasm$/.test(asset[1])))) {
      if (asset[0] === "cmaps")
        resource = readFile(join(process.cwd(), "node_modules/pdfjs-dist/cmaps", asset[1]));
      else if (asset[0] === "standard_fonts")
        resource = readFile(join(process.cwd(), "node_modules/pdfjs-dist/standard_fonts", asset[1]));
      else
        resource = readFile(join(process.cwd(), "node_modules/pdfjs-dist/wasm", asset[1]));
      if (asset[0] === "wasm") mime = "application/wasm";
    } else throw new DocumentError("not_found");
    const bytes = await resource.catch(() => { throw new DocumentError("not_found"); });
    return new Response(new Uint8Array(bytes), { headers: { "content-type": mime, "cache-control": "no-store", "x-content-type-options": "nosniff" } });
  } catch (error) { return failure(error); }
}
