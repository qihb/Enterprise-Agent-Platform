import { documentService } from "../../../db/client";
import { requireActor } from "../../../modules/auth/http";
import { DocumentError } from "../../../modules/documents/errors";
import { authorize, failure, json, uploadName } from "../../../modules/documents/http";
import type { DocumentListScope } from "../../../modules/documents/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    authorize(request, false);
    const rawScope = new URL(request.url).searchParams.get("scope") ?? "all";
    if (rawScope !== "all" && rawScope !== "mine" && rawScope !== "department") {
      throw new DocumentError("invalid_request");
    }
    const actor = await requireActor(request);
    return json({ documents: await (await documentService(actor)).list(rawScope as DocumentListScope) });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request) {
  try {
    authorize(request, true);
    const { name, sourceType } = uploadName(request);
    const actor = await requireActor(request);
    const service = await documentService(actor);
    const result = await service.upload(name, sourceType, request.body);
    return json(result, result.duplicate ? 200 : 201);
  } catch (error) {
    return failure(error);
  }
}
