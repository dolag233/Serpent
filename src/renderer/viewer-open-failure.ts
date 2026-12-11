export type ViewerOpenFailureKind =
  | "damaged"
  | "decode"
  | "unsupported"
  | "missing"
  | "memory"
  | "generic";

export function classifyViewerOpenFailure(input: {
  errorCode?: string | null;
  reason?: string | null;
  status?: "ready" | "pending" | "failed" | "missing" | null;
  unsupported?: boolean;
}): ViewerOpenFailureKind {
  const code = `${input.errorCode ?? ""} ${input.reason ?? ""}`.toUpperCase();

  if (input.unsupported || code.includes("UNSUPPORTED")) return "unsupported";
  if (
    input.status === "missing" ||
    /(^|[^A-Z0-9])(ASSET_NOT_FOUND|FILE_NOT_FOUND|LINKED_FOLDER_NOT_FOUND|NO_SUCH_FILE|SOURCE_NOT_FOUND|ENOENT)(?=$|[^A-Z0-9])/u.test(
      code,
    )
  ) {
    return "missing";
  }
  if (
    /OUT_OF_MEMORY|(^|_)OOM(_|$)|MEMORY|ENOMEM|RESOURCE_EXHAUSTED/u.test(code)
  ) {
    return "memory";
  }
  if (/MEDIA_PROCESSING_FAILED|CORRUPT|TRUNCATED|MALFORMED|INVALID_FILE/u.test(code)) {
    return "damaged";
  }
  if (/DECODE|SHARP_UNAVAILABLE|OIIO_REQUIRED|MEDIA_ERR_[34]/u.test(code)) {
    return "decode";
  }
  return "generic";
}

export function viewerOpenFailureMessageKey(
  kind: ViewerOpenFailureKind,
): string {
  switch (kind) {
    case "damaged":
      return "preview.viewerFailureDamaged";
    case "decode":
      return "preview.viewerFailureDecode";
    case "unsupported":
      return "preview.viewerFailureUnsupported";
    case "missing":
      return "preview.viewerFailureMissing";
    case "memory":
      return "preview.viewerFailureMemory";
    case "generic":
      return "preview.viewerFailureGeneric";
  }
}
