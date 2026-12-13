import { Option, Schema } from 'effect';

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function line<S extends Schema.Constraint & { readonly DecodingServices: never }>(schema: S) {
  const decode = Schema.decodeUnknownOption(Schema.fromJsonString(schema));
  return (bytes: Uint8Array): S["Type"] | null => {
    let text: string;
    try {
      text = utf8.decode(bytes);
    } catch {
      return null;
    }
    return Option.getOrNull(decode(text));
  };
}

export const tokenHeader = line(Schema.Struct({ alg: Schema.Literal('RS256'), kid: Schema.String }));
const optionalText = Schema.optional(Schema.String);
export const tokenClaims = line(Schema.Struct({
  iss: Schema.String, aud: Schema.String, exp: Schema.Finite, nbf: Schema.optional(Schema.Finite),
  // Missing workflow identity is a valid signature but no permission to purge (403).
  repository_id: optionalText, repository: optionalText, ref: optionalText,
  workflow_ref: optionalText, job_workflow_ref: optionalText, sha: optionalText,
}));
export const keySet = Schema.decodeUnknownOption(Schema.Struct({
  keys: Schema.Array(Schema.Struct({
    kid: Schema.String, kty: Schema.String, n: optionalText, e: optionalText,
  })),
}));

export const envelopeHeader = line(Schema.Struct({ dsn: Schema.String, event_id: Schema.optional(Schema.Unknown) }));
export const itemHeader = line(Schema.Struct({
  type: Schema.Literals(['event', 'client_report']), length: Schema.optional(Schema.Int),
}));
const field = Schema.optional(Schema.Unknown);
// Invalid frames do not erase usable siblings. Decode each one independently.
export const reportFrame = Schema.decodeUnknownOption(Schema.Struct({ filename: field, lineno: field, colno: field }));
const exception = Schema.Struct({
  type: field,
  stacktrace: Schema.optional(Schema.Struct({ frames: Schema.optional(Schema.Array(Schema.Unknown)) })),
  mechanism: Schema.optional(Schema.Struct({
    handled: field, exception_id: field, parent_id: field, is_exception_group: field,
  })),
});
export const reportException = Schema.decodeUnknownOption(exception);
export const browserEvent = line(Schema.Struct({
  event_id: Schema.optional(Schema.Unknown), timestamp: Schema.optional(Schema.Unknown),
  release: Schema.optional(Schema.Unknown),
  request: Schema.optional(Schema.Struct({ url: Schema.optional(Schema.Unknown) })),
  exception: Schema.Struct({ values: Schema.Array(Schema.Unknown) }),
}));
// The verifier alone sends a diagnostic. Reject extra fields instead of stripping
// them, so unrelated payloads cannot turn into a valid signed diagnostic.
const diagnostic = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({
  timestamp: Schema.Finite, discarded_events: Schema.Tuple([]),
})), { onExcessProperty: 'error' });
export function emptyDiagnostic(bytes: Uint8Array) {
  try {
    return Option.getOrNull(diagnostic(utf8.decode(bytes)));
  } catch {
    return null;
  }
}

export const pageHeader = Schema.is(Schema.Literals(['If-None-Match', 'If-Modified-Since', 'Range', 'If-Range']));

export const storedHeaders = Schema.decodeUnknownOption(Schema.fromJsonString(
  Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
));
